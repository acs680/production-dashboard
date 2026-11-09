/*
 * Audio between campuses.
 * - Sends: audio this campus shares (e.g. the main campus's Director comms channel, Campus A's talkback).
 *   ffmpeg captures each device once; each send becomes a source "<campus id>.<send id>".
 * - Every campus's sends go to the main campus over the campus link (Tailscale), and from there to any
 *   campus that wants them, so Campus A can also hear Campus B.
 * - Outputs: play a source out of an audio device and channel here (into a comms system, a speaker,
 *   a headphone amp...), with a volume.
 * - The built-in comms transcript can use any source as a channel.
 * Audio travels as 16 kHz mono 16-bit PCM (good for speech, about 256 kbit/s per source).
 */
'use strict';
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { captureError } = require('./transcribe');

const RATE = 16000, BPS = RATE * 2;
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'audio';
const LOW_DELAY_IN = ['-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0'];

function inputArgs(device) {
  const d = device === undefined || device === null || device === '' ? null : String(device);
  const fmt = process.env.COMMS_FFMPEG_FORMAT || process.env.SPL_FFMPEG_FORMAT;
  if (fmt) return ['-f', fmt, '-i', d == null ? 'default' : d];
  if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', `:${d == null ? 'default' : d}`];
  if (process.platform === 'win32') return ['-f', 'dshow', '-i', `audio=${d == null ? '' : d}`];
  return ['-f', 'alsa', '-i', d == null ? 'default' : d];
}
// Where an output plays. On a Mac: CoreAudio through ffmpeg's audiotoolbox output (device = its index).
function outputArgs(device, label) {
  if (process.env.AUDIO_OUT_DIR) return ['-f', 's16le', path.join(process.env.AUDIO_OUT_DIR, slug(label) + '.raw')];   // tests
  if (process.platform === 'darwin') return ['-f', 'audiotoolbox', ...(device === '' || device == null ? [] : ['-audio_device_index', String(device)]), '-'];
  if (process.platform === 'win32') return ['-f', 'sdl2', '-'];
  return ['-f', 'alsa', device ? String(device) : 'default'];
}
// Output devices (Mac). ffmpeg prints "[0]  MacBook Pro Speakers, BuiltInSpeakerDevice" for each CoreAudio device.
function listOutputDevices(ffmpegPath) {
  return new Promise(resolve => {
    if (process.platform !== 'darwin') return resolve([]);
    execFile(ffmpegPath || 'ffmpeg', ['-hide_banner', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.05', '-f', 'audiotoolbox', '-list_devices', 'true', '-'],
      { timeout: 10e3 }, (err, stdout, stderr) => {
        const out = [];
        for (const line of String(stderr || '').split('\n')) {
          const m = line.match(/\[(\d+)\]\s+(.+?),\s*([^,]*)$/);
          if (m && !/^0x/.test(m[2])) out.push({ value: m[1], label: `${m[2].trim()} (${m[1]})` });
        }
        resolve(out);
      });
  });
}
function levelDb(buf) {
  const n = buf.length >> 1;
  if (!n) return null;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2) / 32768; sum += v * v; }
  const rms = Math.sqrt(sum / n);
  return rms > 0 ? 20 * Math.log10(rms) : -120;
}

class AudioExchange {
  // opts: { campusId, campusName, ffmpegPath, log }
  constructor(opts) {
    this.o = opts;
    this.sources = new Map();   // id -> { id, name, campus, local, subs: Set, lastData, level, err }
    this.outputs = [];
    this.captures = [];
  }
  source(id, meta = {}) {
    let s = this.sources.get(id);
    if (!s) { s = { id, name: meta.name || id, campus: meta.campus || '', local: !!meta.local, subs: new Set(), lastData: 0, level: null, err: '' }; this.sources.set(id, s); }
    if (meta.name) s.name = meta.name;
    if (meta.campus) s.campus = meta.campus;
    return s;
  }
  ingest(id, meta, chunk) {
    const s = this.source(id, meta);
    s.lastData = Date.now();
    const db = levelDb(chunk);
    if (db != null) s.level = s.level == null ? db : Math.max(db, s.level - 1.5);   // peak-ish meter that falls back slowly
    for (const fn of s.subs) { try { fn(chunk); } catch { /* one bad listener can't stop the rest */ } }
  }
  subscribe(id, fn) {
    const s = this.source(id);
    s.subs.add(fn);
    return () => s.subs.delete(fn);
  }
  list() {
    return [...this.sources.values()].map(s => ({ id: s.id, name: s.name, campus: s.campus, local: s.local,
      live: Date.now() - s.lastData < 3000, level: s.level == null ? null : Math.round(s.level), error: s.err || '' }));
  }

  // ---- sends: capture local devices (one ffmpeg per device, split into channels)
  startSends(sends) {
    const list = (Array.isArray(sends) ? sends : []).filter(x => x && String(x.name || '').trim()).map(x => ({
      id: `${this.o.campusId}.${slug(x.id || x.name)}`, name: String(x.name).trim(), device: x.device == null ? '' : String(x.device),
      channel: Math.max(1, parseInt(x.channel, 10) || 1) }));
    for (const x of list) this.source(x.id, { name: x.name, campus: this.o.campusName, local: true });
    const byDevice = new Map();
    for (const x of list) { if (!byDevice.has(x.device)) byDevice.set(x.device, []); byDevice.get(x.device).push(x); }
    for (const [device, chans] of byDevice) this.capture(device, chans);
    return list.map(x => x.id);
  }
  capture(device, chans) {
    const n = chans.length;
    const pan = `pan=${n === 1 ? 'mono' : n + 'c'}|` + chans.map((c, i) => `c${i}=c${c.channel - 1}`).join('|');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...LOW_DELAY_IN, ...inputArgs(device),
      '-af', pan, '-ar', String(RATE), '-ac', String(n), '-flush_packets', '1', '-f', 's16le', 'pipe:1'];
    const cap = { proc: null, lastData: 0 };
    this.captures.push(cap);
    const go = () => {
      let p;
      try { p = spawn(this.o.ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { for (const c of chans) this.source(c.id).err = e.message; return setTimeout(go, 5000); }
      cap.proc = p;
      p.on('error', e => { for (const c of chans) this.source(c.id).err = e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message; });
      let errText = '';
      p.stderr.on('data', d => { errText = (errText + d).slice(-2000); const m = captureError(errText, device); for (const c of chans) this.source(c.id).err = m; });
      let left = null;
      const frame = 2 * n;
      p.stdout.on('data', b => {
        if (left) { b = Buffer.concat([left, b]); left = null; }
        const frames = Math.floor(b.length / frame);
        if (b.length % frame) left = b.subarray(frames * frame);
        cap.lastData = Date.now();
        for (let k = 0; k < n; k++) {
          let out;
          if (n === 1) out = Buffer.from(b.subarray(0, frames * 2));
          else { out = Buffer.allocUnsafe(frames * 2); for (let i = 0; i < frames; i++) out.writeInt16LE(b.readInt16LE(i * frame + k * 2), i * 2); }
          this.source(chans[k].id).err = '';
          this.ingest(chans[k].id, {}, out);
        }
      });
      p.on('close', () => { cap.proc = null; setTimeout(go, 3000); });
    };
    go();
    setInterval(() => { if (cap.proc && cap.lastData && Date.now() - cap.lastData > 6000) cap.proc.kill('SIGKILL'); }, 3000);
  }

  // ---- outputs: play a source out of a device here
  startOutputs(outputs) {
    for (const o of (Array.isArray(outputs) ? outputs : []).filter(x => x && x.source)) this.output(o);
  }
  output(o) {
    const vol = Number(o.volume) || 0, ch = parseInt(o.channel, 10) || 0;
    // 0 = both sides (1–2); N = only output channel N of the device
    const pan = ch <= 0 ? 'pan=stereo|c0=c0|c1=c0' : ch === 1 ? 'pan=stereo|c0=c0' : `pan=${ch}c|c${ch - 1}=c0`;
    const label = `${o.source}-${o.device || 'default'}-${ch}`;
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...LOW_DELAY_IN, '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
      '-af', `volume=${vol}dB,${pan},aresample=48000`, ...outputArgs(o.device, label)];
    const st = { source: o.source, device: o.device || '', channel: ch, playing: false, err: '', proc: null };
    this.outputs.push(st);
    let unsub = null;
    const go = () => {
      let p;
      try { p = spawn(this.o.ffmpegPath || 'ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] }); }
      catch (e) { st.err = e.message; return setTimeout(go, 5000); }
      st.proc = p;
      p.stdin.on('error', () => {});
      p.on('error', e => { st.err = e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message; });
      p.stderr.on('data', d => { st.err = String(d).trim().split('\n').pop().slice(0, 200); });
      // Keep the delay short: the device's clock and the sender's never match exactly, and the network
      // hiccups. Play what arrives; if more than 0.3 s piles up, skip ahead; after a gap, start fresh.
      let startAt = 0, written = 0;
      unsub = this.subscribe(o.source, chunk => {
        if (!p.stdin.writable) return;
        const now = Date.now();
        if (!startAt) { startAt = now; written = 0; }
        const backlog = written - (now - startAt) / 1000 * BPS;
        if (backlog > 0.3 * BPS) return;                                   // too far ahead: drop this piece
        if (backlog < -0.25 * BPS) { startAt = now - written / BPS * 1000; } // a gap: don't try to catch up
        p.stdin.write(chunk); written += chunk.length;
        st.playing = true; st.lastData = now;
      });
      p.on('close', () => { if (unsub) unsub(); st.proc = null; st.playing = false; setTimeout(go, 3000); });
    };
    go();
    setInterval(() => { if (st.playing && Date.now() - (st.lastData || 0) > 3000) st.playing = false; }, 1000);
  }
  outputList() {
    return this.outputs.map(x => ({ source: x.source, device: x.device, channel: x.channel, playing: !!x.playing, error: x.playing ? '' : x.err }));
  }
}

module.exports = { AudioExchange, listOutputDevices, slug, RATE };

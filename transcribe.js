/*
 * Built-in comms transcription (instead of ProdCom).
 * - Each channel is one audio input: a device and a channel number on it (Dante Virtual Soundcard,
 *   USB interface, line-in...). ffmpeg captures each device once and splits out the channels.
 * - Each channel's audio goes to Apple's on-device speech engine (bin/transcriber, built from
 *   native/transcriber on this Mac). It sends live words first, then the corrected text.
 * - Word replacements change what was heard ("pastor john" -> "Pastor Jon"); keywords can be
 *   highlighted or hidden (asterisks), on every channel or one.
 * - The result is published in the same shape as ProdCom, so pages, alerts and the other
 *   campuses' main campus strip work the same with either.
 * - The transcript is kept in comms-history.json so it survives restarts.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const RATE = 16000;
const KEEP = 400;

// Noise gate (per transcript channel, optional): 10 ms blocks at 16 kHz
const GATE_BLOCK = 160, GATE_DELAY = 15, GATE_OPEN_BLOCKS = 3, GATE_HOLD_MS = 900;
const HP_A = (1 / (2 * Math.PI * 150)) / (1 / (2 * Math.PI * 150) + 1 / 16000);   // one-pole high-pass at 150 Hz
// The gate setting: a level in dBFS (-90 to -10), or off
function gateLevel(v) { if (v === '' || v == null || v === false) return null; const n = Number(v); return Number.isFinite(n) ? Math.max(-90, Math.min(-10, Math.round(n))) : null; }
// Low-latency capture: no input buffering, and every audio packet goes down the pipe at once
const LOW_DELAY_IN = ['-fflags', 'nobuffer', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0'];
const LOW_DELAY_OUT = ['-flush_packets', '1'];
function inputArgs(device) {
  const d = device === undefined || device === null || device === '' ? null : String(device);
  if (process.env.COMMS_FFMPEG_FORMAT || process.env.SPL_FFMPEG_FORMAT) return ['-f', process.env.COMMS_FFMPEG_FORMAT || process.env.SPL_FFMPEG_FORMAT, '-i', d == null ? 'default' : d];
  if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', `:${d == null ? 'default' : d}`];
  if (process.platform === 'win32') return ['-f', 'dshow', '-i', `audio=${d == null ? '' : d}`];
  return ['-f', 'alsa', '-i', d == null ? 'default' : d];
}
// ffmpeg's last line is often just "Error opening input files: Input/output error"; the line before says why
function captureError(text, device) {
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  const all = lines.join(' '), last = (lines[lines.length - 1] || '').slice(0, 200);
  const dev = device == null || device === '' ? 'the default input' : `"${device}"`;
  if (/device not found|Invalid audio device index|No such (file|device)|cannot find/i.test(all))
    return `audio input ${dev} isn’t on this computer. Pick the input again in Settings (device numbers can differ from Mac to Mac).`;
  if (/Failed to create AV capture|Cannot use|not authori[sz]ed|permission/i.test(all))
    return 'macOS isn’t letting the dashboard use the microphone. System Settings → Privacy & Security → Microphone: turn on Terminal (or the app that starts the dashboard), then restart the dashboard.';
  if (/busy/i.test(all)) return `audio input ${dev} is busy in another app. (${last})`;
  if (/Input\/output error/i.test(all) && process.platform === 'darwin')
    return `can’t open audio input ${dev}. Check it’s plugged in and chosen in Settings, and that Terminal is allowed under System Settings → Privacy & Security → Microphone. (${last})`;
  return last;
}
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole words/phrases, any capitals ("pastor john" also matches "Pastor John,")
const wordRe = s => new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(String(s).trim()).replace(/\s+/g, '\\s+')})(?=$|[^\\p{L}\\p{N}])`, 'giu');

// ---------------------------------------------------------------- the speech helper
function helperPath(root) { return path.join(root, 'bin', 'transcriber'); }
function helperCommand(root) {
  if (process.env.COMMS_ENGINE === 'fake') return { cmd: process.execPath, args: [path.join(root, 'tools', 'fake-transcriber.js')] };
  return { cmd: helperPath(root), args: [] };
}
function helperReady(root) { return process.env.COMMS_ENGINE === 'fake' || fs.existsSync(helperPath(root)); }

// Build bin/transcriber with the Xcode command line tools (swiftc). Resolves the compiler output.
function buildHelper(root) {
  return new Promise((resolve, reject) => {
    if (process.env.COMMS_ENGINE === 'fake') return resolve('Test engine: nothing to build.');
    if (process.platform !== 'darwin') return reject(new Error('The built-in transcription uses Apple’s speech engine, so it needs a Mac (macOS 14 or newer; macOS 26 recommended).'));
    const src = path.join(root, 'native', 'transcriber');
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    const out = helperPath(root);
    const args = ['-O', path.join(src, 'main.swift'), '-o', out + '.new',
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', path.join(src, 'Info.plist')];
    // Apple's tools often hold several macOS SDKs; the default one sometimes doesn't match the compiler
    // (after a half-applied update). So: the default first, then each installed SDK, newest first.
    const sdks = [];
    for (const dir of ['/Library/Developer/CommandLineTools/SDKs', '/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs']) {
      try {
        for (const n of fs.readdirSync(dir).filter(n => /^MacOSX\d[\d.]*\.sdk$/.test(n)))
          sdks.push(path.join(dir, n));
      } catch { /* not there */ }
    }
    const ver = p => (path.basename(p).match(/[\d.]+/) || ['0'])[0].split('.').map(Number);
    sdks.sort((a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; });
    const tries = [null, ...sdks];
    const mismatch = m => /SDK is not supported by the compiler|redefinition of module 'SwiftBridging'|failed to build module '(CoreFoundation|Foundation)'/.test(m);
    let first = '';
    const attempt = i => {
      const sdk = tries[i];
      execFile('swiftc', sdk ? [...args, '-sdk', sdk] : args, { timeout: 600e3, maxBuffer: 4e6 }, (err, stdout, stderr) => {
        if (!err) {
          fs.renameSync(out + '.new', out);
          return resolve('Speech engine built' + (sdk ? ` (with ${path.basename(sdk)})` : '') + '.');
        }
        const msg = String(stderr || err.message);
        if (i === 0) first = msg;
        if (err.code === 'ENOENT' || /xcrun: error|active developer directory|invalid developer directory/i.test(msg))
          return reject(new Error('The Xcode command line tools are needed once to build the speech engine. In Terminal run:  xcode-select --install  then try again.'));
        if (mismatch(msg) && i + 1 < tries.length) return attempt(i + 1);
        if (mismatch(first))
          return reject(new Error('Apple’s command line tools on this Mac are out of step: the Swift compiler doesn’t match ' +
            (sdks.length ? `any of its macOS SDKs (tried ${sdks.map(x => path.basename(x)).join(', ')})` : 'its macOS SDK') + '. ' +
            'Reinstall them in Terminal:  sudo rm -rf /Library/Developer/CommandLineTools  then  xcode-select --install  (or install “Command Line Tools for Xcode” from System Settings → General → Software Update), then build again. ' +
            'If the full Xcode app is installed, you can instead run:  sudo xcode-select -s /Applications/Xcode.app'));
        return reject(new Error('Building the speech engine failed:\n' + first.split('\n').filter(l => /error/i.test(l)).slice(0, 6).join('\n')));
      });
    };
    attempt(0);
  });
}

// Ask the helper what this Mac supports. Resolves { analyzer, legacy, legacyOnDevice, auth, os, locale }
function checkHelper(root, locale) {
  return new Promise((resolve, reject) => {
    if (!helperReady(root)) return reject(new Error('The speech engine isn’t built on this computer yet.'));
    const { cmd, args } = helperCommand(root);
    execFile(cmd, [...args, '--check', '--locale', locale || 'en-US'], { timeout: 20e3 }, (err, stdout) => {
      const line = String(stdout || '').split('\n').find(l => l.includes('"check"'));
      if (!line) return reject(new Error(err ? err.message : 'No answer from the speech engine'));
      try { resolve(JSON.parse(line)); } catch (e) { reject(e); }
    });
  });
}

// ---------------------------------------------------------------- engine
class CommsEngine {
  // opts: { root, cfg: comms section, ffmpegPath, onChange(), log(msg) }
  constructor(opts) {
    this.o = opts;
    this.entries = new Map();
    this.state = { connected: false, error: '' };
    this.channelState = {};   // id -> { audio: bool, engine: '', error: '' }
    this.captures = [];
    this.speakers = {};       // transcript channel id -> intercom capture (who is talking)
    this.helpers = {};
    this.runs = {};
    this.gates = {};          // transcript channel id -> noise gate state (and the level for Settings)
    this.touched = new Map(); // entry id -> when the engine last changed it
    this.file = path.join(opts.root, 'comms-history.json');
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const e of Array.isArray(saved) ? saved : []) if (e && e.id && !e.inProgress) this.entries.set(e.id, e);
    } catch { /* none yet */ }
  }

  channels() {
    const c = this.o.cfg;
    return (Array.isArray(c.channels) ? c.channels : []).filter(ch => ch && ch.name)
      .map((ch, i) => ({ id: String(ch.id || 'ch' + (i + 1)), name: String(ch.name).trim(), color: ch.color || null,
                         device: ch.device == null ? '' : String(ch.device), channel: Math.max(1, parseInt(ch.channel, 10) || 1),
                         gate: gateLevel(ch.gate) }));
  }
  // Keywords in ProdCom's shape: highlighted, or hidden ("sensitive")
  keywords() {
    const byName = new Map(this.channels().map(c => [c.name.toLowerCase(), c.id]));
    return (Array.isArray(this.o.cfg.keywords) ? this.o.cfg.keywords : []).filter(k => k && String(k.text || '').trim()).map(k => ({
      text: String(k.text).trim(), isSensitive: k.mode === 'hide', shouldHighlight: k.mode !== 'hide',
      highlightColor: k.color || null, channelId: k.channel ? byName.get(String(k.channel).toLowerCase()) || '__none' : null,
    }));
  }
  // Names the speech engine should expect (keywords and replacement targets help it spell them)
  vocabulary() {
    const c = this.o.cfg, set = new Set();
    for (const k of c.keywords || []) if (k && k.text && k.mode !== 'hide') set.add(String(k.text).trim());
    for (const r of c.replacements || []) if (r && r.to) set.add(String(r.to).trim());
    for (const w of c.vocabulary || []) if (w) set.add(String(w).trim());
    return [...set].filter(Boolean).slice(0, 100);
  }
  replace(text, ch) {
    let out = text;
    for (const r of Array.isArray(this.o.cfg.replacements) ? this.o.cfg.replacements : []) {
      if (!r || !String(r.from || '').trim()) continue;
      if (r.channel && String(r.channel).toLowerCase() !== ch.name.toLowerCase()) continue;
      out = out.replace(wordRe(r.from), (m, pre) => pre + String(r.to == null ? '' : r.to));
    }
    return out;
  }

  start() {
    const chans = this.channels();
    if (!chans.length) { this.state = { connected: false, error: 'No channels set up yet' }; return this.o.onChange(); }
    if (!helperReady(this.o.root)) {
      if (process.platform === 'darwin') {
        this.state = { connected: false, error: 'Building the speech engine (first time only)…' };
        this.o.onChange();
        this.o.log('Comms transcript: building the speech engine (first time only)...');
        buildHelper(this.o.root).then(() => { this.o.log('Comms transcript: speech engine built.'); this.start(); }, e => {
          this.state = { connected: false, error: e.message };
          this.o.log('Comms transcript: ' + e.message);
          this.o.onChange();
        });
      } else {
        this.state = { connected: false, error: 'The built-in transcription needs a Mac (Apple’s speech engine).' };
        this.o.onChange();
      }
      return;
    }
    for (const ch of chans) { this.channelState[ch.id] = { audio: false, engine: '', error: '' }; this.startHelper(ch); }
    const byDevice = new Map();
    for (const ch of chans) { if (!byDevice.has(ch.device)) byDevice.set(ch.device, []); byDevice.get(ch.device).push(ch); }
    for (const [device, list] of byDevice) this.startCapture(device, list);
    setInterval(() => this.updateState(), 2000);
  }

  // ---- one speech helper per channel
  startHelper(ch) {
    const { cmd, args } = helperCommand(this.o.root);
    const lang = this.o.cfg.language || 'en-US';
    const words = this.vocabulary();
    const p = spawn(cmd, [...args, '--locale', lang, ...(words.length ? ['--words', words.join('|')] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
    const run = this.runs[ch.id] = (this.runs[ch.id] || 0) + 1;
    const runKey = Date.now().toString(36) + run;
    this.helpers[ch.id] = p;
    p.stdin.on('error', () => { /* helper went away; restarted below */ });
    let buf = '';
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        this.onHelper(ch, runKey, m);
      }
    });
    p.stderr.on('data', () => { /* Apple's frameworks are chatty; errors come as JSON on stdout */ });
    p.on('error', e => { this.channelState[ch.id].error = e.message; });
    p.on('close', code => {
      if (this.helpers[ch.id] === p) this.helpers[ch.id] = null;
      // close any words left "in progress" by this run
      for (const e of this.entries.values()) if (e.inProgress && e.runKey === runKey) e.inProgress = false;
      if (this.stopped) return;
      const st = this.channelState[ch.id];
      if (code && !st.error) st.error = `speech engine stopped (code ${code})`;
      setTimeout(() => this.startHelper(ch), code === 2 || code === 3 ? 30e3 : 3000);
    });
  }
  onHelper(ch, runKey, m) {
    const st = this.channelState[ch.id];
    if (m.t === 'ready') { st.engine = m.engine; st.error = ''; return; }
    if (m.t === 'error') { st.error = m.msg; this.o.log(`Comms transcript (${ch.name}): ${m.msg}`); return; }
    if (m.t === 'status') { this.o.log(`Comms transcript (${ch.name}): ${m.msg}`); return; }
    if (m.t !== 'partial' && m.t !== 'final') return;
    const id = `${ch.id}-${runKey}-${m.seg}`;
    const text = this.replace(String(m.text || '').trim(), ch);
    const old = this.entries.get(id);
    if (!text) { if (old && m.t === 'final') { this.entries.delete(id); this.changed(); } return; }
    // From the intercom: who was talking when this line started (or just before, as speech ends a moment later)
    const sp = this.speakers[ch.id];
    const speaker = old ? old.speaker : sp && sp.talkers && Date.now() - sp.talkersAt < 4000 ? sp.talkers.map(x => x.replace(/ \(.*\)$/, '')).join(', ') : '';
    this.touched.set(id, Date.now());
    if (this.touched.size > KEEP * 3) for (const k of [...this.touched.keys()].slice(0, KEEP)) this.touched.delete(k);
    this.entries.set(id, { id, channelId: ch.id, channelName: ch.name, text, inProgress: m.t === 'partial', date: old ? old.date : new Date().toISOString(),
                           revision: (old ? old.revision : 0) + 1, source: 'audio', runKey, corrected: m.t === 'final', speaker });
    if (this.entries.size > KEEP + 50) {
      const sorted = [...this.entries.values()].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      for (const x of sorted.slice(0, this.entries.size - KEEP)) this.entries.delete(x.id);
    }
    this.changed(m.t === 'final');
  }
  changed(save) {
    this.o.onChange();
    if (save) this.saveSoon();
  }
  saveSoon() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => {
      try {
        const list = [...this.entries.values()].filter(e => !e.inProgress).map(({ runKey, ...e }) => e);
        fs.writeFileSync(this.file + '.tmp', JSON.stringify(list)); fs.renameSync(this.file + '.tmp', this.file);
      } catch { /* not important */ }
    }, 2000);
  }
  clear() { this.entries.clear(); this.saveSoon(); this.o.onChange(); }

  // ---- one ffmpeg per device; each channel's audio goes to its helper
  // A channel whose audio comes from another campus ("net:<campus>.<send>"), through the audio exchange
  netSource(id, list) {
    const cap = { device: 'net:' + id, list, proc: true, lastData: 0, err: '' };
    this.captures.push(cap);
    this.o.audio.subscribe(id, chunk => {
      cap.lastData = Date.now();
      for (const ch of list) this.feed(ch, chunk);
    });
    setInterval(() => { if (Date.now() - cap.lastData > 4000) cap.err = 'no audio from the other campus yet'; }, 2000);
  }
  // A channel that transcribes an intercom channel ("ic:<channel>"): its mix arrives at 8 kHz every 20 ms,
  // with who is talking, so each line can say who said it
  icSource(name, list) {
    const cap = { device: 'ic:' + name, list, proc: true, lastData: 0, err: '' };
    this.captures.push(cap);
    const unsub = this.o.intercom && this.o.intercom.subscribeChannel(name, (frame, who) => {
      cap.lastData = Date.now();
      if (who.length) { cap.talkers = who; cap.talkersAt = Date.now(); }
      const out = Buffer.allocUnsafe(frame.length * 4);          // 8 kHz -> 16 kHz (each sample twice)
      for (let i = 0; i < frame.length; i++) { out.writeInt16LE(frame[i], i * 4); out.writeInt16LE(frame[i], i * 4 + 2); }
      for (const ch of list) {
        this.speakers[ch.id] = cap;
        this.feed(ch, out);
      }
    });
    if (!unsub) for (const ch of list) this.channelState[ch.id].error = `no intercom channel called "${name}" (Settings → Intercom)`;
  }
  startCapture(device, list) {
    if (/^ic:/.test(device)) return this.icSource(device.slice(3), list);
    if (/^net:/.test(device)) {
      if (this.o.audio) return this.netSource(device.slice(4), list);
      for (const ch of list) this.channelState[ch.id].error = 'audio from other campuses needs campuses set up';
      return;
    }
    const n = list.length;
    const pan = `pan=${n === 1 ? 'mono' : n + 'c'}|` + list.map((c, i) => `c${i}=c${c.channel - 1}`).join('|');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...LOW_DELAY_IN, ...inputArgs(device),
      '-af', pan, '-ar', String(RATE), '-ac', String(n), ...LOW_DELAY_OUT, '-f', 's16le', 'pipe:1'];
    const cap = { device, list, proc: null, lastData: 0, err: '' };
    this.captures.push(cap);
    const go = () => {
      if (this.stopped) return;
      let p;
      try { p = spawn(this.o.ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { cap.err = e.message; return setTimeout(go, 5000); }
      cap.proc = p;
      p.on('error', e => { cap.err = e.code === 'ENOENT' ? 'ffmpeg is not installed (or its path is wrong). On a Mac: brew install ffmpeg' : e.message; });
      let errText = '';
      p.stderr.on('data', d => { errText = (errText + d).slice(-2000); cap.err = captureError(errText, device); });
      let left = null;
      const frame = 2 * n;
      p.stdout.on('data', b => {
        if (left) { b = Buffer.concat([left, b]); left = null; }
        const frames = Math.floor(b.length / frame);
        if (b.length % frame) left = b.subarray(frames * frame);
        cap.lastData = Date.now(); cap.err = '';
        for (let k = 0; k < n; k++) {
          let out;
          if (n === 1) out = b.subarray(0, frames * 2);
          else {
            out = Buffer.allocUnsafe(frames * 2);
            for (let i = 0; i < frames; i++) out.writeInt16LE(b.readInt16LE(i * frame + k * 2), i * 2);
          }
          this.feed(list[k], out);
        }
      });
      p.on('close', () => { cap.proc = null; if (!this.stopped) setTimeout(go, 3000); });
    };
    go();
    // Watchdog: restart a capture that stops sending audio
    setInterval(() => { if (cap.proc && cap.lastData && Date.now() - cap.lastData > 6000) { cap.err = 'no audio arriving from the device'; cap.proc.kill('SIGKILL'); } }, 3000);
  }

  // ---- audio to a channel's speech engine, through its noise gate (if it has one)
  // The gate listens to the audio with the low rumble filtered out, opens once it has stayed above the
  // channel's level for 30 ms (so pops and clicks don't open it), and closes after 0.9 s below it. While
  // closed, the engine gets silence instead of the noise floor, so it finishes the line instead of waiting on
  // "speech" that never comes. The audio runs 150 ms late through the gate, so the first word isn't cut off.
  feed(ch, buf) {
    const g = this.gates[ch.id] || (this.gates[ch.id] = { open: false, run: 0, lastAbove: 0, closedAt: Date.now(), q: [], rem: null, y: 0, x: 0, meter: null });
    if (g.rem) { buf = Buffer.concat([g.rem, buf]); g.rem = null; }
    const usable = buf.length - (buf.length % (GATE_BLOCK * 2));
    if (usable < buf.length) g.rem = Buffer.from(buf.subarray(usable));
    const out = [];
    for (let o = 0; o < usable; o += GATE_BLOCK * 2) {
      const block = buf.subarray(o, o + GATE_BLOCK * 2);
      // level of this 10 ms, high-passed at ~150 Hz (only for deciding; the audio itself isn't changed)
      let sum = 0;
      for (let i = 0; i < GATE_BLOCK; i++) {
        const x = block.readInt16LE(i * 2);
        g.y = HP_A * (g.y + x - g.x); g.x = x;
        sum += g.y * g.y;
      }
      const rms = Math.sqrt(sum / GATE_BLOCK) / 32768, db = rms > 0 ? 20 * Math.log10(rms) : -120;
      g.meter = g.meter == null ? db : Math.max(db, g.meter - 0.6);           // for Settings: falls back slowly
      if (ch.gate == null) { out.push(block); continue; }
      const now = Date.now();
      if (db >= ch.gate) { g.run++; if (g.run >= GATE_OPEN_BLOCKS) { g.lastAbove = now; if (!g.open) g.open = true; } }
      else g.run = 0;
      if (g.open && now - g.lastAbove > GATE_HOLD_MS) { g.open = false; g.closedAt = now; }
      g.q.push(block);
      if (g.q.length > GATE_DELAY) { const b = g.q.shift(); out.push(g.open ? b : Buffer.alloc(b.length)); }
    }
    const h = this.helpers[ch.id];
    // If the engine falls behind, drop audio rather than build up a delay
    if (out.length && h && h.stdin.writable && h.stdin.writableLength < RATE * 2 * 5) h.stdin.write(out.length === 1 ? out[0] : Buffer.concat(out));
  }
  // For Settings: each channel's level now, and whether its gate is open
  levels() {
    return this.channels().map(ch => { const g = this.gates[ch.id];
      return { id: ch.id, name: ch.name, gate: ch.gate, level: g && g.meter != null ? Math.round(g.meter) : null, open: ch.gate == null ? null : !!(g && g.open) }; });
  }

  updateState() {
    // A gated channel that has been quiet for a few seconds: a line the engine left "in progress" is done
    for (const ch of this.channels()) {
      const g = this.gates[ch.id];
      if (ch.gate == null || !g || g.open || Date.now() - g.closedAt < 4000) continue;
      let changed = false;
      for (const e of this.entries.values()) if (e.inProgress && e.channelId === ch.id && Date.now() - (this.touched.get(e.id) || 0) > 4000) { e.inProgress = false; changed = true; }
      if (changed) this.changed(true);
    }
    const errs = [];
    for (const cap of this.captures) {
      const ok = cap.proc && Date.now() - cap.lastData < 4000;
      for (const ch of cap.list) this.channelState[ch.id].audio = !!ok;
      if (!ok && cap.err) errs.push(`${cap.list.map(c => c.name).join(', ')}: ${cap.err}`);
    }
    for (const ch of this.channels()) { const st = this.channelState[ch.id]; if (st && st.error) errs.push(`${ch.name}: ${st.error}`); }
    const connected = Object.values(this.channelState).some(s => s.audio && s.engine);
    const error = errs.join(' · ');
    if (connected !== this.state.connected || error !== this.state.error) {
      this.state = { connected, error };
      this.o.log(connected ? 'Comms transcript: listening' + (error ? ` (${error})` : '') : 'Comms transcript: ' + (error || 'starting'));
      this.o.onChange();
    }
  }

  // Plain-text export, oldest first: "[9:41:07 AM] Audio: text"
  exportText() {
    return [...this.entries.values()].filter(e => !e.inProgress).sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
      .map(e => `[${new Date(e.date).toLocaleString()}] ${e.channelName}: ${e.text}`).join('\n') + '\n';
  }
}

// node server.js --test-transcriber "<device>" <channel> [seconds]
// Runs one channel through ffmpeg and the speech engine and prints exactly what the engine sends, with times.
function testChannel({ root, ffmpegPath, device, channel, language, seconds, print }) {
  return new Promise((resolve, reject) => {
    if (!helperReady(root)) return reject(new Error('The speech engine isn’t built yet. Run: node server.js --build-transcriber'));
    const { cmd, args } = helperCommand(root);
    const h = spawn(cmd, [...args, '--locale', language || 'en-US'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const ch = Math.max(1, parseInt(channel, 10) || 1);
    const ff = spawn(ffmpegPath || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...LOW_DELAY_IN, ...inputArgs(device),
      '-af', `pan=mono|c0=c${ch - 1}`, '-ar', String(RATE), '-ac', '1', ...LOW_DELAY_OUT, '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const t0 = Date.now(), count = { partial: 0, final: 0 };
    let audioBytes = 0, buf = '', lastPartialAt = 0, gaps = [];
    const t = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's';
    let lastChunk = 0; const chunkGaps = [];
    ff.stdout.on('data', d => {
      const now = Date.now(); if (lastChunk) chunkGaps.push(now - lastChunk); lastChunk = now;
      audioBytes += d.length; if (h.stdin.writable) h.stdin.write(d);
    });
    ff.stderr.on('data', d => print(`${t()}  ffmpeg: ${String(d).trim()}`));
    ff.on('error', e => reject(new Error('ffmpeg: ' + e.message)));
    h.stdin.on('error', () => {});
    h.stderr.on('data', () => {});
    h.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { print(`${t()}  (other) ${line}`); continue; }
        if (m.t === 'partial') { count.partial++; lastPartialAt = Date.now(); print(`${t()}  live    #${m.seg}  ${m.text}`); }
        else if (m.t === 'final') { count.final++; if (lastPartialAt) gaps.push((Date.now() - lastPartialAt) / 1000); print(`${t()}  FINAL   #${m.seg}  ${m.text}`); lastPartialAt = 0; }
        else print(`${t()}  ${m.t}: ${m.engine || m.msg || ''}`);
      }
    });
    const stop = () => { ff.kill(); setTimeout(() => { try { h.stdin.end(); } catch {} }, 300); };
    setTimeout(stop, (seconds || 30) * 1000);
    h.on('close', () => {
      const g = chunkGaps.slice(5).sort((a, b) => a - b);
      resolve({ ...count, audioSeconds: audioBytes / (RATE * 2), gaps, chunkMs: g.length ? g[g.length >> 1] : null, chunkMaxMs: g.length ? g[g.length - 1] : null });
    });
  });
}

module.exports = { CommsEngine, buildHelper, checkHelper, helperReady, wordRe, testChannel, captureError };

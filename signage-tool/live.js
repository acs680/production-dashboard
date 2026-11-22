/*
 * Live video for the signage player: an SDI (or HDMI) feed through a USB capture box on this computer, or a stream
 * from an encoder on the network, turned into HLS (H.264 + AAC) that every screen can play.
 *
 * - One ffmpeg for all screens, started when a screen asks for the video and stopped ~45 s after the last one stops
 *   asking (players re-read the playlist every couple of seconds while they show it). Nothing runs otherwise.
 * - Capture devices: DirectShow (Windows), AVFoundation (Mac), V4L2 + ALSA (Linux). Interlaced SDI (1080i) is
 *   de-interlaced. A network stream: rtsp/rtmp/srt/udp/rtp/http(s) addresses only (never local files).
 * - The stream is written to a temporary folder and served at /signage/live/index.m3u8 (+ seg_*.ts). Playback:
 *   Safari / iOS / many TVs natively, others with hls.js (public/vendor, served by this tool).
 * - Testing without a capture box: SIGNAGE_LIVE_TEST_INPUT=lavfi uses ffmpeg's test pattern and tone.
 */
'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IDLE_MS = Number(process.env.SIGNAGE_LIVE_IDLE_MS) || 45e3;   // (shorter in tests)
const QUALITY = { 480: 1200, 720: 3000, 1080: 5500 };   // height -> video kbit/s
const URL_OK = /^(rtsps?|rtmps?|srt|udp|rtp|https?):\/\/\S+$/i;
const PROTOCOLS = 'http,https,tcp,tls,crypto,udp,rtp,rtsp,rtsps,srt,rtmp,rtmps,hls,data';

function createLive(o) {
  // o: { config: () => content.live, ffmpegPath: () => 'ffmpeg', log }
  let proc = null, procKey = '', dir = null, wantedAt = 0, startedAt = 0, lastErr = '', errLines = [], restartTimer = null, stopping = false;
  const modeFor = {};
  // What the live video did lately (starts, stops, restarts, ffmpeg's warnings), for the content area as well as the log
  const events = [];
  const note = (m, quiet) => { events.push({ at: Date.now(), m }); if (events.length > 40) events.shift(); if (!quiet) o.log('Live video: ' + m); };   // Mac: a device that turned down ffmpeg's default frame rate/size -> { size, rate } it does support

  const cfg = () => o.config() || {};
  const TEST = process.env.SIGNAGE_LIVE_TEST_INPUT === 'lavfi';   // the test pattern stands in for a capture device
  const enabled = () => (cfg().source === 'device' && (!!cfg().video || TEST)) || (cfg().source === 'url' && URL_OK.test(cfg().url || ''));

  function inputArgs(c) {
    if (TEST && c.source === 'device')
      // (stamped from a made-up start-up time, like a real capture device: see setpts below)
      return ['-re', '-itsoffset', '15283.671', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-re', '-itsoffset', '15283.902', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
    if (c.source === 'url') return ['-protocol_whitelist', PROTOCOLS, '-rw_timeout', '15000000', '-i', c.url];
    if (process.platform === 'win32') return ['-f', 'dshow', '-rtbufsize', '512M', '-i', 'video=' + c.video + (c.audio ? ':audio=' + c.audio : '')];
    if (process.platform === 'darwin') {
      const m = modeFor[c.video];
      return ['-f', 'avfoundation', ...(m ? ['-framerate', m.rate, '-video_size', m.size] : []), '-i', c.video + ':' + (c.audio || 'none')];
    }
    return ['-f', 'v4l2', '-i', c.video, ...(c.audio ? ['-f', 'alsa', '-i', c.audio] : [])];
  }
  function args(c, out) {
    const h = QUALITY[c.quality] ? Number(c.quality) : 720, kbps = QUALITY[h];
    const dev = c.source === 'device', audio = !dev || TEST || !!c.audio;   // a stream may have sound; a device only if one is chosen
    const audioIn = dev && (TEST || (process.platform === 'linux' && c.audio)) ? '1:a:0' : '0:a:0?';
    return ['-hide_banner', '-loglevel', 'warning', '-nostdin', ...inputArgs(c),
      '-map', '0:v:0', ...(audio ? ['-map', audioIn] : ['-an']),
      // Capture devices (Mac especially) stamp frames from the computer's start-up time: start at 0, or ffmpeg fills the gap
      // with copies of the first frame (hours of them) and the stream never appears. And a fixed output frame rate: a
      // camera whose rate ffmpeg can't work out otherwise counts as its clock (1,000,000 fps), with the same result.
      '-vf', `setpts=PTS-STARTPTS,fps=${outRate(c)},yadif=mode=0:deint=interlaced,scale=-2:${h},format=yuv420p`,
      ...(audio ? ['-af', 'asetpts=PTS-STARTPTS'] : []),
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'main',
      '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', kbps * 2 + 'k', '-force_key_frames', 'expr:if(isnan(prev_forced_t),1,gte(t-prev_forced_t,2))', '-g', '120', '-sc_threshold', '0',
      ...(audio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000'] : []),
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '5', '-hls_flags', 'delete_segments+independent_segments+omit_endlist+temp_file',
      '-hls_segment_filename', path.join(out, 'seg_%06d.ts'), path.join(out, 'index.m3u8')];
  }
  // The frame rate sent to the screens: the device's (as picked), 30 otherwise; 50/60 fps sources at half (plenty for a lobby)
  function outRate(c) {
    const m = c.source === 'device' && modeFor[c.video], r = m ? Number(m.rate) : 30;
    const out = !Number.isFinite(r) || r <= 0 ? 30 : r > 31 ? r / 2 : r;
    return Math.abs(out - 29.97) < 0.02 ? '30000/1001' : Math.abs(out - 30) < 0.02 ? '30' : String(Math.round(out * 1000) / 1000);
  }
  const keyOf = c => JSON.stringify([c.source, c.video, c.audio, c.url, c.quality]);

  function cleanDir() { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use */ } dir = null; } }
  function start() {
    clearTimeout(restartTimer); restartTimer = null;
    if (proc || !enabled()) return;
    const c = cfg();
    cleanDir();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-live-'));
    procKey = keyOf(c); startedAt = Date.now(); errLines = []; stopping = false;
    try { proc = spawn(o.ffmpegPath() || 'ffmpeg', args(c, dir), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); }
    catch (e) { lastErr = e.message; proc = null; return; }
    const me = proc;
    note(`started (${c.source === 'url' ? 'stream' : 'capture ' + (c.video || 'test')})`);
    // the exact command, to try by hand (a password in a stream address is hidden)
    const q = a => /^[\w@%+=:,./-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, '\\$1')}"`;
    note([o.ffmpegPath() || 'ffmpeg', ...args(c, dir)].map(a => q(String(a).replace(/(:\/\/)[^/@\s]+@/, '$1***@'))).join(' '));
    const seen = new Set();
    me.stderr.on('data', d => {
      const lines = String(d).split(/\r?\n/).filter(Boolean);
      errLines.push(...lines); errLines = errLines.slice(-60);
      for (const l of lines) {   // each different warning once per run (a camera can repeat one many times a second)
        const k = l.replace(/0x[0-9a-f]+/gi, '').replace(/\d+/g, '#');
        if (seen.has(k) || seen.size > 12 || /^\s*\[[^\]]*\]\s+\d+x\d+@|Supported (modes|pixel formats)|^\s*\[[^\]]*\]\s+(uyvy|yuyv|nv12|0rgb|bgr0)/i.test(l)) continue;
        seen.add(k); note('ffmpeg: ' + l.replace(/^\[[^\]]*@ 0x[0-9a-f]+\]\s*/i, ''), true);
      }
    });
    me.on('error', e => { lastErr = e.code === 'ENOENT' ? 'ffmpeg wasn’t found. Install it, or set its location under “This signage tool”.' : e.message; });
    me.on('exit', code => {
      if (proc !== me) return;
      proc = null;
      if (stopping) return;
      // The device turned down the frame rate or size: use one it listed, and try again straight away
      const fix = process.platform === 'darwin' && c.source === 'device' && pickMode(errLines);
      if (fix && JSON.stringify(fix) !== JSON.stringify(modeFor[c.video])) {
        modeFor[c.video] = fix;
        note(`${c.video} needs a mode it supports; using ${fix.size} at ${fix.rate} fps`);
        restartTimer = setTimeout(start, 300); return;
      }
      if (!/wasn’t found/.test(lastErr)) lastErr = explain(errLines) || (code === 0 ? 'the video source ended (the camera or stream stopped sending)' : `ffmpeg stopped (code ${code})`);
      note(`ffmpeg stopped after ${Math.round((Date.now() - startedAt) / 1000)} s: ${lastErr}` + (Date.now() - wantedAt < IDLE_MS ? ' (trying again)' : ''));
      if (Date.now() - wantedAt < IDLE_MS) restartTimer = setTimeout(start, Date.now() - startedAt < 10e3 ? 10e3 : 3e3);   // keep trying while screens want it
    });
  }
  function stop(why) {
    clearTimeout(restartTimer); restartTimer = null;
    if (proc) { stopping = true; note(`stopped (${why})`); try { proc.kill(); } catch { /* gone */ } proc = null; }
    setTimeout(() => { if (!proc) cleanDir(); }, 1500);
  }
  // Stop when nobody watches; restart when the settings change
  setInterval(() => {
    if (proc && (Date.now() - wantedAt > IDLE_MS || !enabled())) stop(enabled() ? 'no screen is showing it' : 'turned off');
    else if (proc && keyOf(cfg()) !== procKey) { stop('settings changed'); setTimeout(start, 1500); }
  }, 5e3);

  // GET /signage/live/index.m3u8 and /signage/live/seg_000123.ts
  function handle(req, res, p) {
    const name = p.slice('/signage/live/'.length);
    if (!/^(index\.m3u8|seg_\d{1,9}\.ts)$/.test(name)) { res.writeHead(404); res.end(); return; }
    if (!enabled()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Live video is off'); return; }
    wantedAt = Date.now();
    if (!proc && !restartTimer) start();
    const f = dir && path.join(dir, name);
    fs.readFile(f || '', (err, buf) => {
      if (err) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '2', 'Cache-Control': 'no-store' }); res.end(lastErr && !proc ? lastErr : stalled(false) || 'Starting…'); return; }
      res.writeHead(200, { 'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Cache-Control': name.endsWith('.m3u8') ? 'no-store' : 'max-age=60' });
      res.end(buf);
    });
  }

  // Running but nothing comes out: the device opened but sends no frames (on a Mac, typically no camera permission)
  const STALL_MS = 12e3;
  function stalled(ready) {
    if (!proc || ready || Date.now() - startedAt < STALL_MS) return '';
    const c = cfg();
    if (c.source === 'url') return 'No video is coming from the stream address yet: check the address, and that the encoder is streaming.';
    return 'The capture device opened, but no video is coming from it. ' + (process.platform === 'darwin'
      ? 'On a Mac this usually means camera access isn’t allowed for the app that starts the tool: System Settings → Privacy & Security → Camera → turn on Terminal (or that app), then restart the tool. Also check that no other app (FaceTime, Zoom, a browser tab, OBS) is using it.'
      : 'Check that no other program is using it, and (for a capture box) that it has a signal.');
  }
  function status() {
    const ready = !!(dir && fs.existsSync(path.join(dir, 'index.m3u8')));
    let segs = 0; try { segs = dir ? fs.readdirSync(dir).filter(f => /^seg_\d+\.ts$/.test(f)).length : 0; } catch { /* gone */ }
    return { enabled: enabled(), running: !!proc, ready: ready && segs > 0, segments: segs, error: proc ? stalled(ready && segs > 0) : lastErr, since: proc ? startedAt : 0,
      watching: proc ? Date.now() - wantedAt < 10e3 : false, events: events.slice(-15) };
  }

  // A frame from the stream being sent (the newest segment), to tell "the feed is black" from "the player isn't playing"
  function frame() {
    if (!dir) return Promise.resolve({ ok: false, message: 'The live video isn’t running (press Preview first).' });
    let segs = [];
    try { segs = fs.readdirSync(dir).filter(f => /^seg_\d+\.ts$/.test(f)).sort(); } catch { /* gone */ }
    if (!segs.length) return Promise.resolve({ ok: false, message: 'No video yet: still starting.' });
    const seg = path.join(dir, segs[segs.length - 1]);
    return new Promise(resolve => {
      const ff = spawn(o.ffmpegPath() || 'ffmpeg', ['-hide_banner', '-loglevel', 'info', '-nostdin', '-i', seg, '-frames:v', '1',
        '-vf', 'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG,scale=640:-2', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { windowsHide: true });
      const out = [], err = [];
      const t = setTimeout(() => ff.kill(), 10e3);
      ff.stdout.on('data', d => out.push(d)); ff.stderr.on('data', d => err.push(d));
      ff.on('error', e => { clearTimeout(t); resolve({ ok: false, message: e.message }); });
      ff.on('close', () => {
        clearTimeout(t);
        const log = Buffer.concat(err).toString(), jpg = Buffer.concat(out);
        const y = (log.match(/signalstats\.YAVG=([\d.]+)/) || [])[1], v = log.match(/Video: h264[^\n]*?(\d{2,5}x\d{2,5})[^\n]*?([\d.]+) fps/);
        const a = /Audio: aac/.test(log);
        if (!jpg.length) return resolve({ ok: false, message: 'Couldn’t read a frame from the stream.' });
        const bright = y == null ? null : Math.round((Number(y) - 16) / 2.19);   // 0-100 %
        resolve({ ok: true, image: 'data:image/jpeg;base64,' + jpg.toString('base64'), size: v ? v[1] : '', fps: v ? v[2] : '', audio: a, brightness: bright, black: bright != null && bright < 3 });
      });
    });
  }

  // Capture devices on this computer, for the content area's lists
  function devices() {
    const ff = o.ffmpegPath() || 'ffmpeg';
    const run = a => new Promise(resolve => execFile(ff, a, { timeout: 15000, windowsHide: true }, (err, so, se) => resolve({ err, out: String(se || '') + String(so || '') })));
    if (process.platform === 'win32') return run(['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']).then(r => parseDshow(r.out, r.err));
    if (process.platform === 'darwin') return run(['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']).then(r => parseAvf(r.out, r.err));
    const video = [], audio = [];
    try {
      for (const d of fs.readdirSync('/dev').filter(f => /^video\d+$/.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
        let n = ''; try { n = fs.readFileSync(`/sys/class/video4linux/${d}/name`, 'utf8').trim(); } catch { /* no name */ }
        video.push({ value: '/dev/' + d, label: (n ? n + ' ' : '') + '(/dev/' + d + ')' });
      }
    } catch { /* none */ }
    try {
      for (const m of fs.readFileSync('/proc/asound/cards', 'utf8').matchAll(/^\s*(\d+)\s+\[[^\]]*\]:\s*(.+)$/gm)) audio.push({ value: 'hw:' + m[1], label: m[2].trim() + ' (hw:' + m[1] + ')' });
    } catch { /* none */ }
    return Promise.resolve({ video, audio, error: '' });
  }
  return { handle, status, devices, frame, stop, enabled };
}

// ffmpeg's most useful line, in plain words where we know it
function explain(lines) {
  const all = lines.join('\n');
  if (/not authorized|permission|denied access|TCC/i.test(all))
    return 'This computer hasn’t allowed the signage tool to use the camera/capture device. Mac: System Settings → Privacy & Security → Camera (and Microphone) → allow Terminal (or the app that starts the tool), then restart the tool.';
  if (/Could not run graph|device already in use|busy|Could not set video options/i.test(all))
    return 'The capture device is busy or refused the settings (close other programs using it, e.g. OBS, Zoom, a browser tab). ' + (lines.filter(l => /error|could not|fail/i.test(l)).slice(-1)[0] || '');
  if (/Selected (framerate|video size)[^\n]*not supported/i.test(all)) return lines.filter(l => /Selected (framerate|video size)/i.test(l)).slice(-1)[0].replace(/^\[[^\]]*\]\s*/, '') + ' (and no listed mode worked)';
  let useful = lines.filter(l => !/^\s*\[[^\]]*\]\s+\d+x\d+@/.test(l) && !/Supported modes|Error opening input files/i.test(l));
  const errs = useful.filter(l => /error|fail|could not|cannot|invalid|not supported|denied|unable|no such|refused|timed? ?out/i.test(l));
  if (errs.length) useful = errs;
  return useful.slice(-2).map(l => l.replace(/^\[[^\]]*\]\s*/, '')).join(' · ');
}
// "Supported modes:" from AVFoundation, e.g. "  1280x720@[1.000000 30.000000]fps" -> the biggest size, at 30 fps where the
// range allows it, otherwise the device's own rate (e.g. 59.94 for a capture box on 1080p59.94)
function pickMode(lines) {
  if (!lines.some(l => /Supported modes/i.test(l))) return null;
  const modes = [];
  for (const l of lines) {
    const m = l.match(/(\d+)x(\d+)@\[([\d.]+)\s+([\d.]+)\]fps/);
    if (!m) continue;
    const lo = +m[3], hi = +m[4];
    const rate = lo <= 30.0001 && hi >= 29.9999 ? (hi >= 30 ? '30' : m[4]) : hi < 30 ? m[4] : lo <= 30 ? '30' : m[3];
    modes.push({ size: m[1] + 'x' + m[2], rate, area: m[1] * m[2], fps: +rate });
  }
  if (!modes.length) return null;
  // 16:9 up to 1920x1080 first (the screens are 16:9 and the stream is at most 1080p), then the biggest
  const good = m => { const [w, h] = m.size.split('x').map(Number); return Math.abs(w / h - 16 / 9) < 0.03 && w * h <= 1920 * 1080; };
  modes.sort((a, b) => good(b) - good(a) || b.area - a.area || Math.abs(a.fps - 30) - Math.abs(b.fps - 30));
  return { size: modes[0].size, rate: modes[0].rate };
}

const notFound = err => err && err.code === 'ENOENT' ? 'ffmpeg wasn’t found. Install it, or set its location under “This signage tool”.' : '';
function parseDshow(out, err) {
  const video = [], audio = [];
  let section = '';
  for (const line of out.split(/\r?\n/)) {
    if (/DirectShow video devices/i.test(line)) { section = 'video'; continue; }
    if (/DirectShow audio devices/i.test(line)) { section = 'audio'; continue; }
    if (/Alternative name/i.test(line)) continue;
    const m = line.match(/"([^"]+)"\s*(?:\((video|audio|none)\))?/);
    if (!m) continue;
    const kind = m[2] || section;
    if (kind === 'video') video.push({ value: m[1], label: m[1] }); else if (kind === 'audio') audio.push({ value: m[1], label: m[1] });
  }
  return { video, audio, error: notFound(err) };
}
function parseAvf(out, err) {
  const video = [], audio = [];
  let section = '';
  for (const line of out.split(/\r?\n/)) {
    if (/AVFoundation video devices/i.test(line)) { section = 'video'; continue; }
    if (/AVFoundation audio devices/i.test(line)) { section = 'audio'; continue; }
    const m = line.match(/\]\s*\[(\d+)\]\s*(.+)$/);
    if (!m || !section) continue;
    const name = m[2].trim();
    if (section === 'video' && /capture screen/i.test(name)) continue;
    (section === 'video' ? video : audio).push({ value: name, label: name });
  }
  return { video, audio, error: notFound(err) };
}

module.exports = { createLive, parseDshow, parseAvf, pickMode, explain, URL_OK };

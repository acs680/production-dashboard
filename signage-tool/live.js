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

  const cfg = () => o.config() || {};
  const TEST = process.env.SIGNAGE_LIVE_TEST_INPUT === 'lavfi';   // the test pattern stands in for a capture device
  const enabled = () => (cfg().source === 'device' && (!!cfg().video || TEST)) || (cfg().source === 'url' && URL_OK.test(cfg().url || ''));

  function inputArgs(c) {
    if (TEST && c.source === 'device')
      return ['-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
    if (c.source === 'url') return ['-protocol_whitelist', PROTOCOLS, '-rw_timeout', '15000000', '-i', c.url];
    if (process.platform === 'win32') return ['-f', 'dshow', '-rtbufsize', '512M', '-i', 'video=' + c.video + (c.audio ? ':audio=' + c.audio : '')];
    if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', c.video + ':' + (c.audio || 'none')];
    return ['-f', 'v4l2', '-i', c.video, ...(c.audio ? ['-f', 'alsa', '-i', c.audio] : [])];
  }
  function args(c, out) {
    const h = QUALITY[c.quality] ? Number(c.quality) : 720, kbps = QUALITY[h];
    const audioIn = c.source === 'device' && (TEST || (process.platform === 'linux' && c.audio)) ? '1:a:0' : '0:a:0?';
    return ['-hide_banner', '-loglevel', 'error', '-nostdin', ...inputArgs(c),
      '-map', '0:v:0', '-map', audioIn,
      '-vf', `yadif=mode=0:deint=interlaced,scale=-2:${h},format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'main',
      '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', kbps * 2 + 'k', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000',
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '5', '-hls_flags', 'delete_segments+independent_segments+omit_endlist+temp_file',
      '-hls_segment_filename', path.join(out, 'seg_%06d.ts'), path.join(out, 'index.m3u8')];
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
    o.log(`Live video: started (${c.source === 'url' ? 'stream' : 'capture ' + (c.video || 'test')})`);
    me.stderr.on('data', d => { errLines.push(...String(d).split(/\r?\n/).filter(Boolean)); errLines = errLines.slice(-8); });
    me.on('error', e => { lastErr = e.code === 'ENOENT' ? 'ffmpeg wasn’t found. Install it, or set its location under “This signage tool”.' : e.message; });
    me.on('exit', code => {
      if (proc !== me) return;
      proc = null;
      if (stopping) return;
      const why = errLines.slice(-2).join(' · ') || `ffmpeg stopped (code ${code})`;
      if (!/wasn’t found/.test(lastErr)) lastErr = why;
      o.log(`Live video: ${lastErr}`);
      if (Date.now() - wantedAt < IDLE_MS) restartTimer = setTimeout(start, Date.now() - startedAt < 10e3 ? 10e3 : 3e3);   // keep trying while screens want it
    });
  }
  function stop(why) {
    clearTimeout(restartTimer); restartTimer = null;
    if (proc) { stopping = true; o.log(`Live video: stopped (${why})`); try { proc.kill(); } catch { /* gone */ } proc = null; }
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
      if (err) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '2', 'Cache-Control': 'no-store' }); res.end(lastErr && !proc ? lastErr : 'Starting…'); return; }
      res.writeHead(200, { 'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Cache-Control': name.endsWith('.m3u8') ? 'no-store' : 'max-age=60' });
      res.end(buf);
    });
  }

  function status() {
    return { enabled: enabled(), running: !!proc, ready: !!(dir && fs.existsSync(path.join(dir, 'index.m3u8'))),
      error: proc ? '' : lastErr, since: proc ? startedAt : 0, watching: proc ? Date.now() - wantedAt < 10e3 : false };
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
  return { handle, status, devices, stop, enabled };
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

module.exports = { createLive, parseDshow, parseAvf, URL_OK };

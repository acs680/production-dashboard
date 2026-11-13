/*
 * SPL meter for the Worship Dashboard.
 * Captures audio with ffmpeg (line-in, USB interface, Dante Virtual Soundcard, ...),
 * applies IEC 61672 A / C / Z frequency weighting and Fast / Slow time weighting,
 * and keeps per-second energy history for Leq and max readings (up to 60 minutes).
 *
 * Readings are dBFS plus a calibration offset, so they are only as accurate as the
 * microphone and the calibration. Not a certified sound level meter.
 */
'use strict';
const { spawn } = require('child_process');

const FS = 48000;
const HISTORY_SECONDS = 3600;          // 60 minutes of per-second history
const WEIGHTINGS = ['A', 'C', 'Z'];

// ---------------------------------------------------------------- weighting filters
// Analog prototypes from IEC 61672, converted with the bilinear transform (poles pre-warped)
function bilinear(b, a, fs) {           // analog (b2 s^2 + b1 s + b0) / (a2 s^2 + a1 s + a0)
  const K = 2 * fs, K2 = K * K;
  const A0 = a[0] * K2 + a[1] * K + a[2];
  return {
    b0: (b[0] * K2 + b[1] * K + b[2]) / A0,
    b1: (2 * b[2] - 2 * b[0] * K2) / A0,
    b2: (b[0] * K2 - b[1] * K + b[2]) / A0,
    a1: (2 * a[2] - 2 * a[0] * K2) / A0,
    a2: (a[0] * K2 - a[1] * K + a[2]) / A0,
  };
}

function weightingSections(w, fs) {
  if (w === 'Z') return [];
  const warp = f => 2 * fs * Math.tan(Math.PI * f / fs);
  const W1 = warp(20.598997), W2 = warp(107.65265), W3 = warp(737.86223), W4 = warp(12194.217);
  const s = [
    bilinear([1, 0, 0], [1, 2 * W1, W1 * W1], fs),   // s^2 / (s + w1)^2
    bilinear([0, 0, 1], [1, 2 * W4, W4 * W4], fs),   // 1 / (s + w4)^2
  ];
  if (w === 'A') s.push(bilinear([1, 0, 0], [1, W2 + W3, W2 * W3], fs));  // s^2 / ((s + w2)(s + w3))
  // Normalise to exactly 0 dB at 1 kHz
  const g = 1 / Math.abs(response(s, 1000, fs));
  s[0].b0 *= g; s[0].b1 *= g; s[0].b2 *= g;
  return s;
}

function response(sections, f, fs) {    // |H(f)| of a biquad cascade
  const wv = 2 * Math.PI * f / fs;
  const c1 = Math.cos(wv), s1 = Math.sin(wv), c2 = Math.cos(2 * wv), s2 = Math.sin(2 * wv);
  let mag = 1;
  for (const q of sections) {
    const nr = q.b0 + q.b1 * c1 + q.b2 * c2, ni = -(q.b1 * s1 + q.b2 * s2);
    const dr = 1 + q.a1 * c1 + q.a2 * c2, di = -(q.a1 * s1 + q.a2 * s2);
    mag *= Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  return mag;
}

// ---------------------------------------------------------------- meter
class SplMeter {
  constructor(fs = FS) {
    this.fs = fs;
    this.kFast = 1 - Math.exp(-1 / (fs * 0.125));
    this.kSlow = 1 - Math.exp(-1 / (fs * 1.0));
    this.ch = {};
    for (const w of WEIGHTINGS) {
      this.ch[w] = {
        sec: weightingSections(w, fs).map(q => ({ ...q, z1: 0, z2: 0 })),
        fast: 0, slow: 0, acc: 0, fastMax: 0, peak: 0,
        bins: [], maxBins: [], peakBins: [],   // one entry per completed second
      };
    }
    this.count = 0;
    this.clipAt = 0;
    this.lastSample = 0;
  }

  process(samples) {
    const fs = this.fs, kF = this.kFast, kS = this.kSlow;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      if (x >= 0.999 || x <= -0.999) this.clipAt = Date.now();
      for (const w of WEIGHTINGS) {
        const c = this.ch[w];
        let y = x;
        for (const q of c.sec) {            // transposed direct form II
          const out = q.b0 * y + q.z1;
          q.z1 = q.b1 * y - q.a1 * out + q.z2;
          q.z2 = q.b2 * y - q.a2 * out;
          y = out;
        }
        const e = y * y;
        c.fast += (e - c.fast) * kF;
        c.slow += (e - c.slow) * kS;
        c.acc += e;
        if (c.fast > c.fastMax) c.fastMax = c.fast;
        const a = y < 0 ? -y : y;
        if (a > c.peak) c.peak = a;
      }
      if (++this.count >= fs) this._closeSecond();
    }
    this.lastSample = Date.now();
  }

  _closeSecond() {
    for (const w of WEIGHTINGS) {
      const c = this.ch[w];
      if (this.onSecond) this.onSecond(w, c.acc / this.count);   // e.g. exposure trackers (a second of real time)
      this.pushBin(w, c.acc / this.count, c.fastMax, c.peak);
      c.acc = 0; c.fastMax = 0; c.peak = 0;
    }
    this.count = 0;
  }

  pushBin(w, meanSquare, fastMax, peak) {
    const c = this.ch[w];
    c.bins.push(meanSquare); c.maxBins.push(fastMax); c.peakBins.push(peak);
    if (c.bins.length > HISTORY_SECONDS) { c.bins.shift(); c.maxBins.shift(); c.peakBins.shift(); }
  }

  // Returns { db, filled } for a box definition; db is null when there is no signal yet
  read(box, cal) {
    const w = WEIGHTINGS.includes(String(box.weighting).toUpperCase()) ? String(box.weighting).toUpperCase() : 'A';
    const c = this.ch[w];
    const dbE = e => (e > 1e-20 ? 10 * Math.log10(e) + cal : null);
    const seconds = Math.max(1, Math.round((box.minutes || 1) * 60));
    switch (box.type) {
      case 'fast': return { db: dbE(c.fast), filled: 1 };
      case 'slow': return { db: dbE(c.slow), filled: 1 };
      case 'leq': {
        const n = Math.min(seconds, c.bins.length);
        let sum = 0;
        for (let i = c.bins.length - n; i < c.bins.length; i++) sum += c.bins[i] * this.fs;
        sum += c.acc;                           // include the second in progress
        const samples = n * this.fs + this.count;
        return { db: samples ? dbE(sum / samples) : null, filled: Math.min(1, (n + this.count / this.fs) / seconds) };
      }
      case 'max': {
        const n = Math.min(seconds, c.maxBins.length);
        let m = c.fastMax;
        for (let i = c.maxBins.length - n; i < c.maxBins.length; i++) if (c.maxBins[i] > m) m = c.maxBins[i];
        return { db: dbE(m), filled: Math.min(1, n / seconds) };
      }
      case 'peak': {                            // highest sample peak in the last ~1 second
        let p = c.peak;
        const last = c.peakBins[c.peakBins.length - 1];
        if (last > p && this.count < this.fs / 2) p = last;
        return { db: p > 1e-10 ? 20 * Math.log10(p) + cal : null, filled: 1 };
      }
      default: return { db: null, filled: 1 };
    }
  }
}

function boxLabel(b) {
  const w = String(b.weighting || 'A').toUpperCase(), m = b.minutes || 1;
  switch (b.type) {
    case 'fast': return { title: `dB${w} Fast`, code: `L${w}F` };
    case 'slow': return { title: `dB${w} Slow`, code: `L${w}S` };
    case 'leq': return { title: `L${w}eq ${m} min`, code: `L${w}eq,${m}m` };
    case 'max': return { title: `dB${w} Max ${m}m`, code: `L${w}Fmax` };
    case 'peak': return { title: `dB${w} Peak`, code: `L${w}peak` };
    case 'dose': return { title: `Exposure since ${b.since || '06:30'}`, code: `L${w}eq` + (b.standard === 'osha' ? ' · OSHA' : b.standard === 'none' ? '' : ' · NIOSH') };
    default: return { title: 'Unknown', code: '' };
  }
}

// ---------------------------------------------------------------- audio capture (ffmpeg)
function inputArgs(device) {
  const d = device === undefined || device === null || device === '' ? null : String(device);
  if (process.platform === 'darwin') return ['-f', 'avfoundation', '-i', `:${d == null ? 'default' : d}`];
  if (process.platform === 'win32') return ['-f', 'dshow', '-i', `audio=${d == null ? '' : d}`];
  return ['-f', process.env.SPL_FFMPEG_FORMAT || 'alsa', '-i', d == null ? 'default' : d];
}

function listDevices(ffmpegPath) {
  const args = process.platform === 'darwin' ? ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']
    : process.platform === 'win32' ? ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']
    : ['-hide_banner', '-sources', 'alsa'];
  return new Promise((resolve, reject) => {
    let out = '';
    const p = spawn(ffmpegPath, args);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('error', reject);
    p.on('close', () => resolve(out));
  });
}

// One ffmpeg per audio device. It reads every channel the inputs on that device need and splits
// them out, so two inputs on the same device (e.g. two Dante Virtual Soundcard channels) never
// open the device twice. opts: { ffmpegPath, device, channels: [1-based channel per meter] }
class SplCapture {
  constructor(opts, meters, onState) {
    this.o = opts; this.meters = Array.isArray(meters) ? meters : [meters]; this.onState = onState;
    this.channels = (opts.channels || [opts.channel]).map(c => Math.max(1, parseInt(c, 10) || 1));
    this.proc = null; this.lastErr = ''; this.running = false; this.leftover = null;
  }

  start() {
    const o = this.o, n = this.channels.length;
    // pan=Nc|c0=c<a>|c1=c<b>...: output channel i = the device channel meter i listens to
    const pan = `pan=${n === 1 ? 'mono' : n + 'c'}|` + this.channels.map((c, i) => `c${i}=c${c - 1}`).join('|');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin',
      ...inputArgs(o.device),
      '-af', pan, '-ar', String(FS), '-ac', String(n), '-f', 'f32le', 'pipe:1'];
    let p;
    try { p = spawn(o.ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return this._failed(e.message); }
    this.proc = p; this.lastErr = '';
    p.on('error', e => this._failed(e.code === 'ENOENT'
      ? 'ffmpeg is not installed (or ffmpegPath is wrong). On a Mac: brew install ffmpeg' : e.message));
    p.stderr.on('data', d => { this.lastErr = friendlyError(String(d).trim().split('\n').pop().slice(0, 200), this.channels); });
    const frame = 4 * n;
    p.stdout.on('data', buf => {
      if (this.leftover) { buf = Buffer.concat([this.leftover, buf]); this.leftover = null; }
      const frames = Math.floor(buf.length / frame);
      if (buf.length % frame) this.leftover = buf.subarray(frames * frame);
      const ab = new ArrayBuffer(frames * frame);
      new Uint8Array(ab).set(buf.subarray(0, frames * frame));
      const all = new Float32Array(ab);
      if (n === 1) this.meters[0].process(all);
      else for (let m = 0; m < n; m++) {                 // de-interleave channel m
        const one = new Float32Array(frames);
        for (let i = 0, j = m; i < frames; i++, j += n) one[i] = all[j];
        this.meters[m].process(one);
      }
      if (!this.running) { this.running = true; this.onState({ ok: true, error: '' }); }
    });
    p.on('close', code => {
      this.proc = null;
      if (this.running || this.lastErr || code) this._failed(this.lastErr || `audio capture stopped (code ${code})`);
    });
    // Watchdog: restart if audio stops arriving
    clearInterval(this.dog);
    this.dog = setInterval(() => {
      if (this.proc && this.running && Date.now() - this.meters[0].lastSample > 5000) {
        this.lastErr = 'no audio arriving from the device';
        this.proc.kill('SIGKILL');
      }
    }, 2000);
  }

  _failed(msg) {
    if (this.stopped) return;
    this.running = false;
    this.onState({ ok: false, error: msg });
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.start(), 5000);
  }
}

// Turn ffmpeg's terse errors into something a volunteer can act on
function friendlyError(msg, channels) {
  if (/pan|channel/i.test(msg) && /(not|invalid|out of range|exist)/i.test(msg))
    return `The device doesn't have channel ${Math.max(...channels)}. Use Test to see its channels. (${msg})`;
  if (/Input\/output error|Device or resource busy|could not|failed to/i.test(msg))
    return `Can't open the audio device. Check the device choice and microphone permission. (${msg})`;
  return msg;
}

// Listen to a device for a few seconds and report each channel's level.
// Resolves { channels, levels: [dBFS or null per channel], layout }
function probeDevice(ffmpegPath, device, seconds = 3) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'info', '-nostdin', ...inputArgs(device),
      '-t', String(seconds), '-f', 'f32le', 'pipe:1'];
    let p;
    try { p = spawn(ffmpegPath || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return reject(e); }
    let err = '', chunks = [], size = 0;
    const kill = setTimeout(() => p.kill('SIGKILL'), (seconds + 8) * 1000);
    p.on('error', e => { clearTimeout(kill); reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message)); });
    p.stderr.on('data', d => { err += d; });
    p.stdout.on('data', d => { if (size < 64e6) { chunks.push(d); size += d.length; } });
    p.on('close', () => {
      clearTimeout(kill);
      // Find the channel count in ffmpeg's description of the input stream
      const m = err.match(/Stream #0:\d+.*?Audio:[^\n]*?(\d+) Hz,\s*([^,\n]+)/);
      const layout = m ? m[2].trim() : '';
      const named = { mono: 1, stereo: 2, '2.1': 3, '3.0': 3, quad: 4, '4.0': 4, '4.1': 5, '5.0': 5, '5.1': 6, '6.0': 6,
                      '6.1': 7, '7.0': 7, '7.1': 8, octagonal: 8, hexadecagonal: 16 };
      const channels = named[layout.replace(/\(.*\)/, '')] || parseInt(layout, 10) || 0;
      if (!size || !channels) {
        const last = err.trim().split('\n').filter(l => !/^\s*(Input|Stream|Duration|Output|Metadata|Press)/.test(l)).pop() || 'no audio was captured';
        return reject(new Error(friendlyError(last.slice(0, 200), [1])));
      }
      const buf = Buffer.concat(chunks), frames = Math.floor(buf.length / 4 / channels);
      const sum = new Array(channels).fill(0);
      for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) { const v = buf.readFloatLE((i * channels + c) * 4); sum[c] += v * v; }
      const levels = sum.map(e => { const ms = e / Math.max(1, frames); return ms > 1e-12 ? Math.round(10 * Math.log10(ms) * 10) / 10 : null; });
      resolve({ channels, levels, layout });
    });
  });
}

// ---------------------------------------------------------------- daily noise exposure
// A running LAeq (or LCeq / LZeq) from a time of day ("since", e.g. 06:30) for a number of hours, and the daily
// noise dose so far: NIOSH (85 dB(A) for 8 hours, 3 dB exchange rate; the hearing-safety recommendation) or OSHA
// (90 dB(A) for 8 hours, 5 dB exchange rate, levels below 80 dB(A) not counted; the US legal minimum). 100% = the
// day's allowance. Fed one second at a time (the meter's onSecond); the totals are kept on disk across restarts.
const DOSE = {
  niosh: L => 1 / (8 * 3600 / Math.pow(2, (L - 85) / 3)),
  osha: L => (L < 80 ? 0 : 1 / (8 * 3600 / Math.pow(2, (L - 90) / 5))),
};
function periodOf(since, hours, now = Date.now()) {   // the latest start at "since" (today or yesterday) and its end
  const m = String(since || '06:30').match(/^(\d{1,2}):(\d{2})$/) || [0, 6, 30];
  const d = new Date(now); d.setHours(Math.min(23, +m[1]), Math.min(59, +m[2]), 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  const start = d.getTime();
  return { start, end: start + Math.max(0.25, Math.min(16, Number(hours) || 8)) * 3600e3 };
}
class Exposure {
  constructor() { this.t = {}; }      // key -> { start, end, e, n, niosh, osha }
  key(input, b) { return `${input}|${b.weighting}|${b.since}|${b.hours}`; }
  entry(input, b, now = Date.now()) {
    const k = this.key(input, b), p = periodOf(b.since, b.hours, now);
    let t = this.t[k];
    if (!t || t.start !== p.start) t = this.t[k] = { start: p.start, end: p.end, e: 0, n: 0, niosh: 0, osha: 0, first: 0 };
    return t;
  }
  // one second of mean-square signal (meanSquare, before calibration) for one input / weighting
  add(input, boxes, w, meanSquare, cal, now = Date.now()) {
    for (const b of boxes) {
      if (b.weighting !== w) continue;
      const t = this.entry(input, b, now);
      if (now < t.start || now >= t.end || !(meanSquare > 0)) continue;
      const L = 10 * Math.log10(meanSquare) + cal;
      if (L < cal - 100) continue;                   // silence / nothing arriving
      t.e += meanSquare; t.n++;
      if (!t.first) t.first = now;
      if (cal !== 0) { t.niosh += DOSE.niosh(L); t.osha += DOSE.osha(L); }
    }
  }
  read(input, b, cal, now = Date.now()) {
    const t = this.entry(input, b, now);
    const db = t.n ? 10 * Math.log10(t.e / t.n) + cal : null;
    const std = b.standard === 'osha' ? 'osha' : b.standard === 'none' ? null : 'niosh';
    return { db, dose: std && cal !== 0 && t.n ? t[std] * 100 : null, start: t.start, end: t.end, first: t.first,
             measured: t.n, running: now >= t.start && now < t.end, standard: std };
  }
  toJSON() { return this.t; }
  load(o) { if (o && typeof o === 'object') this.t = o; }
}

module.exports = { Exposure, periodOf, SplMeter, SplCapture, probeDevice, boxLabel, listDevices, weightingSections, response, FS };

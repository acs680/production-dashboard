/*
 * Yamaha TF series (TF1, TF3, TF5, TF-RACK): input channel faders and on/off over Yamaha's remote control
 * text protocol (RCP). TCP port 49280, one command per line, lines end with "\n".
 *
 *   get MIXER:Current/InCh/Fader/Level <ch> 0            -> OK get MIXER:Current/InCh/Fader/Level <ch> 0 <value>
 *   set MIXER:Current/InCh/Fader/Level <ch> 0 <value>    -> OK set ... <value> (OKm when the mixer changed it)
 *   NOTIFY set MIXER:Current/InCh/Fader/Level <ch> 0 <value>   a change made on the mixer or by another client
 *   ERROR ...                                              the mixer refused a command
 *   Fader/Level: dB x 100, -32768 = -inf, up to 1000 (+10 dB).   Fader/On: 1 = on, 0 = off (muted).
 *   Label/Name: the channel name in quotes.   <ch> is 0-based (input 1 = 0); TF input channels 1-40.
 *   mtrstart MIXER:Current/InCh/PreFader <ms>  -> NOTIFY mtr MIXER:Current/InCh/PreFader <word> <hex> <hex> ...
 *     The meter point (PreHPF, PreFader, PostOn) goes at the end of the address, and the address leaves out the
 *     "/Meter" that the parameter list shows (MIXER:Current/Meter/InCh). One hex value per input, input 1 first,
 *     after one extra word. 126 = 0 dB, one step per dB. The mixer stops after about 10 s, so it is renewed.
 *     (This is how Bitfocus Companion's yamaha-rcp module asks a TF for meters and reads them.)
 *
 * Sources: Yamaha's RCP specifications for its other products (same text format), the Bitfocus Companion
 * "yamaha-rcp" module's TF parameter list (the TF's own prminfo/mtrinfo answers), and community TF notes.
 * Yamaha doesn't publish a TF-only document, so the parser is forgiving: a value it doesn't understand is
 * ignored, and every value is read again every 10 seconds in case a change notice is missed.
 *
 * Safety: only the input channels in o.channels() are ever read or written. Meters are one read-only
 * request for all inputs (that's how the mixer sends them); only the configured channels are used.
 */
'use strict';
const net = require('net');

const LEVEL = 'MIXER:Current/InCh/Fader/Level', ON = 'MIXER:Current/InCh/Fader/On', NAME = 'MIXER:Current/InCh/Label/Name';
// Meter requests to try, in order: Companion's form first, then the parameter list's spelling
const METER_REQ = ['MIXER:Current/InCh/PreFader', 'MIXER:Current/Meter/InCh/PreFader'];
const METER_RX = /^MIXER:Current\/(?:Meter\/)?InCh(?:\/(\w+))?$/;
const MAX_CH = 40;
const NEG_INF = -32768;

// dB <-> the mixer's value (null = -inf)
const toRaw = db => (db == null || db <= -138 ? NEG_INF : Math.max(-13800, Math.min(1000, Math.round(db * 100))));
const fromRaw = v => (v <= -13800 ? null : v / 100);

// Split a line into words, keeping "quoted text" together
function words(line) { return (line.match(/"(?:[^"\\]|\\.)*"|\S+/g) || []).map(w => (w[0] === '"' ? w.slice(1, -1).replace(/\\(.)/g, '$1') : w)); }

function why(e, host, port) {
  if (!host) return 'no TF address set';
  if (e.code === 'ECONNREFUSED') return `${host} refused the connection on port ${port}. Is it a Yamaha TF mixer (and not one already using all its remote connections)?`;
  if (e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' || e.code === 'TIMEOUT' || e.code === 'ETIMEDOUT') return `can’t reach ${host} (check the IP address, and that this computer is on the mixer’s network)`;
  if (e.code === 'ENOTFOUND') return `“${host}” isn’t a known address`;
  return e.message;
}

function createTf(o) {
  // o: { host(), port(), channels() -> [1-based input numbers], onChange(), onMeter(), log(msg) }
  let sock = null, buf = '', timer = null, connected = false, error = '', refused = '', refusedAt = 0, model = '', lastRx = 0, wantKey = '', retryT = null, stopped = false;
  const ch = new Map();           // 1-based input -> { level (dB|null), on (bool), name, meter (0-127), meterAt }
  const allowed = () => new Set(o.channels().filter(n => Number.isInteger(n) && n >= 1 && n <= MAX_CH));
  let meterType = '';             // which meter the mixer sends us ('PreFader' preferred)
  let meterReq = 0, meterSeen = false, meterAsked = 0, meterWarned = false, lastOdd = '';

  function send(line) { if (sock && connected) { sock.write(line + '\n'); return true; } return false; }

  function readAll() {
    for (const n of allowed()) { send(`get ${LEVEL} ${n - 1} 0`); send(`get ${ON} ${n - 1} 0`); send(`get ${NAME} ${n - 1} 0`); }
  }
  function startMeters() {
    if (!allowed().size) return;
    if (send(`mtrstart ${METER_REQ[meterReq]} 100`) && !meterAsked) meterAsked = Date.now();
    // Say once, in the log, if no meters come back (with the last line the mixer sent that we didn't use)
    if (!meterSeen && !meterWarned && meterAsked && Date.now() - meterAsked > 15e3) {
      meterWarned = true;
      o.log(`Yamaha TF: no meter readings after asking for them (“mtrstart ${METER_REQ[meterReq]} 100”).` + (lastOdd ? ` Last line from the mixer we didn’t use: “${lastOdd.slice(0, 160)}”` : ' The mixer sent nothing else either.'));
    }
  }

  function handle(line) {
    lastRx = Date.now();
    const w = words(line.trim());
    if (!w.length) return;
    const status = w[0].toUpperCase();
    if (status === 'ERROR') {
      // e.g. "ERROR set MIXER:... InvalidArgument": shown in Settings, never fatal
      const msg = w.slice(1).join(' ');
      // A refused meter request: try the other spelling before reporting it
      if (w[1] === 'mtrstart' && !meterSeen && meterReq < METER_REQ.length - 1) { o.log(`Yamaha TF: the mixer refused “${msg}”, trying ${METER_REQ[meterReq + 1]}`); meterReq++; startMeters(); return; }
      if (!/^devinfo/.test(w[1] || '')) { if (msg !== refused) o.log(`Yamaha TF: the mixer refused “${msg}”`); refused = msg; refusedAt = Date.now(); o.onChange(); }
      return;
    }
    const odd = () => { lastOdd = line.trim(); };
    if (!['OK', 'OKM', 'NOTIFY'].includes(status)) return odd();
    const action = w[1], addr = w[2];
    if (action === 'devinfo' && addr === 'productname') { model = w[3] || model; o.onChange(); return; }
    if (action === 'mtrstart') return;
    const mm = action === 'mtr' && METER_RX.exec(addr || '');
    if (mm) return meters(mm[1] || '', w.slice(3), line);
    if (action !== 'get' && action !== 'set') return odd();
    if (addr !== LEVEL && addr !== ON && addr !== NAME) return odd();
    const n = Number(w[3]) + 1;
    if (!Number.isInteger(n) || !allowed().has(n) || w[5] == null) return;
    const c = ch.get(n) || {};
    if (addr === LEVEL) { const v = Number(w[5]); if (!Number.isFinite(v)) return; c.level = fromRaw(v); }
    else if (addr === ON) c.on = w[5] === '1';
    else c.name = w[5];
    c.at = Date.now();
    ch.set(n, c);
    o.onChange();
  }
  // "NOTIFY mtr MIXER:Current/InCh/PreFader <word> 1a 2b ..." (the meter point in the address; the word before
  // the values is skipped, as Companion does). Also accepted: the point as that word, or as a separate field.
  function meters(point, rest, line) {
    if (!meterSeen) { meterSeen = true; o.log(`Yamaha TF: meters arriving (“${line.trim().slice(0, 120)}${line.length > 120 ? '…' : ''}”)`); }
    let type = point;
    const hex = x => /^[0-9a-f]{1,2}$/i.test(x);
    // the extra word: always there in Companion's reading; skip it when it isn't a value, or when there's one too many
    if (rest.length && (!hex(rest[0]) || rest.length === MAX_CH + 1)) { const word = rest.shift(); if (!type && !hex(word) && /^(Pre|Post)/.test(word)) type = word; }
    const vals = rest.filter(hex).map(x => parseInt(x, 16));
    if (!vals.length) return;
    if (type) {
      if (!meterType || type === 'PreFader') meterType = type;   // use pre-fader when the mixer sends it
      if (type !== meterType) return;
    }
    // without a meter point: one value per channel, or the three points one after another (pre-fader = the second block)
    const per = vals.length >= MAX_CH * 3 && !type ? MAX_CH : 0;
    const now = Date.now();
    for (const n of allowed()) {
      const v = per ? vals[per + n - 1] : vals[n - 1];
      if (v == null) continue;
      const c = ch.get(n) || {}; c.meter = Math.max(0, Math.min(127, v)); c.meterAt = now; ch.set(n, c);
    }
    o.onMeter();
  }

  function connect() {
    clearTimeout(retryT);
    if (stopped) return;
    const host = String(o.host() || '').trim(), port = Number(o.port()) || 49280;
    wantKey = host + ':' + port;
    if (!host || !allowed().size) { connected = false; error = ''; return; }
    buf = ''; meterType = ''; meterReq = 0; meterSeen = false; meterAsked = 0; meterWarned = false; lastOdd = '';
    const s = net.createConnection({ host, port });
    sock = s;
    s.setNoDelay(true);
    s.setTimeout(5000, () => { if (!connected) s.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })); });
    s.on('connect', () => {
      connected = true; error = ''; lastRx = Date.now();
      s.setTimeout(0);
      o.log(`Yamaha TF connected: ${host}:${port}`);
      send('devinfo productname');
      readAll(); startMeters();
      o.onChange();
    });
    s.on('data', d => {
      buf += d.toString('utf8');
      if (buf.length > 1e6) buf = '';
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); if (line) handle(line); }
    });
    s.on('error', e => {
      const msg = why(e, host, port);
      if (msg !== error) o.log(`Yamaha TF ${host}: ${msg}`);
      error = msg;
    });
    s.on('close', () => {
      if (sock !== s) return;
      if (connected) o.log(`Yamaha TF ${host}: connection closed`);
      connected = false; sock = null;
      for (const c of ch.values()) c.meter = null;
      o.onChange();
      if (!stopped) retryT = setTimeout(connect, 5000);
    });
  }

  function start() {
    stopped = false;
    connect();
    timer = setInterval(() => {
      const key = String(o.host() || '').trim() + ':' + (Number(o.port()) || 49280);
      if (key !== wantKey) { if (sock) sock.destroy(); else connect(); return; }
      if (!sock && !retryT) connect();
      if (!connected) return;
      // read everything again (catches a missed change notice, and shows the mixer is still there)
      readAll(); startMeters();
      if (Date.now() - lastRx > 25e3) { error = 'the mixer stopped answering'; o.log(`Yamaha TF ${key}: no answer for 25 s, reconnecting`); sock.destroy(); }
    }, 8000);
  }
  function stop() { stopped = true; clearInterval(timer); clearTimeout(retryT); if (sock) sock.destroy(); }

  // Writes: only to configured channels, always clamped to the mixer's range
  function setLevel(n, db) {
    if (!allowed().has(n)) return false;
    const ok = send(`set ${LEVEL} ${n - 1} 0 ${toRaw(db)}`);
    if (ok) { const c = ch.get(n) || {}; c.level = fromRaw(toRaw(db)); ch.set(n, c); o.onChange(); }
    return ok;
  }
  function setOn(n, on) {
    if (!allowed().has(n)) return false;
    const ok = send(`set ${ON} ${n - 1} 0 ${on ? 1 : 0}`);
    if (ok) { const c = ch.get(n) || {}; c.on = !!on; ch.set(n, c); o.onChange(); }
    return ok;
  }

  function state() {
    const recent = refused && Date.now() - refusedAt < 60e3 ? 'the mixer refused a command: ' + refused : '';
    return { connected, error: connected ? recent : error, model,
      host: String(o.host() || '').trim(), port: Number(o.port()) || 49280,
      channels: Object.fromEntries([...allowed()].map(n => { const c = ch.get(n) || {};
        return [n, { level: c.level === undefined ? undefined : c.level, on: c.on, name: c.name || '', meter: c.meter == null || Date.now() - (c.meterAt || 0) > 3000 ? null : c.meter }]; })) };
  }

  return { start, stop, state, setLevel, setOn, connected: () => connected };
}

// Settings → Test: connect, ask the model and the named channels' names, report in plain English
function testTf(host, port, inputs) {
  host = String(host || '').trim(); port = Number(port) || 49280;
  return new Promise(resolve => {
    if (!host) return resolve({ ok: false, message: 'Enter the TF’s IP address' });
    const s = net.createConnection({ host, port });
    let buf = '', connected = false, finished = false, model = '';
    const names = {}, errs = [];
    const list = (inputs || []).filter(n => Number.isInteger(n) && n >= 1 && n <= MAX_CH).slice(0, 12);
    const done = r => { if (finished) return; finished = true; clearTimeout(t); s.destroy(); resolve(r); };
    const finish = () => {
      if (!connected) return done({ ok: false, message: `No answer from ${host} within 5 seconds. Check the IP address, and that this computer is on the mixer’s network.` });
      if (!model && !Object.keys(names).length) return done({ ok: false, message: `${host} took the connection on port ${port} but didn’t answer like a Yamaha mixer. Is it a TF (firmware with remote control), and is the port 49280?` });
      const chs = list.map(n => `input ${n}${names[n] != null ? ' “' + names[n] + '”' : ' (no answer)'}`);
      done({ ok: true, model, message: `Reachable: Yamaha ${model || 'mixer'} at ${host}.` + (chs.length ? ' ' + chs.join(', ') + '.' : ' Add the band director inputs below, then test again to see their names.') +
        (errs.length ? ' The mixer refused: ' + errs.join('; ') : '') });
    };
    const t = setTimeout(finish, 5000);
    s.on('connect', () => {
      connected = true;
      s.write('devinfo productname\n');
      for (const n of list) s.write(`get ${NAME} ${n - 1} 0\n`);
    });
    s.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const w = words(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (/^OK/i.test(w[0] || '') && w[1] === 'devinfo' && w[2] === 'productname') model = w[3] || '';
        else if (/^OK/i.test(w[0] || '') && w[1] === 'get' && w[2] === NAME) names[Number(w[3]) + 1] = w[5] || '';
        else if ((w[0] || '') === 'ERROR') errs.push(w.slice(1).join(' '));
      }
      if (model && list.every(n => names[n] != null)) setTimeout(finish, 200);
    });
    s.on('error', e => done({ ok: false, message: why(e, host, port) }));
  });
}

module.exports = { createTf, testTf, toRaw, fromRaw, MAX_CH };

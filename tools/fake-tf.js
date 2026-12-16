#!/usr/bin/env node
/*
 * A stand-in Yamaha TF mixer for testing the band director page without the real one. It speaks the same remote
 * control text protocol (TCP, one command per line) for input channel faders, on/off, names and meters.
 *
 *   node tools/fake-tf.js [--port=49280] [--http=49281] [--model=TF-RACK]
 *
 * Then set Settings → Band director → TF address to 127.0.0.1 (port 49280).
 * Talk simulation for Match now: every input "talks" in bursts; input levels are set with
 *   http://127.0.0.1:49281/talk?ch=5&db=-20     (pre-fader level while talking; db=off for silence)
 * Move a fader as if someone did it on the mixer (the dashboard gets a NOTIFY):
 *   http://127.0.0.1:49281/move?ch=5&db=-6       http://127.0.0.1:49281/mute?ch=5&on=0
 * Every command received:   http://127.0.0.1:49281/log      (JSON; ?clear=1 empties it)
 */
'use strict';
const net = require('net'), http = require('http');
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.split('=')[1] : d; };
const PORT = Number(arg('port', 49280)), HTTP = Number(arg('http', 49281)), MODEL = arg('model', 'TF-RACK');
const N = 40, LEVEL = 'MIXER:Current/InCh/Fader/Level', ON = 'MIXER:Current/InCh/Fader/On', NAME = 'MIXER:Current/InCh/Label/Name';
const METER_RX = /^MIXER:Current\/InCh\/(PreHPF|PreFader|PostOn)$/;   // as a TF takes it: no "/Meter", point at the end

const ch = Array.from({ length: N }, (_, i) => ({ level: -32768, on: 1, name: `ch ${i + 1}`, talk: -24 }));
const clients = new Set(), log = [];
const words = l => (l.match(/"(?:[^"\\]|\\.)*"|\S+/g) || []).map(w => (w[0] === '"' ? w.slice(1, -1) : w));
const val = (addr, c) => addr === LEVEL ? String(c.level) : addr === ON ? String(c.on) : `"${c.name}"`;
const text = (addr, c) => addr === LEVEL ? (c.level <= -13800 ? '"-inf"' : `"${(c.level / 100).toFixed(2)}"`) : addr === ON ? (c.on ? '"ON"' : '"OFF"') : '';

function notify(from, addr, i) {
  const c = ch[i], line = `NOTIFY set ${addr} ${i} 0 ${val(addr, c)} ${text(addr, c)}`.trim() + '\n';
  for (const s of clients) if (s !== from) s.write(line);
}

function handle(s, line) {
  log.push({ at: Date.now(), line }); if (log.length > 5000) log.shift();
  const w = words(line);
  const [cmd, addr] = [w[0], w[1]];
  if (cmd === 'devinfo') return s.write(addr === 'productname' ? `OK devinfo productname "${MODEL}"\n` : addr === 'version' ? 'OK devinfo version "V4.56"\n' : `ERROR devinfo ${addr} UnknownAddress\n`);
  if (cmd === 'devstatus') return s.write('OK devstatus runmode "normal"\n');
  if (cmd === 'scpmode') return s.write(`OK ${line}\n`);
  if (cmd === 'mtrstart') {
    const m = METER_RX.exec(addr || '');
    if (!m) return s.write(`ERROR mtrstart ${addr} UnknownAddress\n`);
    s.meters = s.meters || {}; s.meters[m[1]] = Date.now() + 10000; s.meterMs = Math.max(50, Number(w[2]) || 100);
    return s.write(`OK mtrstart ${addr} ${s.meterMs}\n`);
  }
  if (cmd === 'mtrstop') { s.meters = {}; return s.write(`OK mtrstop ${addr}\n`); }
  if (cmd !== 'get' && cmd !== 'set') return s.write(`ERROR ${cmd} UnknownCommand\n`);
  if (![LEVEL, ON, NAME].includes(addr)) return s.write(`ERROR ${cmd} ${addr} UnknownAddress\n`);
  const i = Number(w[2]), y = Number(w[3]);   // set/get <address> <ch> <0> [value]
  if (!Number.isInteger(i) || i < 0 || i >= N || y !== 0) return s.write(`ERROR ${cmd} ${addr} InvalidArgument\n`);
  const c = ch[i];
  if (cmd === 'get') return s.write(`OK get ${addr} ${i} 0 ${val(addr, c)} ${text(addr, c)}`.trim() + '\n');
  let v = w[4];
  if (v == null) return s.write(`ERROR set ${addr} WrongFormat\n`);
  let changed = false;
  if (addr === LEVEL) { let n = Number(v); if (!Number.isInteger(n)) return s.write(`ERROR set ${addr} InvalidArgument\n`); const was = n; if (n < -13800 && n !== -32768) n = -32768; n = Math.min(1000, n); changed = n !== was; c.level = n; }
  else if (addr === ON) { if (v !== '0' && v !== '1') return s.write(`ERROR set ${addr} InvalidArgument\n`); c.on = Number(v); }
  else c.name = String(v).slice(0, 64);
  s.write(`${changed ? 'OKm' : 'OK'} set ${addr} ${i} 0 ${val(addr, c)} ${text(addr, c)}`.trim() + '\n');
  notify(s, addr, i);
}

// Meters: 0-127 per input (126 = 0 dB, one step per dB), talking in bursts so Match now has something to hear.
// One line per requested point: NOTIFY mtr MIXER:Current/InCh/<point> mtr <40 hex values>
const t0 = Date.now();
function meterLine(type) {
  const t = (Date.now() - t0) / 1000;
  const vals = ch.map((c, i) => {
    if (c.talk == null) return 0;
    const speaking = Math.sin(t * 1.3 + i) > -0.2;                    // talking about 60% of the time
    const db = speaking ? c.talk + (Math.random() * 4 - 3) : -75 + Math.random() * 3;
    const post = type === 'PostOn' ? (c.on ? db + (c.level <= -13800 ? -200 : c.level / 100) : -200) : db;
    return Math.max(0, Math.min(127, Math.round(126 + post)));
  });
  return `NOTIFY mtr MIXER:Current/InCh/${type} mtr ${vals.map(v => v.toString(16).padStart(2, '0')).join(' ')}\n`;
}
setInterval(() => {
  const now = Date.now();
  for (const s of clients) {
    const pts = Object.keys(s.meters || {}).filter(p => s.meters[p] > now);
    if (!pts.length || now - (s.meterAt || 0) < s.meterMs) continue;
    s.meterAt = now; for (const p of pts) s.write(meterLine(p));
  }
}, 25);

net.createServer(s => {
  clients.add(s); s.setNoDelay(true);
  let buf = '';
  s.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, '').trim(); buf = buf.slice(i + 1); if (l) handle(s, l); } });
  s.on('close', () => clients.delete(s)); s.on('error', () => {});
}).listen(PORT, () => console.log(`Fake Yamaha ${MODEL} on port ${PORT} (test controls on http://127.0.0.1:${HTTP}/)`));

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), i = Number(u.searchParams.get('ch')) - 1, c = ch[i];
  const ok = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/log') { const out = log.slice(); if (u.searchParams.get('clear')) log.length = 0; return ok(out); }
  if (u.pathname === '/state') return ok(ch.map((c, i) => ({ ch: i + 1, ...c })));
  if (!c) { res.writeHead(400); return res.end('ch=1..40'); }
  if (u.pathname === '/talk') { const v = u.searchParams.get('db'); c.talk = v === 'off' ? null : Number(v); return ok(c); }
  if (u.pathname === '/move') { const v = u.searchParams.get('db'); c.level = v === 'off' ? -32768 : Math.round(Number(v) * 100); notify(null, LEVEL, i); return ok(c); }
  if (u.pathname === '/mute') { c.on = u.searchParams.get('on') === '1' ? 1 : 0; notify(null, ON, i); return ok(c); }
  if (u.pathname === '/name') { c.name = String(u.searchParams.get('name') || '').slice(0, 64); notify(null, NAME, i); return ok(c); }
  res.writeHead(404); res.end();
}).listen(HTTP, '127.0.0.1');

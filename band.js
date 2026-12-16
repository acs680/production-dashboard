/*
 * Band director page (/band): balance the band director / musician talkback mics and the RESI band director feed
 * on a Yamaha TF (yamaha-tf.js). The TF's input faders are the trims; the SQ's band director channel stays the
 * master. Settings (per campus) in config "bandDirector":
 *   { enabled, tf: { host, port }, sources: [{ id, name, channel (TF input 1-40), trim (± dB), home (dB), role: "local"|"resi" }],
 *     presets: [{ id, name, serviceTypes: [ids] ([] = every service type), levels: { <sourceId>: { level (dB, null = -inf), on } } }] }
 * Every change from the page needs the Controls PIN. The page can only move a fader within the source's trim
 * range around its level in the preset recalled last (or its home level before any preset).
 */
'use strict';
const crypto = require('crypto');
const { createTf, testTf } = require('./yamaha-tf');

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const round = (v, step = 0.5) => Math.round(v / step) * step;
// Meter steps (0-127) to dB: 126 = 0 dB, one step per dB (0 = silent), as Companion's yamaha-rcp module reads a TF.
// Yamaha doesn't document the TF's meter scale, so Match now only ever suggests a change, and a person applies it.
const meterDb = v => (v == null || v <= 0 ? null : v - 126);

function normalize(bd) {
  bd = bd && typeof bd === 'object' ? bd : {};
  const sources = (Array.isArray(bd.sources) ? bd.sources : []).filter(s => s && String(s.name || '').trim()).map((s, i) => {
    const n = Number(s.channel);
    const trim = Number(s.trim), home = Number(s.home);
    return { id: String(s.id || slug(s.name) || 's' + i), name: String(s.name).trim().slice(0, 40),
      channel: Number.isInteger(n) && n >= 1 && n <= 40 ? n : null,
      trim: Number.isFinite(trim) && trim > 0 ? Math.min(40, trim) : 10,
      home: Number.isFinite(home) ? Math.max(-60, Math.min(10, home)) : 0,
      role: s.role === 'resi' ? 'resi' : 'local' };
  });
  const presets = (Array.isArray(bd.presets) ? bd.presets : []).filter(p => p && String(p.name || '').trim()).map((p, i) => ({
    id: String(p.id || slug(p.name) || 'p' + i), name: String(p.name).trim().slice(0, 40),
    serviceTypes: (Array.isArray(p.serviceTypes) ? p.serviceTypes : []).map(String).filter(Boolean),
    levels: p.levels && typeof p.levels === 'object' ? p.levels : {} }));
  return { enabled: !!bd.enabled, host: String((bd.tf && bd.tf.host) || '').trim(), port: Number(bd.tf && bd.tf.port) || 49280, sources, presets };
}

function createBand(o) {
  // o: { cfg() -> config.bandDirector, pin() -> Controls PIN, publish(ev, data), sendOnly(ev, data), planStId(), log(msg) }
  const conf = () => normalize(o.cfg());
  let active = null;          // id of the preset recalled last
  let match = null;           // { state, until, message, suggest }
  let samples = null;         // while measuring: sourceId -> [meter steps]
  const tf = createTf({
    host: () => (conf().enabled ? conf().host : ''), port: () => conf().port,
    channels: () => (conf().enabled ? conf().sources.map(s => s.channel).filter(Boolean) : []),
    onChange: () => { clearTimeout(pubT); pubT = setTimeout(pub, 60); },
    onMeter: () => meterTick(),
    log: o.log,
  });
  let pubT = null, meterT = 0;

  function presetsHere(c) {
    const st = String(o.planStId() || '');
    return c.presets.filter(p => !p.serviceTypes.length || (st && p.serviceTypes.includes(st)));
  }
  function range(c, s) {
    const p = active && c.presets.find(x => x.id === active);
    const lv = p && p.levels[s.id];
    const home = lv && typeof lv.level === 'number' ? lv.level : s.home;
    return { home, min: round(Math.max(-60, home - s.trim)), max: round(Math.min(10, home + s.trim)) };
  }
  function state() {
    const c = conf(), t = tf.state();
    return {
      enabled: c.enabled, controls: !!o.pin(), configured: !!c.host && c.sources.some(s => s.channel),
      connected: t.connected, error: t.error, model: t.model, host: c.host,
      sources: c.sources.map(s => {
        const ch = s.channel ? t.channels[s.channel] || {} : {};
        return { id: s.id, name: s.name, channel: s.channel, role: s.role, ...range(c, s),
          level: ch.level === undefined ? undefined : ch.level, on: ch.on, tfName: ch.name || '' };
      }),
      presets: presetsHere(c).map(p => ({ id: p.id, name: p.name })), active,
      match: match && { state: match.state, until: match.until, message: match.message, suggest: match.suggest || null },
    };
  }
  function pub() { o.publish('band', state()); }

  // Meters (in dB): straight to the band pages only (ten times a second at most), and into Match now's samples
  function meterTick() {
    const c = conf(), t = tf.state(), now = Date.now();
    if (samples) for (const s of c.sources) { const m = s.channel && t.channels[s.channel] && t.channels[s.channel].meter; if (m != null) (samples[s.id] = samples[s.id] || []).push(m); }
    if (now - meterT < 100) return;
    meterT = now;
    o.sendOnly('bandMeter', Object.fromEntries(c.sources.map(s => { const m = s.channel && t.channels[s.channel] ? t.channels[s.channel].meter : null; return [s.id, m == null ? null : m - 126]; })));   // dB, 0 dB = full scale
  }

  // Match now: listen for a few seconds, compare RESI with the local mics, suggest one change to RESI
  function startMatch(seconds = 6) {
    const c = conf();
    if (!c.sources.some(s => s.role === 'resi' && s.channel)) return { error: 'Mark one source as the RESI feed (Settings → Band director) to use Match now.' };
    if (!c.sources.some(s => s.role === 'local' && s.channel)) return { error: 'Add at least one local mic with a TF input to use Match now.' };
    if (!tf.connected()) return { error: 'The TF isn’t connected.' };
    samples = {};
    match = { state: 'measuring', until: Date.now() + seconds * 1000, message: `Listening for ${seconds} seconds: have the RESI director and a local director talk at their normal level.` };
    pub();
    setTimeout(finishMatch, seconds * 1000);
    return { ok: true };
  }
  function finishMatch() {
    const c = conf(), t = tf.state(), got = samples || {};
    samples = null;
    const loud = id => {   // the level while talking: the 90th percentile of the readings above the noise floor
      const v = (got[id] || []).filter(x => x > 126 - 60).sort((a, b) => a - b);
      return v.length >= 5 ? meterDb(v[Math.floor(v.length * 0.9)]) : null;
    };
    const eff = s => {      // what reaches the SQ: the pre-fader level plus the TF fader
      const ch = t.channels[s.channel] || {};
      const l = loud(s.id);
      if (l == null || ch.on === false || ch.level == null) return null;
      return l + (ch.level || 0);
    };
    const resi = c.sources.find(s => s.role === 'resi' && s.channel);
    const locals = c.sources.filter(s => s.role === 'local' && s.channel).map(s => ({ s, e: eff(s) })).filter(x => x.e != null);
    const re = eff(resi);
    if (re == null) match = { state: 'done', message: `${resi.name} was quiet (or muted) while listening. Ask the RESI director to talk, then try again.` };
    else if (!locals.length) match = { state: 'done', message: 'No local mic had signal (or they were muted) while listening. Have a local director talk, then try again.' };
    else {
      // the loudest local mic is the one the band hears (a local mic turned down low shouldn't pull RESI down)
      const top = locals.reduce((a, x) => (x.e > a.e ? x : a)), ref = top.e;
      const now = (t.channels[resi.channel] || {}).level || 0, r = range(c, resi);
      const want = Math.max(r.min, Math.min(r.max, round(now + (ref - re))));
      const diff = ref - re;
      if (Math.abs(diff) < 1) match = { state: 'done', message: `${resi.name} and ${top.s.name} are within 1 dB. No change needed.` };
      else match = { state: 'done',
        message: `${resi.name} is about ${Math.abs(diff).toFixed(1)} dB ${diff > 0 ? 'quieter' : 'louder'} than ${top.s.name}${locals.length > 1 ? ' (the loudest local mic)' : ''}.` +
          (want !== round(now + diff) ? ` The change is limited to its range (${r.min} to ${r.max} dB).` : ''),
        suggest: want === round(now) ? null : { source: resi.id, name: resi.name, from: round(now), to: want } };
    }
    match.at = Date.now();
    pub();
  }

  // ---- HTTP: POST /api/band { pin, action, ... }
  function pinOk(pin) {
    const want = String(o.pin() || '');
    if (!want) return false;
    return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(pin || '')).digest(), crypto.createHash('sha256').update(want).digest());
  }
  async function handle(req, res, url) {
    if (url.pathname !== '/api/band') return false;
    const json = (code, x) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(x)); };
    if (req.method === 'GET') { json(200, state()); return true; }
    if (req.method !== 'POST' || req.headers['x-dashboard-control'] !== '1') { json(400, { error: 'Bad request' }); return true; }
    let b = ''; for await (const d of req) { b += d; if (b.length > 4000) break; }
    let a = {}; try { a = JSON.parse(b || '{}'); } catch { /* ignore */ }
    const c = conf();
    if (!c.enabled) { json(403, { error: 'The band director page is turned off (Settings → Band director).' }); return true; }
    if (!o.pin()) { json(403, { error: 'Controls are turned off (no Controls PIN is set in Settings → ProPresenter).' }); return true; }
    if (!pinOk(a.pin)) { await new Promise(r => setTimeout(r, 800)); json(401, { error: a.pin ? 'Wrong PIN' : 'Enter the Controls PIN', needPin: true }); return true; }
    if (a.action === 'unlock') { json(200, { ok: true }); return true; }
    if (!tf.connected()) { json(503, { error: 'The TF isn’t connected' + (tf.state().error ? ': ' + tf.state().error : '') }); return true; }
    const src = c.sources.find(s => s.id === a.source);
    if (a.action === 'level' || a.action === 'on') {
      if (!src || !src.channel) { json(400, { error: 'That source has no TF input set' }); return true; }
      if (a.action === 'on') { tf.setOn(src.channel, !!a.value); json(200, { ok: true }); return true; }
      const r = range(c, src), v = Number(a.value);
      if (!Number.isFinite(v)) { json(400, { error: 'Bad level' }); return true; }
      tf.setLevel(src.channel, Math.max(r.min, Math.min(r.max, round(v, 0.1))));
      json(200, { ok: true }); return true;
    }
    if (a.action === 'preset') {
      const p = presetsHere(c).find(x => x.id === a.preset);
      if (!p) { json(400, { error: 'That preset isn’t available for this service' }); return true; }
      for (const s of c.sources) {
        const lv = p.levels[s.id];
        if (!s.channel || !lv) continue;
        if (lv.level !== undefined) tf.setLevel(s.channel, typeof lv.level === 'number' ? lv.level : null);
        if (lv.on !== undefined) tf.setOn(s.channel, !!lv.on);
      }
      active = p.id; match = null;
      o.log(`Band director: preset “${p.name}” recalled`);
      pub(); json(200, { ok: true }); return true;
    }
    if (a.action === 'match') { const r = startMatch(); json(r.error ? 400 : 200, r); return true; }
    if (a.action === 'apply') {
      const sg = match && match.suggest, s = sg && c.sources.find(x => x.id === sg.source);
      if (!s || !s.channel) { json(400, { error: 'Nothing to apply' }); return true; }
      const r = range(c, s);
      tf.setLevel(s.channel, Math.max(r.min, Math.min(r.max, sg.to)));
      match = { state: 'done', message: `${s.name} set to ${sg.to} dB.` };
      pub(); json(200, { ok: true }); return true;
    }
    json(400, { error: 'Unknown action' }); return true;
  }

  function start() { tf.start(); setInterval(pub, 5000); pub(); }
  // Settings: the current TF levels of the sources (to copy into a preset)
  function current() { return state().sources.map(s => ({ id: s.id, name: s.name, level: s.level, on: s.on })); }
  return { start, handle, state, current, test: (host, port, inputs) => testTf(host, port, inputs) };
}

module.exports = { createBand, normalize };

/*
 * ProPresenter controls for dashboard pages (the producer's screen, an iPad...).
 * - Only pages with "controls" turned on show them, and every action needs the Controls PIN
 *   (Settings → ProPresenter → Controls). The PIN is never sent to the browser by the Settings page.
 * - Actions use ProPresenter's network API (the same connection the clocks use):
 *   timers (start / stop / reset / ±time / set a countdown), stage message, stage layouts (what each
 *   stage screen shows), slides (previous / next /
 *   a slide of the current presentation), macros, looks, props (on / off), and clearing layers.
 * - Lists (macros, looks, props, the current presentation's slides) are published to the pages as "ppctl".
 */
'use strict';
const crypto = require('crypto');

// "00:25:00" / "-00:01:30" -> seconds
function parseHms(v) {
  if (typeof v === 'number') return Math.round(v);
  let str = String(v || '').trim(), neg = false;
  if (str.startsWith('-')) { neg = true; str = str.slice(1); }
  const n = str.split(':').reduce((a, x) => a * 60 + (Number(x) || 0), 0);
  return Math.round(neg ? -n : n);
}
const LAYERS = ['slide', 'media', 'video_input', 'props', 'messages', 'announcements', 'audio'];
const MAX_BODY = 4000;

function createControls(ctx) {
  // ctx: { ppBase, fetchWithTimeout, publish, pin(), log, refresh(), enabled() }
  const state = { ok: false, error: '', macros: [], looks: [], props: [], currentLook: null, presentation: null, slideIndex: null,
                  stageLayouts: [], stageScreens: [] };   // stageScreens: [{ id, name, layout (current layout id) }]
  let lastPresUuid = null, lastListsAt = 0;

  async function pp(method, p, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await ctx.fetchWithTimeout(ctx.ppBase + p, opts, 3000);
    if (!r.ok) throw new Error(`ProPresenter answered HTTP ${r.status} (${method} ${p})`);
    const txt = await r.text();
    try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
  }
  const idOf = x => (x && x.id) || {};
  const colorOf = c => c && typeof c === 'object' && c.red != null
    ? '#' + [c.red, c.green, c.blue].map(v => Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 255).toString(16).padStart(2, '0')).join('') : null;

  // ---- lists for the pages
  async function poll() {
    if (!ctx.enabled()) return;
    try {
      const now = Date.now();
      if (now - lastListsAt > 30e3) {
        const [m, l] = await Promise.allSettled([pp('GET', '/v1/macros'), pp('GET', '/v1/looks')]);
        if (m.status === 'fulfilled' && Array.isArray(m.value)) state.macros = m.value.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Macro', color: colorOf(x.color) })).filter(x => x.id);
        if (l.status === 'fulfilled' && Array.isArray(l.value)) state.looks = l.value.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Look' })).filter(x => x.id);
        const sl = await pp('GET', '/v1/stage/layouts').catch(() => null);
        if (Array.isArray(sl)) state.stageLayouts = sl.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Layout' })).filter(x => x.id);
        lastListsAt = now;
      }
      const [idx, look, map, props] = await Promise.allSettled([pp('GET', '/v1/presentation/slide_index'), pp('GET', '/v1/look/current'), pp('GET', '/v1/stage/layout_map'), pp('GET', '/v1/props')]);
      // Props, and which are showing now: [{ id: { uuid, name, index }, is_active }]
      if (props.status === 'fulfilled' && Array.isArray(props.value))
        state.props = props.value.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Prop', on: !!x.is_active })).filter(x => x.id);
      // Which layout each stage screen shows: [{ screen: { uuid, name }, layout: { uuid, name } }]
      if (map.status === 'fulfilled' && Array.isArray(map.value))
        state.stageScreens = map.value.map(x => ({ id: idOf({ id: x.screen }).uuid, name: idOf({ id: x.screen }).name || 'Stage screen', layout: idOf({ id: x.layout }).uuid || null })).filter(x => x.id);
      if (look.status === 'fulfilled' && look.value) state.currentLook = idOf(look.value).uuid || null;
      const pi = idx.status === 'fulfilled' && idx.value && idx.value.presentation_index;
      state.slideIndex = pi ? pi.index : null;
      const uuid = pi && pi.presentation_id ? pi.presentation_id.uuid : null;
      if (uuid !== lastPresUuid || (uuid && !state.presentation)) {
        lastPresUuid = uuid;
        state.presentation = null;
        if (uuid) {
          const a = await pp('GET', '/v1/presentation/active').catch(() => null);
          const pres = a && a.presentation;
          if (pres) {
            let n = 0;
            const slides = [];
            for (const g of pres.groups || []) for (const s of g.slides || []) {
              slides.push({ index: n++, group: g.name || '', color: colorOf(g.color), label: s.label || '', text: String(s.text || '').slice(0, 160), enabled: s.enabled !== false });
            }
            state.presentation = { id: idOf(pres).uuid || uuid, name: idOf(pres).name || '', slides };
          }
        }
      }
      state.ok = true; state.error = '';
    } catch (e) { state.ok = false; state.error = e.message; }
    ctx.publish('ppctl', state);
  }
  setInterval(poll, 1500);
  poll();

  // ---- the actions
  async function run(a) {
    const id = String(a.id || '').replace(/[^A-Za-z0-9-]/g, '');
    switch (a.action) {
      case 'timer': {
        if (!['start', 'stop', 'reset'].includes(a.op)) throw new Error('Unknown timer action');
        await pp('GET', `/v1/timer/${id}/${a.op}`);
        return `Timer ${a.op === 'start' ? 'started' : a.op === 'stop' ? 'stopped' : 'reset'}`;
      }
      case 'timer-add': {
        const s = Math.round(Number(a.seconds));
        if (!Number.isFinite(s) || Math.abs(s) > 86400) throw new Error('Bad amount');
        const label = `${s > 0 ? '+' : '−'}${Math.abs(s) >= 60 ? Math.abs(s) / 60 + ' min' : Math.abs(s) + ' s'}`;
        // ProPresenter's own "increment" (the amount goes in the address)
        try { await pp('GET', `/v1/timer/${id}/increment/${s}`); return label; }
        catch (e) { if (!/HTTP (404|405|400)/.test(e.message)) throw e; }
        // Fallback for versions without it (countdowns only): set the length to what's left ± the amount,
        // reset, and start again if it was running
        const cur = await pp('GET', '/v1/timers/current');
        const now = (Array.isArray(cur) ? cur : []).find(t => t && t.id && t.id.uuid === id);
        const t = await pp('GET', `/v1/timer/${id}`);
        if (!now || !t || !t.countdown) throw new Error('Adding time only works on countdown timers with this version of ProPresenter');
        const left = parseHms(now.time) * (now.state === 'overrunning' ? -1 : 1);
        const running = now.state === 'running' || now.state === 'overrunning';
        const next = Math.max(0, left + s);
        t.countdown = { ...t.countdown, duration: next };
        await pp('PUT', `/v1/timer/${id}`, t);
        await pp('GET', `/v1/timer/${id}/reset`);
        if (running) await pp('GET', `/v1/timer/${id}/start`);
        ctx.log(`Control: ProPresenter has no timer increment; set the countdown to ${next} s instead`);
        return label;
      }
      case 'timer-set': {
        const s = Math.round(Number(a.seconds));
        if (!Number.isFinite(s) || s < 0 || s > 86400) throw new Error('Bad duration');
        const t = await pp('GET', `/v1/timer/${id}`);
        if (!t || !t.countdown) throw new Error('Only countdown timers can be set');
        t.countdown = { ...t.countdown, duration: s };
        await pp('PUT', `/v1/timer/${id}`, t);
        return `Set to ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      }
      case 'stage': {
        const text = String(a.text == null ? '' : a.text).slice(0, 500);
        if (text.trim()) { await pp('PUT', '/v1/stage/message', text); return 'Stage message showing'; }
        await pp('DELETE', '/v1/stage/message');
        return 'Stage message cleared';
      }
      case 'slide': {
        if (a.dir === 'next') await pp('GET', '/v1/trigger/next');
        else if (a.dir === 'previous') await pp('GET', '/v1/trigger/previous');
        else {
          const i = parseInt(a.index, 10);
          if (!(i >= 0)) throw new Error('Bad slide');
          await pp('GET', `/v1/presentation/active/${i}/trigger`);
        }
        return a.dir === 'next' ? 'Next slide' : a.dir === 'previous' ? 'Previous slide' : `Slide ${parseInt(a.index, 10) + 1}`;
      }
      case 'stage-layout': {
        const layout = String(a.layout || '').replace(/[^A-Za-z0-9-]/g, '');
        const screens = a.screen === 'all' ? state.stageScreens.map(s => s.id) : [id];
        if (!layout || !screens.length) throw new Error('Pick a stage screen and a layout');
        for (const s of screens) await pp('GET', `/v1/stage/screen/${s}/layout/${layout}`);
        for (const s of state.stageScreens) if (screens.includes(s.id)) s.layout = layout;
        const ln = (state.stageLayouts.find(x => x.id === layout) || {}).name || 'layout';
        const sn = a.screen === 'all' ? 'Every stage screen' : (state.stageScreens.find(x => x.id === id) || {}).name || 'stage screen';
        return `${sn}: ${ln}`;
      }
      case 'macro': {
        await pp('GET', `/v1/macro/${id}/trigger`);
        return `Macro: ${(state.macros.find(m => m.id === id) || {}).name || 'triggered'}`;
      }
      case 'prop': {
        const pr = state.props.find(x => x.id === id), on = a.on != null ? !!a.on : !(pr && pr.on);
        await pp('GET', `/v1/prop/${id}/${on ? 'trigger' : 'clear'}`);
        if (pr) pr.on = on;
        return `${pr ? pr.name : 'Prop'}: ${on ? 'showing' : 'off'}`;
      }
      case 'props-clear': {
        await pp('GET', '/v1/clear/layer/props');
        for (const x of state.props) x.on = false;
        return 'Cleared all props';
      }
      case 'look': {
        await pp('GET', `/v1/look/${id}/trigger`);
        state.currentLook = id;
        return `Look: ${(state.looks.find(m => m.id === id) || {}).name || 'changed'}`;
      }
      case 'clear': {
        const layers = a.layer === 'all' ? LAYERS : [a.layer];
        if (!layers.every(l => LAYERS.includes(l))) throw new Error('Unknown layer');
        for (const l of layers) await pp('GET', `/v1/clear/layer/${l}`);
        return a.layer === 'all' ? 'Cleared everything' : `Cleared ${a.layer.replace('_', ' ')}`;
      }
      default: {
        const msg = ctx.extra ? await ctx.extra(a) : null;   // e.g. Services Live controls
        if (msg == null) throw new Error('Unknown action');
        return msg;
      }
    }
  }

  // ---- HTTP: POST /api/control  { pin, action, ... }  and  GET /api/control/thumb?p=<uuid>&i=<index>
  const recentFails = new Map();
  function pinOk(pin) {
    const want = String(ctx.pin() || '');
    if (!want) return false;   // no PIN set: controls are off
    const a = crypto.createHash('sha256').update(String(pin || '')).digest(), b = crypto.createHash('sha256').update(want).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  async function handle(req, res, url) {
    if (url.pathname === '/api/control/thumb' && req.method === 'GET') {
      if (!ctx.enabled()) { res.writeHead(404); res.end(); return true; }
      const p = String(url.searchParams.get('p') || '').replace(/[^A-Za-z0-9-]/g, ''), i = parseInt(url.searchParams.get('i'), 10);
      try {
        const r = await ctx.fetchWithTimeout(`${ctx.ppBase}/v1/presentation/${p}/thumbnail/${i}?quality=240`, {}, 4000);
        if (!r.ok) throw new Error();
        res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'max-age=30' });
        res.end(Buffer.from(await r.arrayBuffer()));
      } catch { res.writeHead(404); res.end(); }
      return true;
    }
    if (url.pathname !== '/api/control') return false;
    if (req.method !== 'POST' || req.headers['x-dashboard-control'] !== '1') { json(res, 400, { error: 'Bad request' }); return true; }
    let raw = '';
    for await (const d of req) { raw += d; if (raw.length > MAX_BODY) { json(res, 413, { error: 'Too large' }); return true; } }
    let a = {}; try { a = JSON.parse(raw || '{}'); } catch { json(res, 400, { error: 'Bad request' }); return true; }
    if (!ctx.pin()) { json(res, 403, { error: 'Controls are turned off (no Controls PIN is set in Settings → ProPresenter).' }); return true; }
    const ip = req.socket.remoteAddress || '';
    if (!pinOk(a.pin)) {
      recentFails.set(ip, (recentFails.get(ip) || 0) + 1);
      await new Promise(r => setTimeout(r, Math.min(5000, 800 * recentFails.get(ip))));
      json(res, 401, { error: a.pin ? 'Wrong PIN' : 'Enter the Controls PIN', needPin: true });
      return true;
    }
    recentFails.delete(ip);
    if (a.action === 'check') { json(res, 200, { ok: true }); return true; }
    try {
      const msg = await run(a);
      ctx.log(`Control (${String(a.page || 'page').slice(0, 30)}): ${msg}`);
      ctx.refresh();
      setTimeout(poll, 200);
      json(res, 200, { ok: true, message: msg });
    } catch (e) {
      const why = e.name === 'AbortError' ? 'ProPresenter didn’t answer' : (e.cause && e.cause.code) || e.message;
      json(res, 502, { error: why });
    }
    return true;
  }
  return { handle, state, LAYERS };
}

module.exports = { createControls, LAYERS };

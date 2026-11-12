/*
 * ProPresenter controls for dashboard pages (the producer's screen, an iPad...).
 * - Only pages with "controls" turned on show them, and every action needs the Controls PIN
 *   (Settings → ProPresenter → Controls). The PIN is never sent to the browser by the Settings page.
 * - Actions use ProPresenter's network API (the same connection the clocks use):
 *   timers (start / stop / reset / ±time / set a countdown), stage message, stage layouts (what each
 *   stage screen shows), slides (previous / next /
 *   a slide or group of the current presentation), macros, looks, props (on / off), messages, audio
 *   (playlist, play / pause, next / previous), video and media transport, and clearing layers.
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
                  messages: [],                                // [{ id, name, template, tokens: [{ name, text }], on }]
                  audio: null,                                 // { playlist: { id, name }, items: [{ id, name, artist, duration }], current: { name, artist, duration, playing, time }, itemId }
                  media: null,                                 // what's playing on the presentation layer: { name, duration, playing, time }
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
        if (l.status === 'fulfilled' && Array.isArray(l.value)) state.looks = l.value.map((x, i) => ({ id: idOf(x).uuid, name: idOf(x).name || 'Look', index: idOf(x).index != null ? Number(idOf(x).index) : i })).filter(x => x.id);
        const sl = await pp('GET', '/v1/stage/layouts').catch(() => null);
        if (Array.isArray(sl)) state.stageLayouts = sl.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Layout' })).filter(x => x.id);
        lastListsAt = now;
      }
      const [idx, look, map, props] = await Promise.allSettled([pp('GET', '/v1/presentation/slide_index'), pp('GET', '/v1/look/current'), pp('GET', '/v1/stage/layout_map'), pp('GET', '/v1/props')]);
      await pollMore();
      // Props, and which are showing now: [{ id: { uuid, name, index }, is_active }]
      if (props.status === 'fulfilled' && Array.isArray(props.value))
        state.props = props.value.map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Prop', on: !!x.is_active })).filter(x => x.id);
      // Which layout each stage screen shows: [{ screen: { uuid, name }, layout: { uuid, name } }]
      if (map.status === 'fulfilled' && Array.isArray(map.value))
        state.stageScreens = map.value.map(x => ({ id: idOf({ id: x.screen }).uuid, name: idOf({ id: x.screen }).name || 'Stage screen', layout: idOf({ id: x.layout }).uuid || null })).filter(x => x.id);
      // The live look has its own ID, never one of the saved looks'. Its index says which saved look it matches;
      // an index past the end means it was changed after picking (so no saved look is highlighted).
      if (look.status === 'fulfilled' && look.value) {
        const lv = idOf(look.value), n = Number(lv.index);
        const byIndex = Number.isInteger(n) ? state.looks.find(x => x.index === n) : null;
        const byName = lv.name ? state.looks.filter(x => x.name === lv.name) : [];
        state.currentLook = (byIndex || (byName.length === 1 ? byName[0] : null) || {}).id || null;
        state.lookModified = !!(Number.isInteger(n) && state.looks.length && n >= state.looks.length && !byName.length);
      }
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
  // Messages (ProPresenter's saved audience messages), the audio playlist and what's playing on each layer
  let audioListId = null;
  async function pollMore() {
    const [msgs, aAct, aFoc, aCur, aTime, vCur, vTime] = await Promise.allSettled([
      pp('GET', '/v1/messages'), pp('GET', '/v1/audio/playlist/active'), pp('GET', '/v1/audio/playlist/focused'),
      pp('GET', '/v1/transport/audio/current'), pp('GET', '/v1/transport/audio/time'),
      pp('GET', '/v1/transport/presentation/current'), pp('GET', '/v1/transport/presentation/time')]);
    if (msgs.status === 'fulfilled' && Array.isArray(msgs.value))
      state.messages = msgs.value.map(m => ({ id: idOf(m).uuid, name: idOf(m).name || 'Message', template: String(m.message || ''), on: !!m.is_active,
        // only text tokens can be typed in; timer and clock tokens keep what's set up in ProPresenter
        tokens: (Array.isArray(m.tokens) ? m.tokens : []).filter(t => t && t.name && t.text !== undefined)
          .map(t => ({ name: t.name, text: typeof t.text === 'object' && t.text ? String(t.text.text || '') : String(t.text || '') })) })).filter(m => m.id);
    const val = r => (r.status === 'fulfilled' ? r.value : null);
    const cur = (c, t) => c && (c.name || c.uuid) ? { name: c.name || '', artist: c.artist || '', duration: Number(c.duration) || 0, playing: !!c.is_playing, time: Number(val(t)) || 0 } : null;
    // The audio playlist that's playing, else the one picked in ProPresenter
    const act = val(aAct), foc = val(aFoc), pick = (act && act.playlist && act.playlist.uuid) ? act : (foc && foc.playlist && foc.playlist.uuid ? foc : (foc && foc.uuid ? { playlist: foc } : null));
    const plId = pick && pick.playlist ? pick.playlist.uuid : null;
    let items = state.audio ? state.audio.items : [];
    if (plId && plId !== audioListId) {
      const pl = await pp('GET', `/v1/audio/playlist/${plId}`).catch(() => null);
      const one = Array.isArray(pl) ? pl[0] : pl;
      items = ((one && one.items) || []).map(x => ({ id: idOf(x).uuid, name: idOf(x).name || 'Track', artist: x.artist || '', duration: Number(x.duration) || 0 })).filter(x => x.id);
      audioListId = plId;
    }
    if (!plId) { items = []; audioListId = null; }
    state.audio = plId || cur(val(aCur), aTime) ? { playlist: plId ? { id: plId, name: pick.playlist.name || 'Audio playlist' } : null, items,
      itemId: act && act.item ? act.item.uuid : null, current: cur(val(aCur), aTime) } : null;
    state.media = cur(val(vCur), vTime);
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
      case 'message': {
        const m = state.messages.find(x => x.id === id);
        if (a.op === 'hide') { await pp('GET', `/v1/message/${id}/clear`); if (m) m.on = false; return `${m ? m.name : 'Message'}: hidden`; }
        // Text tokens typed on the page; anything not typed keeps its last value in ProPresenter
        const typed = a.tokens && typeof a.tokens === 'object' ? a.tokens : {};
        const body = ((m && m.tokens) || []).filter(t => typed[t.name] != null).map(t => ({ name: t.name, text: { text: String(typed[t.name]).slice(0, 300) } }));
        await pp('POST', `/v1/message/${id}/trigger`, body);
        if (m) { m.on = true; for (const t of m.tokens) if (typed[t.name] != null) t.text = String(typed[t.name]); }
        return `${m ? m.name : 'Message'}: showing`;
      }
      case 'audio': {
        const ops = { play: '/v1/transport/audio/play', pause: '/v1/transport/audio/pause', next: '/v1/trigger/audio/next', previous: '/v1/trigger/audio/previous' };
        if (a.op === 'track') {
          const pl = state.audio && state.audio.playlist; if (!pl || !id) throw new Error('No audio playlist');
          await pp('GET', `/v1/audio/playlist/${pl.id}/${id}/trigger`);
          return `Playing ${(state.audio.items.find(x => x.id === id) || {}).name || 'track'}`;
        }
        if (!ops[a.op]) throw new Error('Unknown audio action');
        await pp('GET', ops[a.op]);
        return { play: 'Audio playing', pause: 'Audio paused', next: 'Next track', previous: 'Previous track' }[a.op];
      }
      case 'media': {
        const layer = a.layer === 'announcement' ? 'announcement' : 'presentation';
        if (a.op === 'play' || a.op === 'pause') { await pp('GET', `/v1/transport/${layer}/${a.op}`); return a.op === 'play' ? 'Playing' : 'Paused'; }
        if (a.op === 'back' || a.op === 'forward') {
          const n = Math.max(1, Math.min(600, Math.round(Number(a.seconds) || 10)));
          await pp('GET', `/v1/transport/${layer}/skip_${a.op === 'back' ? 'backward' : 'forward'}/${n}`);
          return `${a.op === 'back' ? 'Back' : 'Ahead'} ${n} s`;
        }
        if (a.op === 'end') { await pp('GET', `/v1/transport/${layer}/go_to_end`); return 'Jumped to the end'; }
        throw new Error('Unknown media action');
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

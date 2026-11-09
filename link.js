/*
 * Campus link: one campus (the hub, i.e. the main campus) keeps the settings for every campus; the other
 * campuses' Macs (agents) connect to it, get their settings from it and report how they're doing.
 *
 * - Only the agent opens connections (to the hub), so the hub never needs to reach the campuses.
 *   Over Tailscale the hub's address is its Tailscale name or 100.x.x.x address.
 * - Each campus has its own link key. The hub stores only a hash of it; the key travels in the join
 *   code the hub's Settings page shows once.
 * - The agent long-polls the hub: settings changes arrive within a second or two, and connection tests
 *   for that campus run on that campus's Mac.
 * - The agent keeps the last settings it got (hub-config.json), so it keeps working if the link drops.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');

const HEADER = 'x-dashboard-link';
const POLL_HOLD_MS = 25e3;
const ONLINE_MS = 75e3;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---------------------------------------------------------------- join codes
// "dash-join:" + base64url({ h: hub address, c: campus id, n: campus name, k: key })
function makeJoinCode(o) {
  return 'dash-join:' + Buffer.from(JSON.stringify({ h: o.hub, c: o.campus, n: o.name, k: o.key })).toString('base64url');
}
function parseJoinCode(code) {
  const m = String(code || '').trim().match(/^dash-join:([A-Za-z0-9_-]+)$/);
  if (!m) throw new Error('That isn\'t a join code. Copy the whole code from Settings → Campuses at the main campus (it starts with "dash-join:").');
  let o;
  try { o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { throw new Error('The join code is incomplete. Copy it again.'); }
  if (!o || !o.h || !o.c || !o.k) throw new Error('The join code is incomplete. Copy it again.');
  return { hub: normalizeHub(o.h), campus: String(o.c), name: String(o.n || o.c), key: String(o.k) };
}
function normalizeHub(h) {
  let s = String(h || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s);
  if (!u.port && u.protocol === 'http:') u.port = '8080';
  return u.origin;
}

// ---------------------------------------------------------------- hub
function createHub(ctx) {
  // ctx: { readUserCfg, log }
  const status = {};          // campus id -> { at, info, lists, spl }
  const seen = {};            // campus id -> last request time
  const waiters = new Map();  // campus id -> Set of { res, timer }
  const jobs = {};            // campus id -> [job]
  const pendingJobs = new Map();
  const liveWanted = {};      // campus id -> time the Settings page last asked for live SPL readings

  function campusFor(req) {
    const [id, key] = String(req.headers[HEADER] || '').split(/\.(.+)/);
    if (!id || !key) return null;
    let user;
    try { user = ctx.readUserCfg(); } catch { return null; }
    const c = (Array.isArray(user.campuses) ? user.campuses : []).find(x => x && x.id === id);
    const want = c && c.link && c.link.keyHash;
    if (!want || !sameHash(sha(key), want)) return null;
    return { campus: c, user };
  }
  // The settings a campus gets: everything shared, its own campus entry, no other campus's keys
  function tailored(user, id) {
    const c = JSON.parse(JSON.stringify(user));
    delete c.admin; delete c.link;
    for (const x of Array.isArray(c.campuses) ? c.campuses : []) {
      delete x.link;
      if (x.id !== id && x.prodcom) delete x.prodcom.apiKey;
    }
    c.thisCampus = id;
    const hubCampus = user.thisCampus || (user.campuses && user.campuses[0] && user.campuses[0].id);
    c.hubCampus = hubCampus;
    return { config: c, version: sha(JSON.stringify(c)).slice(0, 16) };
  }
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  function body(req) {
    return new Promise((resolve, reject) => {
      let s = '';
      req.on('data', d => { s += d; if (s.length > 1e6) { reject(new Error('too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    });
  }
  // ---- main-campus feed: clocks, order of service, Live and ProdCom, with 20 minutes of history so a
  // campus that (re)connects can replay what it missed and keep its delay
  const HISTORY_MS = 20 * 60e3;
  const history = { pp: [], live: [], prodcom: [] };
  let latestPco = null;
  const feedClients = new Set();
  const feedSend = (res, item) => res.write(`data: ${JSON.stringify(item)}\n\n`);
  function record(e, d) {
    const item = { e, at: Date.now(), d };
    if (e === 'pco') latestPco = item;
    else if (history[e]) {
      const h = history[e];
      h.push(item);
      while (h.length > 1 && h[1].at < item.at - HISTORY_MS) h.shift();
    } else return;
    for (const res of feedClients) feedSend(res, item);
  }
  // Kept across the restart that follows a settings save, so delayed campuses don't lose minutes of the feed
  function saveHistory(file) {
    try { fs.writeFileSync(file, JSON.stringify({ at: Date.now(), history, latestPco })); } catch { /* not important */ }
  }
  function loadHistory(file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!j || Date.now() - j.at > HISTORY_MS) return;
      for (const k of Object.keys(history)) if (Array.isArray(j.history && j.history[k])) history[k] = j.history[k].filter(x => x && x.at > Date.now() - HISTORY_MS);
      if (j.latestPco) latestPco = j.latestPco;
    } catch { /* none saved */ }
  }
  function shareChat(m) {
    const item = { e: 'chat', at: Date.now(), d: m };
    for (const res of feedClients) feedSend(res, item);
  }

  const isLive = id => Date.now() - (liveWanted[id] || 0) < 15e3;
  function wake(id, extra) {
    const set = waiters.get(id);
    if (!set) return;
    for (const w of [...set]) { clearTimeout(w.timer); set.delete(w); w.send(extra); }
  }

  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/link/')) return false;
    const route = url.pathname.slice('/api/link/'.length);
    const who = campusFor(req);
    if (!who) { await new Promise(r => setTimeout(r, 500)); json(res, 401, { error: 'Unknown campus or wrong link key' }); return true; }
    const id = who.campus.id;
    seen[id] = Date.now();
    try {
      if (route === 'config' && req.method === 'GET') {
        const t = tailored(who.user, id);
        json(res, 200, { ...t, campus: { id, name: who.campus.name || id } });
        return true;
      }
      if (route === 'poll' && req.method === 'GET') {
        const { version } = tailored(who.user, id);
        const reply = extra => json(res, 200, { version, live: isLive(id), ...(extra || {}) });
        const q = jobs[id] || [];
        if (q.length) { reply({ job: q.shift() }); return true; }
        if (url.searchParams.get('v') !== version) { reply(); return true; }
        const w = { send: extra => { seen[id] = Date.now(); reply(extra); } };
        w.timer = setTimeout(() => { waiters.get(id).delete(w); w.send(); }, POLL_HOLD_MS);
        if (!waiters.has(id)) waiters.set(id, new Set());
        waiters.get(id).add(w);
        res.on('close', () => { clearTimeout(w.timer); waiters.get(id).delete(w); });
        return true;
      }
      if (route === 'feed' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        const since = Number(url.searchParams.get('since')) || Date.now();
        if (latestPco) feedSend(res, latestPco);
        for (const h of Object.values(history)) {
          // Everything from "since" on, plus the state just before it (unless that's too old to mean anything)
          const i = h.findIndex(x => x.at >= since);
          const before = (i < 0 ? h[h.length - 1] : h[i - 1]) || null;
          if (before && before.at >= since - 60e3) feedSend(res, before);
          if (i >= 0) for (const item of h.slice(i)) feedSend(res, item);
        }
        for (const m of (ctx.sharedChat ? ctx.sharedChat() : [])) feedSend(res, { e: 'chat', at: m.at, d: m });
        res.write(': ready\n\n');
        feedClients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 15e3);
        res.on('close', () => { clearInterval(ping); feedClients.delete(res); });
        return true;
      }
      // ---- audio between campuses (ctx.audio is the main campus's audio exchange)
      if (route === 'audio' && req.method === 'GET' && ctx.audio) {
        const src = String(url.searchParams.get('source') || '');
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.socket.setNoDelay(true);
        const unsub = ctx.audio.subscribe(src, chunk => { if (res.writableLength < 32000) res.write(chunk); });   // slow link: drop, don't lag
        res.on('close', unsub);
        return true;
      }
      if (route === 'audio-up' && req.method === 'POST' && ctx.audio) {
        const local = String(url.searchParams.get('source') || '').replace(/[^a-z0-9-]/g, '');
        const srcId = `${id}.${local}`, meta = { name: String(url.searchParams.get('name') || local).slice(0, 60), campus: who.campus.name || id };
        req.socket.setNoDelay(true);
        let left = null;
        req.on('data', d => {
          if (left) { d = Buffer.concat([left, d]); left = null; }
          if (d.length % 2) { left = d.subarray(d.length - 1); d = d.subarray(0, d.length - 1); }
          if (d.length) ctx.audio.ingest(srcId, meta, d);
        });
        req.on('end', () => json(res, 200, { ok: true }));
        return true;
      }
      if (route === 'chat' && req.method === 'POST') {
        const b = await body(req);
        const ok = ctx.onCampusChat ? ctx.onCampusChat(b.message, who.campus) : false;
        json(res, ok ? 200 : 400, ok ? { ok: true } : { error: 'Not a shared channel' });
        return true;
      }
      if (route === 'status' && req.method === 'POST') {
        const b = await body(req);
        const prev = status[id] || {};
        status[id] = {
          at: Date.now(),
          info: b.info || prev.info || {},
          lists: b.lists || prev.lists || {},
          spl: b.spl !== undefined ? b.spl : prev.spl,
        };
        json(res, 200, { ok: true, live: isLive(id) });
        return true;
      }
      if (route === 'result' && req.method === 'POST') {
        const b = await body(req);
        const p = pendingJobs.get(b.id);
        if (p && p.campus === id) { pendingJobs.delete(b.id); p.resolve(b.result || { ok: false, message: 'No result' }); }
        json(res, 200, { ok: true });
        return true;
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { json(res, 500, { error: e.message }); }
    return true;
  }

  const online = id => (waiters.get(id) && waiters.get(id).size > 0) || Date.now() - (seen[id] || 0) < ONLINE_MS;

  // Run a connection test on a campus's own Mac
  function remoteTest(id, name, what, config, timeoutMs = 20e3) {
    if (!online(id)) return Promise.resolve({ ok: false, message: `${name}'s dashboard isn't connected, so this can't be tested from here.` });
    const job = { id: crypto.randomBytes(8).toString('hex'), type: 'test', what, config };
    return new Promise(resolve => {
      const timer = setTimeout(() => { pendingJobs.delete(job.id); resolve({ ok: false, message: `${name}'s dashboard didn't answer in time.` }); }, timeoutMs);
      pendingJobs.set(job.id, { campus: id, resolve: r => { clearTimeout(timer); resolve({ ...r, message: `On ${name}'s Mac: ${r.message}` }); } });
      (jobs[id] = jobs[id] || []).push(job);
      // Hand it to a waiting poll now; otherwise the next poll picks it up
      if (waiters.get(id) && waiters.get(id).size) wake(id, { job: jobs[id].shift() });
    });
  }
  function wantLive(id) {
    const was = isLive(id);
    liveWanted[id] = Date.now();
    if (!was) wake(id);
    const s = status[id];
    return s && Date.now() - s.at < 10e3 ? s.spl || null : null;
  }
  function summary() {
    const out = {};
    for (const id of new Set([...Object.keys(status), ...Object.keys(seen)])) {
      const s = status[id] || {};
      out[id] = { online: online(id), lastSeen: seen[id] || null, info: s.info || null };
    }
    return out;
  }
  const lists = () => Object.fromEntries(Object.entries(status).map(([id, s]) => [id, s.lists || {}]));
  return { handle, remoteTest, summary, lists, wantLive, online, record, shareChat, saveHistory, loadHistory };
}

// ---------------------------------------------------------------- agent
function createAgent(ctx) {
  // ctx: { link: { hub, campus, key }, cachePath, cachedVersion, fetchWithTimeout, collect(), runTest(what, config),
  //        restart(why), log }
  const { link } = ctx;
  const headers = { [HEADER]: `${link.campus}.${link.key}`, 'Content-Type': 'application/json' };
  const state = { connected: false, connecting: true, lastOk: null, error: '', version: ctx.cachedVersion || null };
  let liveUntil = 0, lastStatus = 0, wasConnected = null, stopped = false, lastErr = '';

  async function call(path, opts = {}, ms = 8000) {
    const r = await ctx.fetchWithTimeout(link.hub + '/api/link/' + path, { ...opts, headers }, ms);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 401 ? 'The hub didn\'t accept this campus\'s link key. Make a new join code at the hub.' : (j.error || `HTTP ${r.status}`));
    return j;
  }
  async function fetchConfig() {
    const j = await call('config');
    const tmp = ctx.cachePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ hub: link.hub, campus: link.campus, version: j.version, at: Date.now(), config: j.config }, null, 2));
    fs.renameSync(tmp, ctx.cachePath);
    return j;
  }
  async function sendStatus(full) {
    try {
      const b = full ? await ctx.collect() : { spl: ctx.collectSpl() };
      const r = await call('status', { method: 'POST', body: JSON.stringify(b) });
      if (r.live) liveUntil = Date.now() + 15e3;
      if (full) lastStatus = Date.now();
    } catch { /* the poll loop reports link problems */ }
  }
  async function runJob(job) {
    let result;
    try { result = await ctx.runTest(job.what, job.config || {}); }
    catch (e) { result = { ok: false, message: e.message }; }
    try { await call('result', { method: 'POST', body: JSON.stringify({ id: job.id, result }) }); } catch { /* hub will time out */ }
  }
  async function loop() {
    let wait = 2000;
    while (!stopped) {
      try {
        // Until connected, ask without a version so the hub answers at once instead of holding the request
        const j = await call('poll?v=' + encodeURIComponent(state.connected ? state.version || '' : ''), {}, 35e3);
        state.connecting = false;
        if (!state.connected) { state.connected = true; if (wasConnected !== true) ctx.log(`Campus link: connected to ${link.hub}`); wasConnected = true; sendStatus(true); }
        state.lastOk = Date.now(); state.error = ''; wait = 2000;
        if (j.live) liveUntil = Date.now() + 15e3;
        if (j.job) runJob(j.job);
        if (j.version && j.version !== state.version) {
          await fetchConfig();
          ctx.restart(state.version ? 'new settings from the hub' : 'first settings from the hub');
          stopped = true; return;
        }
      } catch (e) {
        const msg = e.name === 'AbortError' ? 'the hub didn\'t answer' : (e.cause && e.cause.code) || e.message;
        state.connected = false; state.connecting = false; state.error = msg;
        if (wasConnected !== false || msg !== lastErr) ctx.log(`Campus link: can't reach the hub at ${link.hub} (${msg}). ${state.version ? 'Using the last settings it sent.' : ''}`);
        wasConnected = false; lastErr = msg;
        await new Promise(r => setTimeout(r, wait));
        wait = Math.min(wait * 2, 30e3);
      }
    }
  }
  // ---- main-campus feed (Server-Sent Events from the hub), replayed after the campus's delay
  // ctx.feed: { delayMs(), deliver(event, data, at), status(connected), chat(message) }
  const feedState = { connected: false, lastData: 0 };
  const queue = [];
  const lastAt = {};
  async function feedLoop() {
    let wait = 2000;
    while (true) {
      const ctl = new AbortController();
      let watchdog = null;
      try {
        // First time: 16 minutes back, so the delay can later be made longer without a gap
        const since = Object.keys(lastAt).length ? Date.now() - ctx.feed.delayMs() - 15e3 : Date.now() - 16 * 60e3;
        const r = await fetch(link.hub + '/api/link/feed?since=' + since, { headers, signal: ctl.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        feedState.lastData = Date.now();
        watchdog = setInterval(() => { if (Date.now() - feedState.lastData > 45e3) ctl.abort(); }, 5e3);
        const reader = r.body.getReader(), dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          feedState.lastData = Date.now();
          if (!feedState.connected) { feedState.connected = true; ctx.feed.status(true); }
          wait = 2000;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = chunk.split('\n').find(l => l.startsWith('data: '));
            if (!line) continue;
            let item; try { item = JSON.parse(line.slice(6)); } catch { continue; }
            if (item.e === 'chat') { ctx.feed.chat(item.d); continue; }
            if (item.e === 'pco') { ctx.feed.deliver('pco', item.d, item.at); continue; }   // the plan itself isn't delayed
            if (lastAt[item.e] && item.at <= lastAt[item.e]) continue;                       // already have it
            lastAt[item.e] = item.at;
            queue.push(item);
          }
        }
      } catch { /* reconnect below */ }
      clearInterval(watchdog);
      if (feedState.connected) { feedState.connected = false; ctx.feed.status(false); }
      await new Promise(r => setTimeout(r, wait));
      wait = Math.min(wait * 2, 10e3);
    }
  }
  const played = [];   // what was already shown (last 16 minutes), so a longer delay can step back at once
  function releaseDue() {
    const cutoff = Date.now() - ctx.feed.delayMs();
    queue.sort((a, b) => a.at - b.at);
    const due = [];
    while (queue.length && queue[0].at <= cutoff) due.push(queue.shift());
    const newest = {};
    for (const it of due) newest[it.e] = it;
    for (const it of due) { played.push(it); if (newest[it.e] === it) ctx.feed.deliver(it.e, it.d, it.at); }   // skip states already out of date
    while (played.length && played[0].at < Date.now() - 16 * 60e3) played.shift();
    // Never hold more than 20 minutes (e.g. if the delay was shortened)
    while (queue.length > 1 && queue[0].at < Date.now() - 20 * 60e3) queue.shift();
  }
  // The delay got longer: put back what is now "in the future" and show, for each kind, the newest item
  // that is still due. (A shorter delay needs nothing: releaseDue catches up straight away.)
  function rewind() {
    const cutoff = Date.now() - ctx.feed.delayMs();
    const back = [];
    while (played.length && played[played.length - 1].at > cutoff) back.unshift(played.pop());
    if (!back.length) return;
    queue.unshift(...back);
    const kinds = new Set(back.map(x => x.e));
    for (const e of kinds) {
      for (let i = played.length - 1; i >= 0; i--) if (played[i].e === e) { ctx.feed.deliver(e, played[i].d, played[i].at); break; }
    }
  }
  // Shared chat messages from this campus go to the hub, which passes them to the other campuses
  const outbox = [];
  async function flushChat() {
    while (outbox.length) {
      try { await call('chat', { method: 'POST', body: JSON.stringify({ message: outbox[0] }) }); outbox.shift(); }
      catch (e) { if (/HTTP 400|Not a shared/.test(e.message)) outbox.shift(); else return; }
    }
  }
  function sendChat(m) { outbox.push(m); flushChat(); }

  function start() {
    loop();
    if (ctx.feed) { feedLoop(); setInterval(releaseDue, 250); setInterval(flushChat, 10e3); }
    setInterval(() => { if (state.connected && Date.now() - lastStatus > 30e3) sendStatus(true); }, 5e3);
    setInterval(() => { if (state.connected && Date.now() < liveUntil) sendStatus(false); }, 1500);
  }
  // ---- audio between campuses: send this campus's sources up to the hub, fetch the ones it plays
  // ctx.audio = this campus's audio exchange
  function streamReq(method, pathq, onRes) {
    const u = new URL(link.hub + '/api/link/' + pathq);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers: { [HEADER]: headers[HEADER], 'Content-Type': 'application/octet-stream' } }, onRes);
    req.setNoDelay(true);
    return req;
  }
  function sendAudio(id, name) {
    const local = id.split('.').slice(1).join('.');
    const go = () => {
      let unsub = null, done = false;
      const req = streamReq('POST', `audio-up?source=${encodeURIComponent(local)}&name=${encodeURIComponent(name)}`, res => { res.resume(); });
      const again = () => { if (done) return; done = true; if (unsub) unsub(); setTimeout(go, 2000); };
      req.on('error', again); req.on('close', again);
      unsub = ctx.audio.subscribe(id, chunk => { if (req.writableLength < 32000) req.write(chunk); });
    };
    go();
  }
  function fetchAudio(id) {
    const go = () => {
      let done = false;
      const again = () => { if (done) return; done = true; setTimeout(go, 2000); };
      const req = streamReq('GET', `audio?source=${encodeURIComponent(id)}`, res => {
        if (res.statusCode !== 200) { res.resume(); return again(); }
        let left = null;
        res.on('data', d => {
          if (left) { d = Buffer.concat([left, d]); left = null; }
          if (d.length % 2) { left = d.subarray(d.length - 1); d = d.subarray(0, d.length - 1); }
          if (d.length) ctx.audio.ingest(id, {}, d);
        });
        res.on('end', again); res.on('error', again); res.on('close', again);
      });
      req.on('error', again);
      req.end();
    };
    go();
  }
  function startAudio({ sends = [], fetch: wanted = [] }) {
    for (const s of sends) sendAudio(s.id, s.name);
    for (const id of wanted) fetchAudio(id);
  }

  return { start, state, sendChat, feedState, rewind, startAudio };
}

// Check a join code by fetching the settings once (used when joining from the Settings page)
async function tryJoin(code, fetchWithTimeout) {
  const j = parseJoinCode(code);
  let r;
  try { r = await fetchWithTimeout(j.hub + '/api/link/config', { headers: { [HEADER]: `${j.campus}.${j.key}` } }, 6000); }
  catch (e) { throw new Error(`Can't reach the hub at ${j.hub} (${e.name === 'AbortError' ? 'no answer' : (e.cause && e.cause.code) || e.message}). Is Tailscale on at both computers, and is the dashboard running at the hub?`); }
  const b = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('The hub didn\'t accept this join code. It may have been replaced; make a new one at the hub.');
  if (!r.ok) throw new Error(b.error || `The hub answered HTTP ${r.status}`);
  return { ...j, version: b.version, config: b.config, name: (b.campus && b.campus.name) || j.name };
}

module.exports = { createHub, createAgent, makeJoinCode, parseJoinCode, normalizeHub, tryJoin, sha };

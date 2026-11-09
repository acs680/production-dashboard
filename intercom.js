/*
 * Built-in intercom.
 * - Channels (Stage, Audio, Video...), groups (talk to several channels at once) and stations
 *   (which channels a station can talk on or only listen to, and which groups it can use).
 * - Browsers connect over a WebSocket (/intercom/ws) as a station with a name, and send their mic as
 *   8 kHz G.711 mu-law in 20 ms frames (160 bytes, about 64 kbit/s) only while talking.
 * - Every 20 ms the server mixes, for each listener, everyone talking on the channels it listens to
 *   (never its own voice), and sends that back the same way.
 * - Channels marked "all campuses" are shared over the campus link: each campus sends only its own
 *   talkers on that channel (so nothing loops) and mixes in what the other campuses send.
 */
'use strict';
const crypto = require('crypto');
const WS = require('./ws');

const RATE = 8000, FRAME = 160, TICK_MS = 20;
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ch';
const key = s => String(s == null ? '' : s).trim().toLowerCase();

// ---------------------------------------------------------------- G.711 mu-law
const MU_DEC = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff, sign = u & 0x80, exp = (u >> 4) & 7, man = u & 0x0f;
  const mag = ((man << 3) + 0x84) << exp;
  MU_DEC[i] = sign ? 0x84 - mag : mag - 0x84;
}
function muEncode(s) {
  let sign = 0;
  if (s < 0) { sign = 0x80; s = -s; }
  s = Math.min(s, 32635) + 0x84;
  let exp = 7;
  for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
}

function createIntercom(ctx) {
  // ctx: { cfg: intercom section, audio (exchange), campusId, campusName, otherCampuses: [{ id, name }], log }
  const c = ctx.cfg || {};
  const channels = (Array.isArray(c.channels) ? c.channels : []).filter(x => x && String(x.name || '').trim())
    .map(x => ({ name: String(x.name).trim(), color: x.color || '#4EA1FF', shared: !!x.shared }));
  const chByKey = new Map(channels.map(x => [key(x.name), x]));
  const groups = (Array.isArray(c.groups) ? c.groups : []).filter(x => x && String(x.name || '').trim())
    .map(x => ({ name: String(x.name).trim(), channels: (x.channels || []).map(String).filter(n => chByKey.has(key(n))) }));
  const stations = (Array.isArray(c.stations) ? c.stations : []).filter(x => x && String(x.name || '').trim()).map(x => {
    const perms = {};
    for (const p of Array.isArray(x.channels) ? x.channels : []) {
      const ch = p && chByKey.get(key(p.channel));
      if (ch && (p.mode === 'talk' || p.mode === 'listen')) perms[ch.name] = p.mode;
    }
    const gs = (x.groups || []).map(g => groups.find(y => key(y.name) === key(g))).filter(Boolean)
      // a group only talks on the channels this station may talk on
      .map(g => ({ name: g.name, channels: g.channels.map(n => chByKey.get(key(n)).name).filter(n => perms[n] === 'talk') }))
      .filter(g => g.channels.length);
    // hidden: only for dashboard pages (e.g. a green room screen); not offered on the /comms phone page
    return { name: String(x.name).trim(), perms, groups: gs, hidden: !!x.hidden };
  });
  const stationFor = name => stations.find(s => key(s.name) === key(name));
  const enabled = () => !!c.enabled && channels.length > 0 && stations.length > 0;

  const clients = new Set();
  let nextId = 1;

  // ---- remote campuses: shared channels arrive as 16 kHz audio exchange sources; we keep 8 kHz frames
  const remote = new Map();   // sourceId -> { channel, campus, queue: [Int16Array], acc: Int16Array part, last }
  const sourceId = (campusId, ch) => `${campusId}.intercom-${slug(ch.name)}`;
  if (ctx.audio) for (const ch of channels.filter(x => x.shared)) for (const o of ctx.otherCampuses || []) {
    const id = sourceId(o.id, ch);
    const r = { channel: ch.name, campus: o.name, queue: [], acc: [], last: 0 };
    remote.set(id, r);
    ctx.audio.subscribe(id, buf => {
      // 16 kHz -> 8 kHz (average pairs), into 20 ms frames
      for (let i = 0; i + 3 < buf.length; i += 4) r.acc.push((buf.readInt16LE(i) + buf.readInt16LE(i + 2)) >> 1);
      while (r.acc.length >= FRAME) {
        r.queue.push(Int16Array.from(r.acc.splice(0, FRAME)));
        if (r.queue.length > 8) r.queue.shift();          // never more than 160 ms behind
      }
      r.last = Date.now();
    });
  }
  // ---- audio into the intercom (Settings → Audio between campuses → Into the intercom): a campus's audio
  // send (e.g. a hardware partyline, program audio) heard on an intercom channel like a talker
  for (const inj of Array.isArray(ctx.injectors) ? ctx.injectors : []) {
    const ch = inj && chByKey.get(key(inj.channel));
    if (!ch || !inj.source || !ctx.audio) continue;
    const r = { channel: ch.name, campus: inj.label || inj.source, queue: [], acc: [], last: 0, injected: true,
                gain: Math.pow(10, (Number(inj.volume) || 0) / 20) };
    remote.set('inject:' + inj.source + '>' + ch.name, r);
    ctx.audio.subscribe(inj.source, buf => {
      for (let i = 0; i + 3 < buf.length; i += 4) r.acc.push((buf.readInt16LE(i) + buf.readInt16LE(i + 2)) >> 1);
      while (r.acc.length >= FRAME) { r.queue.push(Int16Array.from(r.acc.splice(0, FRAME))); if (r.queue.length > 8) r.queue.shift(); }
      r.last = Date.now();
    });
  }
  // what this campus sends for each shared channel (its own talkers only)
  const sendIds = new Map(channels.filter(x => x.shared).map(ch => [ch.name, sourceId(ctx.campusId || 'here', ch)]));

  const chanSubs = new Map();   // channel name -> Map of fn(frame, whoIsTalking) -> { leaveOutInjected }
  // leaveOutInjected: for playing a channel out to hardware, leave out audio that came in from hardware
  // (the usual "mix-minus" of a 4-wire bridge), so a hardware intercom wired both ways doesn't hear itself
  function subscribeChannel(name, fn, opts) {
    const ch = chByKey.get(key(name));
    if (!ch) return null;
    if (!chanSubs.has(ch.name)) chanSubs.set(ch.name, new Map());
    chanSubs.get(ch.name).set(fn, opts || {});
    return () => chanSubs.get(ch.name).delete(fn);
  }

  // ---- the mixer, every 20 ms
  let lastTally = '';
  function tick() {
    // 1. this tick's frame from each talker (after a short start-up buffer to ride over network jitter)
    const talkers = [];
    for (const cl of clients) {
      cl.frame = null;
      if (!cl.talk.size) { cl.q.length = 0; cl.started = false; continue; }
      if (!cl.started && cl.q.length >= 2) cl.started = true;
      if (cl.started) { cl.frame = cl.q.shift() || null; if (!cl.q.length) cl.started = false; }
      if (cl.frame) talkers.push(cl);
    }
    const remoteNow = [];
    for (const [id, r] of remote) { const f = r.queue.shift(); if (f) remoteNow.push({ id, r, frame: f }); }

    // 2. each campus-shared channel: send this campus's own talkers (and audio fed in here) to the other campuses
    if (ctx.audio) for (const [chName, id] of sendIds) {
      const on = talkers.filter(t => t.talk.has(chName));
      const fed = remoteNow.filter(x => x.r.injected && x.r.channel === chName);
      if (!on.length && !fed.length) continue;
      const out = Buffer.allocUnsafe(FRAME * 4);         // 16 kHz: each sample twice
      for (let i = 0; i < FRAME; i++) {
        let s = 0;
        for (const t of on) s += t.frame[i];
        for (const x of fed) s += x.frame[i] * x.r.gain;
        s = Math.max(-32768, Math.min(32767, s));
        out.writeInt16LE(s, i * 4); out.writeInt16LE(s, i * 4 + 2);
      }
      ctx.audio.ingest(id, { name: `Intercom: ${chName}`, campus: ctx.campusName, local: true }, out);
    }

    // 3. each listener: everyone else talking on a channel it listens to (once each, at that channel's volume)
    for (const cl of clients) {
      if (!cl.listen.size || cl.conn.backlog > 8000) continue;
      const mix = new Int32Array(FRAME);
      let any = false;
      for (const t of talkers) {
        if (t === cl) continue;
        let g = 0;
        for (const ch of t.talk) if (cl.listen.has(ch)) g = Math.max(g, cl.vol[ch] == null ? 1 : cl.vol[ch]);
        if (!g) continue;
        any = true;
        for (let i = 0; i < FRAME; i++) mix[i] += t.frame[i] * g;
      }
      for (const x of remoteNow) {
        if (!cl.listen.has(x.r.channel)) continue;
        const g = (cl.vol[x.r.channel] == null ? 1 : cl.vol[x.r.channel]) * (x.r.gain || 1);
        any = true;
        for (let i = 0; i < FRAME; i++) mix[i] += x.frame[i] * g;
      }
      if (!any) continue;
      const out = Buffer.allocUnsafe(FRAME);
      for (let i = 0; i < FRAME; i++) out[i] = muEncode(Math.max(-32768, Math.min(32767, mix[i] | 0)));
      cl.conn.send(out);
    }

    // 4. channel listeners inside the dashboard (the built-in transcript): the channel's full mix every
    //    20 ms (silence when nobody talks, so the speech engine can finish its sentences) and who is talking
    for (const [chName, fns] of chanSubs) {
      if (!fns.size) continue;
      for (const leaveOut of [false, true]) {
        const these = [...fns].filter(([, o]) => !!o.leaveOutInjected === leaveOut);
        if (!these.length) continue;
        const mix = new Int32Array(FRAME), who = [];
        for (const t of talkers) if (t.talk.has(chName)) { who.push(t.label); for (let i = 0; i < FRAME; i++) mix[i] += t.frame[i]; }
        for (const x of remoteNow) if (x.r.channel === chName && !(leaveOut && x.r.injected)) {
          who.push(x.r.campus); const g = x.r.gain || 1; for (let i = 0; i < FRAME; i++) mix[i] += x.frame[i] * g;
        }
        const out = new Int16Array(FRAME);
        for (let i = 0; i < FRAME; i++) out[i] = Math.max(-32768, Math.min(32767, mix[i] | 0));
        for (const [fn] of these) { try { fn(out, who); } catch { /* one listener can't stop the mixer */ } }
      }
    }

    // 5. who's talking where (for the lights on each channel), sent when it changes
    const tally = {};
    for (const t of clients) for (const ch of t.talk) (tally[ch] = tally[ch] || []).push(t.label);
    for (const r of remote.values()) if (Date.now() - r.last < 400) (tally[r.channel] = tally[r.channel] || []).push(r.campus);
    const sig = JSON.stringify(tally);
    if (sig !== lastTally) { lastTally = sig; const msg = JSON.stringify({ t: 'tally', tally }); for (const cl of clients) cl.conn.send(msg); }
  }
  let nextAt = Date.now();
  setInterval(() => { const now = Date.now(); let n = 0; while (now >= nextAt && n++ < 5) { tick(); nextAt += TICK_MS; } if (now - nextAt > 200) nextAt = now; }, 5);

  // ---- connections
  const pinOk = pin => {
    const want = String(c.pin || '');
    if (!want) return true;
    return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(pin || '')).digest(), crypto.createHash('sha256').update(want).digest());
  };
  function handleUpgrade(req, socket, head, url) {
    if (url.pathname !== '/intercom/ws') return false;
    if (!enabled()) { socket.destroy(); return true; }
    const conn = WS.upgrade(req, socket, head);
    if (!conn) return true;
    let st = stationFor(url.searchParams.get('station'));
    // A page listening in the background: the same channels, listen only (it can never talk)
    if (st && url.searchParams.get('listen') === '1')
      st = { ...st, groups: [], perms: Object.fromEntries(Object.keys(st.perms).map(k => [k, 'listen'])) };
    const name = String(url.searchParams.get('name') || '').trim().slice(0, 30);
    const fail = msg => { conn.send(JSON.stringify({ t: 'error', msg })); setTimeout(() => conn.close(), 300); };
    if (!st) return fail('That station isn’t set up any more. Pick another.'), true;
    if (!pinOk(url.searchParams.get('pin'))) return setTimeout(() => fail('Wrong intercom PIN'), 800), true;
    const cl = { id: nextId++, conn, station: st, label: name && key(name) !== key(st.name) ? `${name} (${st.name})` : st.name, talk: new Set(), listen: new Set(), vol: {}, q: [], started: false, frame: null };
    for (const [ch, m] of Object.entries(st.perms)) if (m) cl.listen.add(ch);
    clients.add(cl);
    ctx.log(`Intercom: ${cl.label} joined`);
    conn.send(JSON.stringify({ t: 'hello', station: st.name, channels: channels.filter(ch => st.perms[ch.name]).map(ch => ({ ...ch, mode: st.perms[ch.name] })),
                               groups: st.groups, campus: ctx.campusName || '', rate: RATE, frame: FRAME }));
    conn.send(JSON.stringify({ t: 'tally', tally: JSON.parse(lastTally || '{}') }));
    conn.on('message', (data, binary) => {
      if (binary) {
        if (!cl.talk.size || data.length !== FRAME) return;
        const f = new Int16Array(FRAME);
        for (let i = 0; i < FRAME; i++) f[i] = MU_DEC[data[i]];
        cl.q.push(f);
        if (cl.q.length > 6) cl.q.shift();                  // keep it under ~120 ms
        return;
      }
      let m; try { m = JSON.parse(data); } catch { return; }
      if (m.t === 'talk') cl.talk = new Set((m.channels || []).map(n => (chByKey.get(key(n)) || {}).name).filter(n => n && st.perms[n] === 'talk'));
      else if (m.t === 'listen') cl.listen = new Set((m.channels || []).map(n => (chByKey.get(key(n)) || {}).name).filter(n => n && st.perms[n]));
      else if (m.t === 'vol') { const ch = chByKey.get(key(m.channel)); if (ch) cl.vol[ch.name] = Math.max(0, Math.min(2, Number(m.v) || 0)); }
    });
    conn.on('close', () => { clients.delete(cl); ctx.log(`Intercom: ${cl.label} left`); });
    return true;
  }

  // ---- the station list for the /comms page
  function handle(req, res, url) {
    if (url.pathname !== '/api/intercom') return false;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const hp = ctx.httpsPort ? ctx.httpsPort() : null, host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
    res.end(JSON.stringify({ enabled: enabled(), needPin: !!c.pin, campus: ctx.campusName || '', stations: stations.filter(s => !s.hidden).map(s => s.name),
                             secure: !!req.socket.encrypted, secureUrl: hp ? `https://${host}:${hp}/comms` : null }));
    return true;
  }
  const status = () => ({ enabled: enabled(), connected: [...clients].map(cl => ({ label: cl.label, talking: [...cl.talk] })) });
  return { handleUpgrade, handle, status, subscribeChannel, channelNames: () => channels.map(c => c.name), sendIds: () => [...sendIds.entries()].map(([ch, id]) => ({ id, name: `Intercom: ${ch}` })),
           fetchIds: () => [...remote.keys()].filter(k => !k.startsWith('inject:')) };
}

module.exports = { createIntercom, muEncode, MU_DEC, slug };

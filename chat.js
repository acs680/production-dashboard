/*
 * Crew chat.
 * - People send messages from the /chat page (phone, tablet or laptop); TV pages show them read-only.
 * - Channels (e.g. "All Crew", "Audio", "Video") and positions come from config.json "chat".
 * - Optional PIN so guests on the church wifi can't post to the screens.
 * - Messages are kept in chat-history.json (so they survive restarts) and cleared after keepHours.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_LEN = 500, MAX_KEEP = 1000, SEND_LIMIT = 6, SEND_WINDOW_MS = 15000;

module.exports = function createChat({ root, cfg, publish, campusName = '', onShared = null }) {
  const file = path.join(root, 'chat-history.json');
  const c = () => cfg.chat || {};
  const key = s => String(s == null ? '' : s).trim().toLowerCase().replace(/[\s\-_.,:;'"’()\/&]+/g, '');
  const channels = () => (Array.isArray(c().channels) ? c().channels : [])
    .map(ch => ({ name: String(ch.name || '').trim(), color: String(ch.color || 'blue'), allCampuses: !!ch.allCampuses }))
    .filter(ch => ch.name);
  const keepMs = () => Math.max(1, Number(c().keepHours) || 12) * 3600e3;

  let messages = [];
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(saved)) messages = saved.filter(m => m && m.text && m.at);
  } catch { /* no history yet */ }

  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { fs.writeFileSync(file + '.tmp', JSON.stringify(messages)); fs.renameSync(file + '.tmp', file); }
      catch (e) { console.warn('Chat: could not save history: ' + e.message); }
    }, 1000);
  }
  function prune() {
    const cutoff = Date.now() - keepMs();
    const before = messages.length;
    messages = messages.filter(m => m.at >= cutoff).slice(-MAX_KEEP);
    return messages.length !== before;
  }
  function broadcast() {
    publish('chat', { enabled: !!c().enabled, channels: channels(), messages: messages.slice(-300) });
  }
  setInterval(() => { if (prune()) { save(); broadcast(); } }, 60e3);
  prune(); broadcast();

  // ---------------------------------------------------------------- sending
  const recent = new Map();   // ip -> [timestamps]
  function rateOk(ip) {
    const now = Date.now(), list = (recent.get(ip) || []).filter(t => now - t < SEND_WINDOW_MS);
    if (list.length >= SEND_LIMIT) { recent.set(ip, list); return false; }
    list.push(now); recent.set(ip, list);
    return true;
  }
  function pinOk(pin) {
    const want = String(c().pin || '');
    if (!want) return true;
    const a = Buffer.from(String(pin || '')), b = Buffer.from(want);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function add(m) {
    messages.push(m);
    prune(); save(); broadcast();
  }
  // Channels marked "All campuses" are shared through the campus link
  const isShared = name => channels().some(ch => ch.allCampuses && key(ch.name) === key(name));
  // A message from another campus (or passed on by the main campus): kept once, in time order
  function addExternal(m) {
    if (!m || !m.id || !m.text || !m.at || !isShared(m.channel) || messages.some(x => x.id === m.id)) return false;
    const clean = { id: String(m.id).slice(0, 40), at: Number(m.at), channel: String(m.channel).slice(0, 60), name: String(m.name || '').slice(0, 40),
                    position: String(m.position || '').slice(0, 40), text: String(m.text).slice(0, MAX_LEN), urgent: !!m.urgent, campus: String(m.campus || '').slice(0, 40) };
    messages.push(clean);
    messages.sort((a, b) => a.at - b.at);
    prune(); save(); broadcast();
    return true;
  }
  const sharedRecent = () => messages.filter(m => isShared(m.channel)).slice(-200);
  function clear() { messages = []; save(); broadcast(); }

  // ---------------------------------------------------------------- HTTP
  function body(req) {
    return new Promise((resolve, reject) => {
      let s = '';
      req.on('data', d => { s += d; if (s.length > 2e4) { reject(new Error('too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    });
  }
  const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };

  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/chat/')) return false;
    const route = url.pathname.slice('/api/chat/'.length);
    try {
      if (route === 'config') {
        json(res, 200, { enabled: !!c().enabled, needPin: !!c().pin, channels: channels(),
                         positions: (Array.isArray(c().positions) ? c().positions : []).map(String).filter(Boolean), maxLength: MAX_LEN, campus: campusName || '' });
        return true;
      }
      if (req.method !== 'POST' || req.headers['x-dashboard-chat'] !== '1') { json(res, 400, { error: 'Bad request' }); return true; }
      const b = await body(req);
      if (route === 'check-pin') { json(res, pinOk(b.pin) ? 200 : 401, pinOk(b.pin) ? { ok: true } : { error: 'Wrong PIN' }); return true; }
      if (route === 'send') {
        if (!c().enabled) { json(res, 403, { error: 'Chat is turned off' }); return true; }
        if (!pinOk(b.pin)) { await new Promise(r => setTimeout(r, 800)); json(res, 401, { error: 'Wrong PIN' }); return true; }
        const ip = req.socket.remoteAddress || '';
        if (!rateOk(ip)) { json(res, 429, { error: 'Slow down a little, then try again' }); return true; }
        const ch = channels().find(x => key(x.name) === key(b.channel));
        if (!ch) { json(res, 400, { error: 'Pick a channel' }); return true; }
        const text = String(b.text || '').replace(/\s+$/, '').replace(/^\s+/, '').slice(0, MAX_LEN);
        const name = String(b.name || '').trim().slice(0, 40);
        if (!text) { json(res, 400, { error: 'Type a message' }); return true; }
        if (!name) { json(res, 400, { error: 'Enter your name' }); return true; }
        const m = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), channel: ch.name, name,
                    position: String(b.position || '').trim().slice(0, 40), text, urgent: !!b.urgent };
        if (campusName) m.campus = campusName;
        add(m);
        if (onShared && ch.allCampuses) onShared(m);
        json(res, 200, { ok: true, message: m });
        return true;
      }
      json(res, 404, { error: 'Not found' });
      return true;
    } catch (e) { json(res, 500, { error: e.message }); return true; }
  }

  return { handle, clear, add, channels, addExternal, isShared, sharedRecent, pinOk };
};

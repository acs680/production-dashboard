/*
 * Settings page backend (/settings).
 * - Password protected: the first visit creates the password (stored hashed in config.json "admin").
 * - Reads and saves config.json. Every save keeps a backup in config-backups/ and restarts the
 *   dashboard so the change applies straight away.
 * - Secrets (Planning Center secret, ProdCom key) are never sent to the browser.
 * - Offers live lists (service types, teams, note categories, timers, channels, audio devices)
 *   and connection tests for the settings form.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

const SECRET_PATHS = [['pco', 'secret'], ['prodcom', 'apiKey'], ['controls', 'pin'], ['intercom', 'pin'], ['sennheiser', 'password']];
const COOKIE = 'dash_admin';
const SESSION_HOURS = 12;
const MAX_BACKUPS = 30;

module.exports = function createAdmin(ctx) {
  const { cfgPath, readConfig, root } = ctx;
  const backupDir = path.join(root, 'config-backups');

  // ---------------------------------------------------------------- file helpers
  function readUserCfg() {
    if (!fs.existsSync(cfgPath)) return {};
    return readConfig(fs.readFileSync(cfgPath, 'utf8'));
  }
  function backup() {
    if (!fs.existsSync(cfgPath)) return null;
    fs.mkdirSync(backupDir, { recursive: true });
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const name = `config-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}.json`;
    fs.copyFileSync(cfgPath, path.join(backupDir, name));
    const all = listBackups();
    for (const b of all.slice(MAX_BACKUPS)) { try { fs.unlinkSync(path.join(backupDir, b.name)); } catch { /* ignore */ } }
    return name;
  }
  function listBackups() {
    if (!fs.existsSync(backupDir)) return [];
    return fs.readdirSync(backupDir).filter(f => /^config-[\d_-]+\.json$/.test(f))
      .map(f => ({ name: f, at: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
  }
  function writeUserCfg(obj) {
    const tmp = cfgPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
    fs.renameSync(tmp, cfgPath);
  }

  // ---------------------------------------------------------------- password + sessions
  const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
  function adminCfg() { try { return readUserCfg().admin || {}; } catch { return {}; } }
  function hasPassword() { return !!adminCfg().passwordHash; }
  function checkPassword(pw) {
    const a = adminCfg();
    if (!a.passwordHash || !a.salt) return false;
    const h = Buffer.from(hashPw(pw, a.salt), 'hex'), want = Buffer.from(a.passwordHash, 'hex');
    return h.length === want.length && crypto.timingSafeEqual(h, want);
  }
  function setPassword(pw) {
    const u = readUserCfg();
    const salt = crypto.randomBytes(16).toString('hex');
    u.admin = { ...(u.admin || {}), salt, passwordHash: hashPw(pw, salt),
                sessionKey: crypto.randomBytes(32).toString('hex') };   // new key logs out old sessions
    if (fs.existsSync(cfgPath)) backup();
    writeUserCfg(u);
  }
  // Sessions are signed tokens, so they survive the restart that follows a save
  function makeToken() {
    const exp = Date.now() + SESSION_HOURS * 3600e3;
    const sig = crypto.createHmac('sha256', adminCfg().sessionKey || 'x').update(String(exp)).digest('hex');
    return `${exp}.${sig}`;
  }
  function validToken(tok) {
    const [exp, sig] = String(tok || '').split('.');
    const key = adminCfg().sessionKey;
    if (!key || !exp || !sig || Number(exp) < Date.now()) return false;
    const want = crypto.createHmac('sha256', key).update(String(exp)).digest('hex');
    return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  }
  function cookieToken(req) {
    const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : '';
  }
  const setCookie = (res, tok, maxAge) =>
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(tok)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`);

  // ---------------------------------------------------------------- config for the form
  const get = (o, p) => p.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
  function setPath(o, p, v) { let x = o; for (const k of p.slice(0, -1)) x = x[k] = x[k] && typeof x[k] === 'object' ? x[k] : {}; x[p[p.length - 1]] = v; }

  function formConfig() {
    const user = readUserCfg();
    const full = ctx.merge(ctx.defaults, user);
    delete full.admin;
    if (full.link) delete full.link.key;     // a campus Mac's link key stays on that Mac
    const secretsSet = {};
    for (const p of SECRET_PATHS) { secretsSet[p.join('.')] = !!get(full, p); if (get(full, p) != null) setPath(full, p, ''); }
    full.views = ctx.resolvedViews();
    // Each campus's ProdCom key is a secret too
    for (const c of Array.isArray(full.campuses) ? full.campuses : []) {
      const k = c && c.prodcom && c.prodcom.apiKey;
      secretsSet[`campuses.${c.id}.prodcom.apiKey`] = !!k;
      if (k) c.prodcom.apiKey = '';
      // Campus link keys: only a hash is stored, and even that stays here
      secretsSet[`campuses.${c.id}.link`] = !!(c.link && c.link.keyHash);
      delete c.link;
    }
    const L = ctx.link || {};
    const agent = L.agent ? L.agent() : null;
    return { config: full, secretsSet, link: agent ? { role: 'campus', agent } : { role: 'hub' }, viewDefaults: ctx.viewDefaults(), viewBase: ctx.viewBase(), builtInViews: ctx.builtInViews(),
             campusInfo: ctx.campusInfo(), deviceDefaults: deviceDefaults(), demo: ctx.demo };
  }
  // Default equipment settings: what a new campus starts with
  function deviceDefaults() {
    const ci = ctx.campusInfo(), d = JSON.parse(JSON.stringify(ctx.defaults));
    const out = {};
    for (const sec of ci.sections) out[sec] = d[sec];
    out.pco = {};
    for (const k of ci.pcoKeys) out.pco[k] = d.pco[k];
    return out;
  }

  // ---------------------------------------------------------------- validation
  function validate(c, isCampus) {
    const errs = [];
    if (!isCampus && c && Array.isArray(c.campuses)) {
      const ids = new Set();
      c.campuses.forEach((cp, i) => {
        if (!cp || !/^[a-z0-9-]+$/.test(String(cp.id || ''))) errs.push({ path: `campuses.${i}`, message: 'campus id can only use lowercase letters, numbers and dashes' });
        else if (ids.has(cp.id)) errs.push({ path: `campuses.${i}`, message: `two campuses use the id "${cp.id}"` });
        else ids.add(cp.id);
        if (!cp || !String(cp.name || '').trim()) errs.push({ path: `campuses.${i}`, message: 'every campus needs a name' });
        const f = cp && cp.follow;
        if (f && f.delaySeconds != null && (typeof f.delaySeconds !== 'number' || f.delaySeconds < 0 || f.delaySeconds > 900))
          errs.push({ path: `campuses.${i}.follow`, message: `${cp.name || cp.id}: the delay must be from 0 to 15 minutes` });
        // check this campus's equipment settings the same way as a single campus
        const merged = { ...c };
        for (const sec of ['propresenter', 'mics', 'shure', 'prodcom', 'comms', 'audio', 'spl', 'bandDirector']) merged[sec] = { ...(c[sec] || {}), ...((cp && cp[sec]) || {}) };
        for (const e of validate(merged, true)) if (/^(propresenter|mics|shure|prodcom|comms|audio|spl|bandDirector)\./.test(e.path)) errs.push({ ...e, path: `campuses.${i}.${e.path}`, message: `${cp.name || cp.id}: ${e.message}` });
      });
    }
    const num = (p, lo, hi, int = true) => {
      const v = get(c, p);
      if (v === undefined || v === null || v === '') return;
      if (typeof v !== 'number' || Number.isNaN(v) || (int && !Number.isInteger(v)) || v < lo || v > hi)
        errs.push({ path: p.join('.'), message: `must be a ${int ? 'whole ' : ''}number from ${lo} to ${hi}` });
    };
    if (!c || typeof c !== 'object' || Array.isArray(c)) return [{ path: '', message: 'Settings are not in the expected format' }];
    if (c.signageUrl != null && String(c.signageUrl).trim() && !/^https?:\/\/[^\s/]+\/?$/i.test(String(c.signageUrl).trim())) errs.push({ path: 'signageUrl', message: 'use the signage tool’s address, like http://192.168.1.10:8090' });
    num(['port'], 1, 65535); num(['serviceLength'], 10, 360); num(['serviceLead'], 0, 120); num(['keywordFlashSeconds'], 0, 3600); num(['chat', 'keepHours'], 1, 168, false); num(['chat', 'alertSeconds'], 3, 600); num(['keywordChatSeconds'], 5, 3600); num(['keywordItemSeconds'], 0, 3600); num(['keywordTimerSeconds'], 0, 3600); num(['cueGoSeconds'], 1, 600); num(['cueOnSeconds'], 0, 3600);
    if (get(c, ['chat', 'channels']) != null && !Array.isArray(get(c, ['chat', 'channels']))) errs.push({ path: 'chat.channels', message: 'must be a list' });
    if (c.keywordAlerts != null && !Array.isArray(c.keywordAlerts)) errs.push({ path: 'keywordAlerts', message: 'must be a list' });
    num(['propresenter', 'port'], 1, 65535); num(['propresenter', 'pollMs'], 100, 10000); num(['propresenter', 'warnSeconds'], 0, 3600);
    num(['pco', 'holdHours'], 0, 48, false); num(['pco', 'refreshSeconds'], 10, 3600); num(['pco', 'liveRefreshSeconds'], 2, 600);
    num(['pco', 'planPollMinutes'], 1, 1440); num(['pco', 'manualPlanHours'], 0.25, 48, false);
    const lg = get(c, ['logo', 'data']);
    if (lg && !/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(lg)) errs.push({ path: 'logo', message: 'must be a PNG, JPEG, GIF, WebP or SVG picture' });
    else if (lg && lg.length > 900e3) errs.push({ path: 'logo', message: 'is too big (keep it under about 600 KB)' });
    num(['shure', 'port'], 1, 65535); num(['shure', 'pollSeconds'], 1, 600); num(['shure', 'lowBatteryBars'], 0, 5);
    num(['prodcom', 'port'], 1, 65535); num(['prodcom', 'dashboardLines'], 1, 30); num(['prodcom', 'productionLines'], 1, 500);
    num(['spl', 'channel'], 1, 128); num(['spl', 'calibration'], -50, 200, false); num(['spl', 'warnMargin'], 0, 30, false);
    const hostOk = h => !h || /^[a-zA-Z0-9.\-:\[\]]+$/.test(String(h));
    for (const p of [['propresenter', 'host'], ['prodcom', 'host']]) if (!hostOk(get(c, p))) errs.push({ path: p.join('.'), message: 'is not a valid address' });
    (get(c, ['shure', 'receivers']) || []).forEach((r, i) => {
      const h = typeof r === 'string' ? r : r && r.host;
      if (!hostOk(h)) errs.push({ path: `shure.receivers.${i}`, message: `receiver "${h}" is not a valid address` });
    });
    (get(c, ['shure', 'sennheiser']) || []).forEach((r, i) => {
      const h = typeof r === 'string' ? r : r && r.host;
      if (!hostOk(h)) errs.push({ path: `shure.sennheiser.${i}`, message: `receiver "${h}" is not a valid address` });
    });
    const checkBoxes = (list, where) => {
      if (list == null) return;
      if (!Array.isArray(list)) return errs.push({ path: where, message: 'must be a list' });
      if (list.length > 6) errs.push({ path: where, message: 'can have at most 6 boxes' });
      list.forEach((b, i) => {
        if (!['fast', 'slow', 'leq', 'max', 'peak', 'dose'].includes(b.type)) errs.push({ path: `${where}.${i}`, message: 'has an unknown reading type' });
        // rolling windows keep at most the last hour; a whole day is an "Exposure since" box
        if ((b.type === 'leq' || b.type === 'max') && b.minutes != null && b.minutes !== '' && (Number(b.minutes) < 1 || Number(b.minutes) > 60))
          errs.push({ path: `${where}.${i}`, message: 'Leq and Max windows can be 1 to 60 minutes. For a whole day (e.g. 7 hours from a call time), use the reading “Exposure since”' });
        if (b.type === 'dose') {
          if (b.since != null && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(b.since).trim())) errs.push({ path: `${where}.${i}`, message: 'Exposure “since” must be a time like 06:30' });
          if (b.hours != null && b.hours !== '' && !(Number(b.hours) >= 0.25 && Number(b.hours) <= 16)) errs.push({ path: `${where}.${i}`, message: 'Exposure hours must be from 0.25 to 16' });
        }
        if (b.limit != null && b.limit !== '' && (typeof b.limit !== 'number' || b.limit < 0 || b.limit > 200)) errs.push({ path: `${where}.${i}`, message: 'limit must be a number from 0 to 200' });
      });
    };
    checkBoxes(get(c, ['spl', 'boxes']), 'spl.boxes');
    // ProPresenter controls: a page can only turn them on once there's a Controls PIN
    const sp = get(c, ['controls', 'stagePresets']);
    if (sp != null && (!Array.isArray(sp) || sp.some(t => typeof t !== 'string' || t.length > 300))) errs.push({ path: 'controls.stagePresets', message: 'each preset must be text of up to 300 characters' });
    const cpin = get(c, ['controls', 'pin']);
    const bd = c.bandDirector;
    if (bd && typeof bd === 'object') {
      if (bd.tf && !hostOk(bd.tf.host)) errs.push({ path: 'bandDirector.tf.host', message: 'is not a valid address' });
      num(['bandDirector', 'tf', 'port'], 1, 65535);
      const srcs = Array.isArray(bd.sources) ? bd.sources : [], names = new Set(), chans = new Map();
      if (bd.sources != null && !Array.isArray(bd.sources)) errs.push({ path: 'bandDirector.sources', message: 'must be a list' });
      srcs.forEach((x, i) => {
        if (!x) return;
        const n = String(x.name || '').trim().toLowerCase(), who = x.name || 'source ' + (i + 1);
        if (n && names.has(n)) errs.push({ path: `bandDirector.sources.${i}`, message: `two sources are called "${x.name}"` });
        names.add(n);
        const k = x.channel;
        if (k != null && k !== '' && (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 40)) errs.push({ path: `bandDirector.sources.${i}`, message: `${who}: the TF input must be 1 to 40 (or blank until you know it)` });
        else if (k) { if (chans.has(k)) errs.push({ path: `bandDirector.sources.${i}`, message: `${who} and ${chans.get(k)} both use TF input ${k}` }); chans.set(k, who); }
        if (x.trim != null && x.trim !== '' && (typeof x.trim !== 'number' || x.trim < 1 || x.trim > 40)) errs.push({ path: `bandDirector.sources.${i}`, message: `${who}: the trim range is 1 to 40 dB` });
        if (x.home != null && x.home !== '' && (typeof x.home !== 'number' || x.home < -60 || x.home > 10)) errs.push({ path: `bandDirector.sources.${i}`, message: `${who}: the home level is -60 to +10 dB` });
      });
      if (srcs.filter(x => x && x.role === 'resi').length > 1) errs.push({ path: 'bandDirector.sources', message: 'only one source can be the RESI feed' });
      (Array.isArray(bd.presets) ? bd.presets : []).forEach((p, i) => {
        if (!p) return;
        for (const [k, v] of Object.entries(p.levels || {})) if (v && v.level != null && (typeof v.level !== 'number' || v.level < -60 || v.level > 10))
          errs.push({ path: `bandDirector.presets.${i}`, message: `${p.name || 'preset ' + (i + 1)}: levels are -60 to +10 dB (or Off)` });
      });
      if (bd.enabled && !String((bd.tf && bd.tf.host) || '').trim()) errs.push({ path: 'bandDirector.tf.host', message: 'enter the TF’s IP address (or turn the page off)' });
    }
    if (cpin && String(cpin).length < 4) errs.push({ path: 'controls.pin', message: 'use at least 4 characters' });
    if (!isCampus) for (const [name, v] of Object.entries(c.views || {}))
      if (v && v.controls && !cpin && !(readUserCfg().controls || {}).pin) errs.push({ path: `views.${name}.controls`, message: 'needs a Controls PIN first (Settings → ProPresenter → Controls)' });
    // Intercom
    const ic = c.intercom;
    if (ic && typeof ic === 'object') {
      for (const [list, what] of [['channels', 'channel'], ['groups', 'group'], ['stations', 'station']]) {
        const seen = new Set();
        (Array.isArray(ic[list]) ? ic[list] : []).forEach((x, i) => {
          const n = String((x && x.name) || '').trim().toLowerCase();
          if (n && seen.has(n)) errs.push({ path: `intercom.${list}.${i}`, message: `two ${what}s are called "${x.name}"` });
          seen.add(n);
        });
      }
      if (ic.enabled && !(ic.stations || []).some(x => x && x.name)) errs.push({ path: 'intercom.stations', message: 'add at least one station' });
    }
    for (const [name, v] of Object.entries(c.views || {})) {
      if (v && v.commsVolume != null && v.commsVolume !== '' && (typeof v.commsVolume !== 'number' || v.commsVolume < 0 || v.commsVolume > 200)) errs.push({ path: `views.${name}.commsVolume`, message: 'volume must be 0 to 200 %' });
    }
    num(['https', 'port'], 1, 65535);
    if (c.https && c.https.enabled && Number(c.https.port) === Number(c.port || 8080)) errs.push({ path: 'https.port', message: 'must be different from the web port' });
    // Audio between campuses
    const au = c.audio;
    if (au && typeof au === 'object') {
      const names = new Set();
      (Array.isArray(au.sends) ? au.sends : []).forEach((x, i) => {
        const n = String((x && x.name) || '').trim().toLowerCase();
        if (n && names.has(n)) errs.push({ path: `audio.sends.${i}`, message: `two sends are called "${x.name}"` });
        names.add(n);
        const k = x && x.channel;
        if (k != null && k !== '' && (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 128)) errs.push({ path: `audio.sends.${i}`, message: `${x.name || 'send ' + (i + 1)}: the input channel must be 1 to 128` });
      });
      (Array.isArray(au.outputs) ? au.outputs : []).forEach((x, i) => {
        const v = x && x.volume;
        if (v != null && v !== '' && (typeof v !== 'number' || v < -60 || v > 20)) errs.push({ path: `audio.outputs.${i}`, message: 'volume must be from -60 to +20 dB' });
        const k = x && x.channel;
        if (k != null && k !== '' && (typeof k !== 'number' || !Number.isInteger(k) || k < 0 || k > 128)) errs.push({ path: `audio.outputs.${i}`, message: 'the output channel must be 1 to 128 (or both 1–2)' });
      });
    }
    // Built-in comms transcription
    const cm = c.comms;
    if (cm && typeof cm === 'object') {
      if (cm.enabled && c.prodcom && c.prodcom.enabled) errs.push({ path: 'comms.enabled', message: 'pick ProdCom or the built-in transcription, not both' });
      const names = new Set();
      (Array.isArray(cm.channels) ? cm.channels : []).forEach((ch, i) => {
        const n = String((ch && ch.name) || '').trim().toLowerCase();
        if (n && names.has(n)) errs.push({ path: `comms.channels.${i}`, message: `two channels are called "${ch.name}"` });
        names.add(n);
        const k = ch && ch.channel;
        if (k != null && k !== '' && (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 128)) errs.push({ path: `comms.channels.${i}`, message: `${ch.name || 'channel ' + (i + 1)}: the input channel must be 1 to 128` });
        const g = ch && ch.gate;
        if (g != null && g !== '' && (typeof g !== 'number' || !Number.isFinite(g) || g < -90 || g > -10)) errs.push({ path: `comms.channels.${i}`, message: `${ch.name || 'channel ' + (i + 1)}: the noise gate is a level from -90 to -10 dBFS (or blank for off)` });
      });
      if (cm.enabled && !names.size) errs.push({ path: 'comms.channels', message: 'add at least one channel' });
      (Array.isArray(cm.replacements) ? cm.replacements : []).forEach((r, i) => {
        if (r && String(r.from || '').trim() && String(r.from).trim().toLowerCase() === String(r.to || '').trim().toLowerCase())
          errs.push({ path: `comms.replacements.${i}`, message: `"${r.from}" is replaced with itself` });
      });
    }
    const ins = get(c, ['spl', 'inputs']);
    if (ins != null) {
      if (!Array.isArray(ins)) errs.push({ path: 'spl.inputs', message: 'must be a list' });
      else {
        if (ins.length > 4) errs.push({ path: 'spl.inputs', message: 'can have at most 4 inputs' });
        ins.forEach((x, i) => {
          const name = x.name || `input ${i + 1}`;
          if (!Number.isInteger(x.channel) || x.channel < 1 || x.channel > 128) errs.push({ path: `spl.inputs.${i}`, message: `${name}: channel must be a whole number from 1 to 128` });
          if (typeof x.calibration !== 'number' || x.calibration < -50 || x.calibration > 200) errs.push({ path: `spl.inputs.${i}`, message: `${name}: calibration must be a number from -50 to 200` });
        });
      }
    }
    for (const [name, v] of Object.entries(c.views || {})) {
      if (!/^[a-z0-9-]+$/.test(name)) errs.push({ path: `views.${name}`, message: 'page names can only use lowercase letters, numbers and dashes' });
      if (['settings', 'api', 'events', 'chat', 'comms', 'intercom', 'analytics', 'band'].includes(name)) errs.push({ path: `views.${name}`, message: `"${name}" can't be used as a page name` });
      if (v && v.splBoxes) checkBoxes(v.splBoxes, `views.${name}.splBoxes`);
    }
    return errs;
  }

  function save(posted) {
    const agent = ctx.link && ctx.link.agent && ctx.link.agent();
    if (agent) return { ok: false, errors: [{ path: '', message: `this campus's settings are made at the main campus (${agent.hub}/settings)` }] };
    const errs = validate(posted);
    if (errs.length) return { ok: false, errors: errs };
    const old = readUserCfg();
    const next = JSON.parse(JSON.stringify(posted));
    // Blank secret = keep the saved one
    for (const p of SECRET_PATHS) if (!get(next, p)) { const o = get(old, p); if (o) setPath(next, p, o); }
    // First switch to campuses: this computer's ProdCom key moves into its campus
    const nextCampuses = Array.isArray(next.campuses) ? next.campuses : [];
    const hadCampuses = Array.isArray(old.campuses) && old.campuses.length;
    const oldTopKey = old.prodcom && old.prodcom.apiKey;
    if (!hadCampuses && nextCampuses.length && oldTopKey) {
      const home = nextCampuses.find(c => c && c.id === next.thisCampus) || nextCampuses[0];
      if (home && !(home.prodcom && home.prodcom.apiKey)) home.prodcom = { ...(home.prodcom || {}), apiKey: oldTopKey };
      if (next.prodcom && next.prodcom.apiKey === oldTopKey) delete next.prodcom.apiKey;
    }
    for (const c of nextCampuses) {
      const before = (Array.isArray(old.campuses) ? old.campuses : []).find(o => o && o.id === c.id);
      // Campus link key: a new key is stored as a hash; "revoke" removes it; otherwise keep the saved one
      const lk = c.link || {};
      if (lk.newKey) c.link = { keyHash: crypto.createHash('sha256').update(String(lk.newKey)).digest('hex') };
      else if (lk.revoke) delete c.link;
      else if (before && before.link && before.link.keyHash) c.link = { keyHash: before.link.keyHash };
      else delete c.link;
      const oldKey = before && before.prodcom && before.prodcom.apiKey;
      if (oldKey && !(c.prodcom && c.prodcom.apiKey)) c.prodcom = { ...(c.prodcom || {}), apiKey: oldKey };
    }
    if (old.admin) next.admin = old.admin;
    // Page settings: the "ownSplBoxes" flag is display-only
    for (const v of Object.values(next.views || {})) delete v.ownSplBoxes;
    const b = backup();
    writeUserCfg(next);
    ctx.requestRestart('settings saved');
    return { ok: true, backup: b };
  }

  // ---------------------------------------------------------------- live lists for dropdowns
  let optCache = null, optAt = 0;
  async function options() {
    if (optCache && Date.now() - optAt < 60e3) return optCache;
    const o = { serviceTypes: [], teams: [], itemNoteCategories: [], planNoteCategories: [], timers: [],
                prodcomChannels: [], shureChannels: [], audioDevices: [], notes: [] };
    const add = (list, v) => { v = String(v || '').trim(); if (v && !list.some(x => x.toLowerCase() === v.toLowerCase())) list.push(v); };
    const pco = ctx.latest.pco || {};
    o.positions = [];
    for (const t of pco.teams || []) { add(o.teams, t.name); for (const m of t.members || []) add(o.positions, m.position); }
    for (const it of pco.items || []) for (const n of it.notes || []) add(o.itemNoteCategories, n.category);
    for (const n of pco.planNotes || []) add(o.planNoteCategories, n.category);
    if (ctx.canUsePco()) {
      try { o.serviceTypes = (await ctx.pcoAll('/service_types?per_page=100')).data.map(s => ({ id: s.id, name: s.attributes.name })); }
      catch (e) { o.notes.push('Planning Center: ' + e.message); }
      for (const st of ctx.serviceTypeList().slice(0, 6)) {
        await Promise.all([
          ctx.pcoAll(`/service_types/${st}/teams?per_page=100`).then(r => r.data.forEach(t => add(o.teams, t.attributes.name))).catch(() => {}),
          ctx.pcoAll(`/service_types/${st}/item_note_categories?per_page=100`).then(r => r.data.forEach(t => add(o.itemNoteCategories, t.attributes.name))).catch(() => {}),
          ctx.pcoAll(`/service_types/${st}/plan_note_categories?per_page=100`).then(r => r.data.forEach(t => add(o.planNoteCategories, t.attributes.name))).catch(() => {}),
        ]);
      }
    }
    for (const n of ctx.timerNames()) add(o.timers, n);
    o.macros = ((ctx.latest.ppctl && ctx.latest.ppctl.macros) || []).map(m => m.name).filter(Boolean);
    try { const st = await ctx.stageLists(); o.stageLayouts = st.layouts; o.stageScreens = st.screens; } catch { o.stageLayouts = []; o.stageScreens = []; }
    for (const c of ctx.prodcomChannels()) add(o.prodcomChannels, c);
    o.shureChannels = ctx.shureChannels();
    try { o.audioDevices = await ctx.audioDevices(); } catch (e) { o.notes.push('Audio devices: ' + e.message); }
    for (const k of ['teams', 'itemNoteCategories', 'planNoteCategories', 'timers', 'prodcomChannels', 'positions']) o[k].sort((a, b) => a.localeCompare(b));
    optCache = o; optAt = Date.now();
    return o;
  }

  // ---------------------------------------------------------------- connection tests
  async function test(what, c, campusId) {
    const saved = readUserCfg();
    const savedCampus = campusId && (Array.isArray(saved.campuses) ? saved.campuses : []).find(x => x && x.id === campusId);
    // A blank secret box means "use the saved one" (this campus's, else the shared one)
    const secret = (field, p) => c[field] || (savedCampus && get(savedCampus, p)) || get(saved, p) || '';
    // Another campus's equipment is tested on that campus's Mac, over the campus link
    const hub = ctx.link && ctx.link.hub, here = ctx.campusInfo().thisCampus;
    if (hub && campusId && here && campusId !== here && ['propresenter', 'prodcom', 'audio', 'ffmpeg', 'comms', 'comms-build', 'tf'].includes(what)) {
      const cc = { ...c };
      if (what === 'prodcom') cc.apiKey = secret('apiKey', ['prodcom', 'apiKey']);
      return hub.remoteTest(campusId, (savedCampus && savedCampus.name) || campusId, what, cc, what === 'comms-build' ? 620e3 : 20e3);
    }
    try {
      if (what === 'propresenter') {
        const r = await ctx.fetchWithTimeout(`http://${c.host}:${c.port}/v1/timers`, {}, 3000);
        if (!r.ok) return { ok: false, message: `ProPresenter answered with HTTP ${r.status}` };
        const list = await r.json();
        return { ok: true, message: `Connected. ${list.length} timer${list.length === 1 ? '' : 's'}: ${list.map(t => t.id && t.id.name).filter(Boolean).join(', ') || 'none'}` };
      }
      if (what === 'pco') {
        const auth = 'Basic ' + Buffer.from(`${c.appId}:${secret('secret', ['pco', 'secret'])}`).toString('base64');
        const r = await ctx.fetchWithTimeout(ctx.pcoApi + '/service_types?per_page=100', { headers: { Authorization: auth } }, 8000);
        if (r.status === 401) return { ok: false, message: 'Planning Center rejected the Application ID or Secret (401)' };
        if (!r.ok) return { ok: false, message: `Planning Center answered with HTTP ${r.status}` };
        const j = await r.json();
        return { ok: true, message: `Connected. Service types: ${j.data.map(s => `${s.attributes.name} (${s.id})`).join(', ')}` };
      }
      if (what === 'prodcom') {
        const key = secret('apiKey', ['prodcom', 'apiKey']);
        const r = await ctx.fetchWithTimeout(`http://${c.host}:${c.port}/api/v1/channels`, { headers: key ? { Authorization: `Bearer ${key}` } : {} }, 3000);
        if (r.status === 401) return { ok: false, message: 'ProdCom wants an API key (or the key is wrong)' };
        if (!r.ok) return { ok: false, message: `ProdCom answered with HTTP ${r.status}` };
        const j = await r.json();
        return { ok: true, message: `Connected. Channels: ${(j.data || []).map(x => x.name).join(', ') || 'none'}` };
      }
      if (what === 'tf') return ctx.tfTest(c.host, c.port, (Array.isArray(c.inputs) ? c.inputs : []).map(Number));
      if (what === 'sennheiser') {
        if (!c.host) return { ok: false, message: 'Enter the receiver’s IP address' };
        const pw = secret('password', ['sennheiser', 'password']);
        if (!pw) return { ok: false, message: 'Enter the 3rd-party password first (Control Cockpit / WSM → Access → 3rd party access → Secure)' };
        return ctx.sennTest(String(c.host).trim(), pw);
      }
      if (what === 'shure') {
        // A hard 4-second limit: a receiver that keeps sending updates must not keep the test waiting
        const r = await new Promise(resolve => {
          const s = net.createConnection({ host: c.host, port: c.port || 2202 });
          let buf = '', connected = false, finished = false;
          const done = v => { if (finished) return; finished = true; clearTimeout(t); s.destroy(); resolve(v); };
          const t = setTimeout(() => done(connected
            ? (/REP\s/.test(buf) ? { ok: true, model: '' } : { ok: false, message: `${c.host} took the connection but didn’t answer. Is it a Shure QLXD or SLXD receiver?` })
            : { ok: false, message: `No answer from ${c.host} within 4 seconds. Check the IP address and that this computer is on the same network.` }), 4000);
          s.on('connect', () => { connected = true; s.write('< GET MODEL >'); });
          s.on('data', d => { buf = (buf + d).slice(-4000); const m = buf.match(/REP\s+MODEL\s+\{?([^}>]*)/); if (m) done({ ok: true, model: m[1].trim() }); });
          s.on('error', e => done({ ok: false, message: e.code === 'ECONNREFUSED' ? `${c.host} refused the connection on port ${c.port || 2202}. Is it a Shure receiver?`
            : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? `Can’t reach ${c.host} from this computer.` : e.code === 'ENOTFOUND' ? `“${c.host}” isn’t a known address.` : e.message }));
        });
        if (!r.ok) return r;
        const chans = (ctx.shureChannels() || []).filter(x => String(x.id).startsWith(c.host + ':')).map(x => x.name);
        return { ok: true, model: r.model, message: `Reachable${r.model ? ': ' + r.model : ''}${chans.length ? '. Channels: ' + chans.join(', ') : ''}` };
      }
      if (what === 'audio') {
        const r = await ctx.probeAudio(c.device, 3);
        const ch = Math.max(1, parseInt(c.channel, 10) || 1);
        const lines = r.levels.map((l, i) => `ch ${i + 1}: ${l == null ? 'silent' : l + ' dBFS'}${i + 1 === ch ? ' \u2190 this input' : ''}`);
        if (ch > r.channels) return { ok: false, message: `This device only has ${r.channels} channel${r.channels === 1 ? '' : 's'}, but the input uses channel ${ch}. ${lines.join(', ')}` };
        const mine = r.levels[ch - 1];
        return { ok: mine != null, message: (mine == null ? `Channel ${ch} is silent. ` : `Channel ${ch} has signal. `) + `The device has ${r.channels} channels: ${lines.join(', ')}` };
      }
      if (what === 'comms' || what === 'comms-build') {
        let r;
        try {
          if (what === 'comms-build') await ctx.comms.build();
          r = await ctx.comms.check(c.language);
        } catch (e) { return { ok: false, message: e.message }; }
        const engine = r.analyzer ? 'Apple SpeechAnalyzer (macOS 26 or newer: live words, then corrected text)'
          : r.legacy ? `Apple on-device dictation${r.legacyOnDevice ? '' : ' (this language isn’t available on-device, so it may need internet)'}` : null;
        if (!engine) return { ok: false, message: `Apple’s speech engine doesn’t support ${r.locale} on this Mac (${r.os}).` };
        const perm = r.analyzer || r.auth === 'authorized' ? '' : r.auth === 'not determined' ? ' The first time it runs, the Mac asks to allow Speech Recognition.' : ` Speech Recognition is ${r.auth}: allow it in System Settings → Privacy & Security → Speech Recognition.`;
        return { ok: r.analyzer || r.auth !== 'denied', message: `${what === 'comms-build' ? 'Built. ' : ''}${engine} for ${r.locale}.${perm}` };
      }
      if (what === 'ffmpeg') {
        const out = await ctx.ffmpegVersion(c.ffmpegPath || 'ffmpeg');
        return { ok: true, message: out };
      }
      return { ok: false, message: 'Unknown test' };
    } catch (e) {
      const why = e.name === 'AbortError' ? 'no answer within a few seconds' : (e.cause && e.cause.code) || e.message;
      return { ok: false, message: `Couldn't connect: ${why}` };
    }
  }

  // ---------------------------------------------------------------- HTTP
  function body(req) {
    return new Promise((resolve, reject) => {
      let s = '';
      req.on('data', d => { s += d; if (s.length > 2e6) { reject(new Error('too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    });
  }
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

  // Returns true when the request was an admin request
  async function handle(req, res, url) {
    if (url.pathname === '/settings' || url.pathname === '/settings/') {
      ctx.serveFile(res, 'settings.html');
      return true;
    }
    if (!url.pathname.startsWith('/api/admin/')) return false;
    const route = url.pathname.slice('/api/admin/'.length);
    try {
      if (req.method === 'POST' && req.headers['x-dashboard-admin'] !== '1') return json(res, 403, { error: 'Missing header' }), true;
      if (route === 'status') return json(res, 200, { hasPassword: hasPassword(), loggedIn: validToken(cookieToken(req)) }), true;
      if (route === 'setup' && req.method === 'POST') {
        if (hasPassword()) return json(res, 409, { error: 'A password is already set' }), true;
        const { password } = await body(req);
        if (!password || String(password).length < 6) return json(res, 400, { error: 'Use at least 6 characters' }), true;
        setPassword(password);
        setCookie(res, makeToken(), SESSION_HOURS * 3600);
        return json(res, 200, { ok: true }), true;
      }
      if (route === 'login' && req.method === 'POST') {
        const { password } = await body(req);
        if (!checkPassword(password)) { await new Promise(r => setTimeout(r, 1000)); return json(res, 401, { error: 'Wrong password' }), true; }
        setCookie(res, makeToken(), SESSION_HOURS * 3600);
        return json(res, 200, { ok: true }), true;
      }
      if (route === 'logout' && req.method === 'POST') { setCookie(res, '', 0); return json(res, 200, { ok: true }), true; }

      // Everything below needs a signed-in session
      if (!validToken(cookieToken(req))) return json(res, 401, { error: 'Please sign in' }), true;
      if (route === 'config' && req.method === 'GET') return json(res, 200, formConfig()), true;
      if (route === 'config' && req.method === 'POST') { const r = save((await body(req)).config); return json(res, r.ok ? 200 : 400, r), true; }
      if (route === 'options') return json(res, 200, { ...await options(), outputDevices: await ctx.outputDevices().catch(() => []),
                                                       campusLists: ctx.link && ctx.link.hub ? ctx.link.hub.lists() : {} }), true;
      if (route === 'test' && req.method === 'POST') { const b = await body(req); return json(res, 200, await test(b.what, b.config || {}, b.campus || null)), true; }
      if (route === 'band-current') return json(res, 200, { sources: ctx.bandCurrent ? ctx.bandCurrent() : [] }), true;
      if (route === 'comms-levels') return json(res, 200, { levels: ctx.comms && ctx.comms.levels ? ctx.comms.levels() : [] }), true;
      if (route === 'link-status') {
        const L = ctx.link || {};
        return json(res, 200, { campuses: L.hub ? L.hub.summary() : {}, agent: L.agent ? L.agent() : null, audio: ctx.audioStatus() }), true;
      }
      if (route === 'link-live') {
        const L = ctx.link || {};
        return json(res, 200, { spl: L.hub ? L.hub.wantLive(String(url.searchParams.get('campus') || '')) : null }), true;
      }
      if (route === 'link-join' && req.method === 'POST') {
        const { code } = await body(req);
        let j;
        try { j = await ctx.link.tryJoin(code); } catch (e) { return json(res, 400, { error: e.message }), true; }
        const u = readUserCfg();
        u.link = { hub: j.hub, campus: j.campus, key: j.key };
        backup();
        writeUserCfg(u);
        fs.writeFileSync(ctx.link.cachePath, JSON.stringify({ hub: j.hub, campus: j.campus, version: j.version, at: Date.now(), config: j.config }, null, 2));
        ctx.requestRestart(`joined ${j.hub} as ${j.name}`);
        return json(res, 200, { ok: true, name: j.name, hub: j.hub }), true;
      }
      if (route === 'link-delay' && req.method === 'POST') {   // the campus's Settings page (signed in, so no chat PIN)
        if (!ctx.link.agent()) return json(res, 400, { error: 'This computer isn\'t linked to a main campus' }), true;
        ctx.link.changeDelay(await body(req));
        return json(res, 200, { ok: true, agent: ctx.link.agent() }), true;
      }
      if (route === 'link-order' && req.method === 'POST') {
        // A campus's own choice for today: follow the main campus's order of service, run its own, or use the main campus's setting
        const { order } = await body(req);
        const o = ['own', 'main'].includes(order) ? order : '';
        const u = readUserCfg();
        if (!u.link || !ctx.link.agent()) return json(res, 400, { error: 'This computer isn\'t linked to a main campus' }), true;
        if (o) u.link.order = o; else delete u.link.order;
        writeUserCfg(u);
        ctx.link.setOrder(o);
        return json(res, 200, { ok: true, agent: ctx.link.agent() }), true;
      }
      if (route === 'link-leave' && req.method === 'POST') {
        const u = readUserCfg();
        delete u.link;
        backup();
        writeUserCfg(u);
        try { fs.unlinkSync(ctx.link.cachePath); } catch { /* already gone */ }
        ctx.requestRestart('left the campus link');
        return json(res, 200, { ok: true }), true;
      }
      if (route === 'backups') return json(res, 200, { backups: listBackups() }), true;
      if (route === 'chat-clear' && req.method === 'POST') { ctx.chatClear(); return json(res, 200, { ok: true }), true; }
      if (route === 'make-cert' && req.method === 'POST') {
        // A self-made certificate for the secure (https) address, for this computer's names and addresses
        const os = require('os'), { execFile } = require('child_process');
        const dir = path.join(root, 'certs'); fs.mkdirSync(dir, { recursive: true });
        const host = os.hostname().replace(/\.local$/, '');
        const dns = [...new Set(['localhost', host, host + '.local', ...String((await body(req)).names || '').split(/[\s,]+/).filter(Boolean)])];
        const ips = ['127.0.0.1', ...Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address)];
        const conf = path.join(dir, 'openssl.cnf');
        fs.writeFileSync(conf, `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${host} Worship Dashboard\n[v3]\nsubjectAltName=${[...dns.map(d => 'DNS:' + d), ...ips.map(i => 'IP:' + i)].join(',')}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
        const r = await new Promise(resolve => execFile('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825',
          '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', conf], { timeout: 30e3 }, (err, so, se) => resolve(err ? { ok: false, message: 'openssl failed: ' + String(se || err.message).trim().split('\n').pop() } : { ok: true })));
        if (!r.ok) return json(res, 200, r), true;
        try { fs.chmodSync(path.join(dir, 'key.pem'), 0o600); } catch { /* fine */ }
        return json(res, 200, { ok: true, message: `Created for ${[...dns, ...ips].join(', ')}. Save & apply to start the secure address.` }), true;
      }
      if (route === 'comms-clear' && req.method === 'POST') { ctx.comms.clear(); return json(res, 200, { ok: true }), true; }
      if (route === 'comms-export') {
        const d = new Date(), p2 = n => String(n).padStart(2, '0');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="comms-transcript-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}.txt"` });
        res.end(ctx.comms.exportText());
        return true;
      }
      if (route === 'restore' && req.method === 'POST') {
        const { name } = await body(req);
        if (!/^config-[\d_-]+\.json$/.test(String(name)) || !fs.existsSync(path.join(backupDir, name))) return json(res, 404, { error: 'Backup not found' }), true;
        const restored = readConfig(fs.readFileSync(path.join(backupDir, name), 'utf8'));
        const cur = readUserCfg();
        if (cur.admin) restored.admin = cur.admin;       // keep the current password
        backup();
        writeUserCfg(restored);
        ctx.requestRestart('backup restored');
        return json(res, 200, { ok: true }), true;
      }
      if (route === 'password' && req.method === 'POST') {
        const { current, next } = await body(req);
        if (!checkPassword(current)) return json(res, 401, { error: 'Current password is wrong' }), true;
        if (!next || String(next).length < 6) return json(res, 400, { error: 'Use at least 6 characters' }), true;
        setPassword(next);
        setCookie(res, makeToken(), SESSION_HOURS * 3600);
        return json(res, 200, { ok: true }), true;
      }
      return json(res, 404, { error: 'Not found' }), true;
    } catch (e) {
      return json(res, 500, { error: e.message }), true;
    }
  }

  // is this request signed in to Settings? (for parts with their own pages)
  const signedIn = req => validToken(cookieToken(req));
  return { handle, validate, test, signedIn };
};

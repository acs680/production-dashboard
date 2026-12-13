#!/usr/bin/env node
/*
 * Worship Dashboard relay server
 * - Polls ProPresenter's network API for timers (no NDI needed)
 * - Pulls the current plan from Planning Center Services (order of service,
 *   live item, scheduled team, mic assignments)
 * - Serves the dashboard page and pushes updates to every TV via Server-Sent Events
 *
 * No dependencies: requires Node.js 18 or newer.
 *   node server.js                      normal mode (uses config.json)
 *   node server.js --demo               fake data, to preview the layout
 *   node server.js --list-service-types print your PCO service type IDs
 */
'use strict';
const http = require('http');
const net = require('net');
const SPL = require('./spl');
const fs = require('fs');
const path = require('path');
const KW = require('./public/keyword-match');   // keyword matching: whole words, "word*" for partial

const ROOT = __dirname;
const ARGS = process.argv.slice(2);
const DEMO = ARGS.includes('--demo');
const BUILD = String(Date.now());

// ---------------------------------------------------------------- supervisor
// The dashboard runs in a child process. When the Settings page saves, the child exits with code 75
// and is started again with the new settings. If it ever crashes, it is restarted after 3 seconds.
const CLI_ONLY = ARGS.some(a => /^--(list|check|test-audio|test-transcriber|build)/.test(a));  // includes --list-note-categories
if (!process.env.DASHBOARD_WORKER && !CLI_ONLY) {
  const { fork } = require('child_process');
  let child = null, stopping = false;
  const start = () => {
    child = fork(__filename, ARGS, { env: { ...process.env, DASHBOARD_WORKER: '1' }, stdio: 'inherit' });
    child.on('exit', code => {
      if (stopping) return process.exit(0);
      if (code === 75) { console.log('Restarting with the new settings...'); start(); }
      else { console.log(`Dashboard stopped (exit code ${code}). Starting again in 3 seconds...`); setTimeout(start, 3000); }
    });
  };
  const stop = () => { stopping = true; if (child) child.kill('SIGTERM'); setTimeout(() => process.exit(0), 1500); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  start();
  return;   // the rest of this file runs in the child
}

// ---------------------------------------------------------------- config
const defaults = {
  port: 8080,
  title: 'Worship Dashboard',
  signageUrl: '',               // the signage tool's address (signage-tool/), e.g. http://192.168.1.10:8090; '' = no off-hours signage
  logo: { data: '', size: 'medium' },   // picture shown left of the title on every page (Settings → General)
  showServiceCountdown: true,
  serviceLength: 75,            // the service clock: a service without an end time in Planning Center counts as this many minutes
  serviceLead: 15,              // ...but its count-up stops at least this many minutes before the next service, for that countdown
  // Keyword alerts: flash a colored border when a keyword is in the NOW or NEXT item's notes.
  // Each: { name, keywords: [..], when: "now" | "next" | "both", color, categories: [] (= all item note categories) }
  keywordAlerts: [],
  keywordFlashSeconds: 0,
  keywordChatSeconds: 30,       // how long an alert set off by a chat message or ProdCom line stays up
  keywordItemSeconds: 60,
  keywordTimerSeconds: 0,       // a timer alert stays up this long (0 = until the timer is stopped or reset)
  cueGoSeconds: 10,             // a two-step cue's GO shows this long, then clears
  cueOnSeconds: 0,              // a one-step cue shows this long, then clears (0 = until it's tapped off)       // how long an alert set off by the NOW / NEXT item's notes stays up (0 = while the item is NOW / NEXT)
  // Crew chat: people post from /chat; pages choose which channels to show
  chat: {
    enabled: false,
    pin: '',                     // optional PIN people must enter on /chat before posting
    channels: [{ name: 'All Crew', color: 'blue' }],
    positions: [],               // positions people can pick (e.g. "Producer", "FOH")
    keepHours: 12,               // messages older than this are cleared
    alertSeconds: 15,            // an urgent message (or the Alert button) flashes the chat box this long
  },        // 0 = keep flashing the whole time; otherwise flash this long, then a steady border
  propresenter: {
    host: '127.0.0.1',
    port: 1025,
    pollMs: 500,
    timers: [],            // [] = all timers, or a list of names / {name,label}
    hideStopped: false,
    warnSeconds: 60,
    showVideoCountdown: true,
    showStageMessage: true,
  },
  pco: {
    appId: '',
    secret: '',
    serviceTypeId: '',
    planId: '',            // optional: pin a specific plan
    serviceTypeIds: [],    // optional: several service types; combined with planIds, the next scheduled plan is shown
    planIds: [],           // optional: several plans; the one with the next service time is shown
                           // each entry is a plan ID, or { "planId": "...", "serviceTypeId": "..." }
    planPollMinutes: 60,   // how often to re-check those plans' dates and times in Planning Center
    holdHours: 3,          // keep showing today's plan this long after the last service time
    manualPlanHours: 4,    // a plan picked by hand (click the plan name in a page's header) shows this long, then back to the schedule
    refreshSeconds: 60,
    liveRefreshSeconds: 5,
    teams: [],             // [] = all teams in the Scheduled panel
    hideDeclined: true,
    showItemNotes: true,
    itemNoteCategories: [], // [] = every item note category, or e.g. ["Audio", "Lighting"]
  },
  mics: {
    source: 'team',        // 'team' | 'positions' | 'note' | 'none'
    team: 'Mics',
    positionPattern: '(mic|handheld|lav|headset|hh)',
    noteCategory: 'Mic Assignments',
    hideMicTeamFromScheduled: true,
  },
  video: {                        // the /video page for the video team
    itemNoteCategories: ['Cameras'], // item notes shown in its Order of Service
    teams: ['Video'],                // teams shown in its team panel
    planNoteCategories: ['Cameras'], // plan notes shown in its Camera Notes panel
  },
  shure: {
    receivers: [],         // [{ "host": "192.168.1.50" }, ...]  QLXD4 / SLXD4 / SLXD4D receivers
    sennheiser: [],        // [{ "host": "192.168.1.60" }, ...]  Sennheiser EW-DX EM 2 / EM 2 Dante / EM 4 Dante receivers
    sennheiserPollSeconds: 2,
    port: 2202,            // Shure third-party control port
    pollSeconds: 3,
    map: {},               // optional: { "HH 1": "192.168.1.50:1" } when channel names don't match mic labels
    showUnassigned: true,  // also list receiver channels that aren't in this week's mic assignments
    lowBatteryBars: 1,
  },
  prodcom: {
    enabled: false,
    host: '127.0.0.1',     // the Mac / device running ProdCom
    port: 24480,           // ProdCom Settings -> Application API
    apiKey: '',            // only if "Require Authentication" is on in ProdCom
    channels: [],          // [] = every channel, or names/IDs e.g. ["Director", "Audio"]
    showOnDashboard: false,// also show a transcript strip on the worship dashboard
    dashboardLines: 4,     // how many lines the dashboard strip shows
    productionLines: 60,   // how many lines the production page keeps on screen
  },
  // ProPresenter controls on pages that turn them on (Pages → Controls). Every action needs this PIN.
  controls: { pin: '', stagePresets: [] },
  sennheiser: { password: '' },   // the EW-DX 3rd-party (SSCv2) password, for the user "api"; receivers are under shure.sennheiser   // stagePresets: one-tap stage messages in the Controls, e.g. "Wrap up"
  // Built-in intercom (talk / listen in the browser, /comms on phones). Stations say who may talk where.
  intercom: {
    enabled: false,
    pin: '',               // asked once on each device before it can join
    channels: [],          // { name, color, shared (also at the other campuses) }
    groups: [],            // { name, channels: [names] }: talk to several channels at once
    stations: [],          // { name, channels: [{ channel, mode: "talk" | "listen" }], groups: [names] }
  },
  // A secure (https) address as well, so phones can use their microphone for the intercom
  https: { enabled: false, port: 8443, cert: '', key: '' },
  // Built-in comms transcription (instead of ProdCom): Apple's on-device speech engine on this Mac.
  // The transcript display settings above (channels sent to the TVs, lines) apply to it too.
  comms: {
    enabled: false,
    language: 'en-US',
    channels: [],          // { name, color, device, channel }: one audio input per comms channel
    keywords: [],          // { text, mode: "highlight" | "hide", color, channel ("" = every channel) }
    replacements: [],      // { from, to, channel }: whenever "from" is heard, show "to"
    vocabulary: [],        // extra names the engine should expect (keywords and replacements are added)
  },
  // Audio between campuses (needs campuses linked to the main campus). Sends: audio this campus shares,
  // { name, device, channel }. Outputs: play a campus's send here, { source: "<campus>.<send>", device, channel, volume }.
  audio: { sends: [], outputs: [] },
  spl: {
    enabled: false,
    ffmpegPath: 'ffmpeg',  // full path if ffmpeg isn't found, e.g. /opt/homebrew/bin/ffmpeg
    device: '',            // audio device from --list-audio-devices (index or name); '' = system default
    channel: 1,            // which input channel of that device carries the measurement mic
    calibration: 0,        // dB added to every reading so it matches a reference meter
    warnMargin: 3,         // boxes turn amber this many dB below their limit
    showOnDashboard: false,// also show the SPL boxes on the worship dashboard
    boxes: [               // up to 6
      { type: 'fast', weighting: 'A', limit: 100 },
      { type: 'slow', weighting: 'C', limit: 105 },
      { type: 'leq', weighting: 'A', minutes: 15, limit: 96 },
    ],
  },
  // Band director page (/band): Yamaha TF input faders for the band director mics and the RESI feed (band.js)
  bandDirector: {
    enabled: false,
    tf: { host: '', port: 49280 },
    sources: [],           // { id, name, channel (TF input 1-40), trim (± dB), home (dB), role: "local" | "resi" }
    presets: [],           // { id, name, serviceTypes: [], levels: { <source id>: { level (dB, null = off), on } } }
  },
};

function merge(a, b) {
  const o = { ...a };
  for (const k of Object.keys(b || {})) {
    const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
    o[k] = isObj(a[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
  }
  return o;
}

// Reads config.json, forgiving the usual hand-editing slips: a comma before ] or }, // comments,
// "smart" quotes from word processors, and a byte-order mark. Real mistakes get a line number.
function readConfig(text) {
  text = text.replace(/^﻿/, '').replace(/[“”]/g, '"');
  let out = '', inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === '\\') { out += text[++i] || ''; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (ch === ',') {                                   // drop a comma that only has ] or } after it
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === ']' || text[j] === '}') continue;
    }
    out += ch;
  }
  try { return JSON.parse(out); }
  catch (e) {
    // Point at the line: Node reports "position N" (or "line L column C" in newer versions)
    let line = null;
    const pos = e.message.match(/position (\d+)/), lc = e.message.match(/line (\d+)/);
    if (lc) line = Number(lc[1]);
    else if (pos) line = out.slice(0, Number(pos[1])).split('\n').length;
    if (!line) throw e;
    const lines = out.split('\n');
    const show = [line - 1, line, line + 1].filter(n => n >= 1 && n <= lines.length)
      .map(n => `${n === line ? '>>' : '  '} ${String(n).padStart(3)} | ${lines[n - 1]}`).join('\n');
    throw new Error(`There is a mistake on or just before line ${line}:\n\n${show}\n\n` +
      'Usual causes: a missing comma between two settings or sections, a missing quote, or a } or ] that is\n' +
      'missing or extra. Tip: paste the file into https://jsonlint.com (remove your secrets first).');
  }
}

let userCfg = {};
const cfgPath = path.join(ROOT, 'config.json');
if (fs.existsSync(cfgPath)) {
  try { userCfg = readConfig(fs.readFileSync(cfgPath, 'utf8')); }
  catch (e) { console.error('\nconfig.json could not be read.\n' + e.message + '\n'); process.exit(1); }
} else if (!DEMO) {
  console.warn('No config.json found. Copy config.example.json to config.json and fill it in.');
}
// Campus link: a campus Mac that joined a hub (Settings → Campuses → Join) gets its settings from the hub.
// Its own config.json then only holds the link, the settings password and (optionally) the port.
const localCfg = userCfg;
const LINK = localCfg.link && localCfg.link.hub && localCfg.link.campus && localCfg.link.key ? localCfg.link : null;
const linkCachePath = path.join(ROOT, 'hub-config.json');
let linkCache = null;
if (LINK) {
  try {
    const c = JSON.parse(fs.readFileSync(linkCachePath, 'utf8'));
    if (c && c.config && c.hub === LINK.hub && c.campus === LINK.campus) linkCache = c;
  } catch { /* no settings from the hub yet */ }
  userCfg = { ...(linkCache ? linkCache.config : { title: localCfg.title }),
              port: localCfg.port || defaults.port, admin: localCfg.admin, link: LINK, thisCampus: LINK.campus };
}
const cfg = merge(defaults, userCfg);

// ---------------------------------------------------------------- campuses
// Optional. Without "campuses" the dashboard is a single campus, exactly as before.
// With them, each campus has its own equipment settings and this computer uses the campus named in
// "thisCampus" (or --campus=<id> / DASHBOARD_CAMPUS for testing). Everything else (chat, alerts,
// pages, title, Planning Center sign-in) is shared.
const CAMPUS_SECTIONS = ['propresenter', 'mics', 'shure', 'prodcom', 'comms', 'audio', 'spl', 'bandDirector'];
const CAMPUS_PCO_KEYS = ['serviceTypeId', 'serviceTypeIds', 'planId', 'planIds'];
const campusList = (Array.isArray(cfg.campuses) ? cfg.campuses : [])
  .filter(c => c && c.id && /^[a-z0-9-]+$/.test(String(c.id)))
  .map(c => ({ ...c, id: String(c.id), name: String(c.name || c.id) }));
const campusArg = LINK ? '' : (ARGS.find(a => a.startsWith('--campus=')) || '').slice('--campus='.length) || process.env.DASHBOARD_CAMPUS || '';
const thisCampus = !campusList.length ? null : LINK ? campusList.find(c => c.id === LINK.campus) || null
  : (campusList.find(c => c.id === (campusArg || cfg.thisCampus)) || campusList[0]);
if (LINK && !thisCampus) console.warn(linkCache ? `The hub's settings have no campus "${LINK.campus}". Make a new join code at the hub.` : 'Campus link: waiting for the first settings from the hub...');
if (thisCampus) {
  // This campus's settings on top of the defaults (shared settings are left alone)
  for (const sec of CAMPUS_SECTIONS) cfg[sec] = merge(defaults[sec], thisCampus[sec] || {});
  const campusPco = thisCampus.pco || {};
  for (const k of CAMPUS_PCO_KEYS) cfg.pco[k] = campusPco[k] !== undefined ? campusPco[k] : defaults.pco[k];
  if (campusArg && campusArg !== thisCampus.id) console.warn(`No campus "${campusArg}"; using ${thisCampus.name}.`);
}

// ---------------------------------------------------------------- helpers
function parseTime(v) {
  if (typeof v === 'number') return Math.floor(v);
  if (typeof v !== 'string') return null;
  let s = v.trim(), neg = false;
  if (s.startsWith('-')) { neg = true; s = s.slice(1); }
  const parts = s.split(':').map(Number);
  if (!parts.length || parts.some(n => Number.isNaN(n))) return null;
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  sec = Math.floor(sec);
  return neg ? -sec : sec;
}

async function fetchWithTimeout(url, opts = {}, ms = 2000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- SSE hub
const clients = new Set();
const latest = {};       // last payload per event, sent to new clients on connect
const lastKey = {};      // dedupe key per event

// Campus link: the main campus also sends some events to the other campuses (feedSink). A campus that
// follows the main campus's order of service keeps its own "pco"/"live" aside (ownLatest) and shows the main one.
let feedSink = null, followOn = false;
const ownLatest = {};
const FEED_EVENTS = new Set(['pp', 'live', 'pco', 'prodcom']);
function publish(event, data, key = JSON.stringify(data), fromMain = false) {
  if ((event === 'pco' || event === 'live') && !fromMain) {
    ownLatest[event] = data;
    if (followOn) { if (event === 'pco') publish('pco', followedPco(), undefined, true); return; }   // keep this campus's team, mics, times
  }
  if (lastKey[event] === key) return;
  lastKey[event] = key;
  latest[event] = data;
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) if (!res.only || res.only.has(event)) res.write(msg);
  if (feedSink && !fromMain && FEED_EVENTS.has(event)) {
    try { feedSink(event, event === 'prodcom' ? { ...data, entries: (data.entries || []).slice(-30) } : data); } catch { /* never break the TVs */ }
  }
}

setInterval(() => {
  const msg = `event: tick\ndata: ${JSON.stringify({ now: Date.now(), build: BUILD })}\n\n`;
  for (const res of clients) res.write(msg);
}, 5000);

// ---------------------------------------------------------------- ProPresenter
const pp = cfg.propresenter;
const ppBase = `http://${pp.host}:${pp.port}`;
let ppDefs = {}, ppDefsAt = 0, ppWasUp = null, ppAllTimerNames = [], ppTimersAll = [];   // ppTimersAll: every timer, for timer alerts

async function ppGet(p) {
  const r = await fetchWithTimeout(ppBase + p, {}, 1500);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${p}`);
  const txt = await r.text();
  try { return JSON.parse(txt); } catch { return txt; }
}

function wantedTimers(list) {
  if (pp.hideStopped) list = list.filter(t => t.state !== 'stopped');
  if (!pp.timers || !pp.timers.length) return list;
  const out = [];
  for (const want of pp.timers) {
    const name = typeof want === 'string' ? want : want.name;
    const t = list.find(x => (x.name || '').toLowerCase() === String(name).toLowerCase());
    if (t) out.push(typeof want === 'object' && want.label ? { ...t, name: want.label } : t);
  }
  return out;
}

async function pollPP(once) {
  try {
    const needDefs = Date.now() - ppDefsAt > 10000;
    const [cur, defs, msg, vid] = await Promise.allSettled([
      ppGet('/v1/timers/current'),
      needDefs ? ppGet('/v1/timers') : Promise.resolve(null),
      pp.showStageMessage ? ppGet('/v1/stage/message') : Promise.resolve(''),
      pp.showVideoCountdown ? ppGet('/v1/timer/video_countdown') : Promise.resolve(null),
    ]);
    if (cur.status !== 'fulfilled') throw cur.reason;

    if (defs.status === 'fulfilled' && Array.isArray(defs.value)) {
      ppDefs = {};
      for (const d of defs.value) {
        const id = (d.id && d.id.uuid) || '';
        ppDefs[id] = {
          type: d.elapsed ? 'elapsed' : d.count_down_to_time ? 'countdown_to_time' : 'countdown',
          allowsOverrun: d.allows_overrun !== false,
        };
      }
      ppDefsAt = Date.now();
    }

    const timers = (Array.isArray(cur.value) ? cur.value : []).map(t => {
      const id = t.id || {};
      const def = ppDefs[id.uuid] || {};
      const type = def.type || 'countdown';
      let seconds = parseTime(t.time);
      // An overrunning countdown is past zero: always represent it as negative
      if (type !== 'elapsed' && t.state === 'overrunning' && seconds > 0) seconds = -seconds;
      return { id: id.uuid, name: id.name || 'Timer', seconds, state: t.state, type,
               allowsOverrun: def.allowsOverrun !== false };
    });

    let stageMessage = msg.status === 'fulfilled' ? msg.value : '';
    if (stageMessage && typeof stageMessage === 'object') stageMessage = stageMessage.message || '';
    const videoCountdown = vid.status === 'fulfilled' ? parseTime(vid.value) : null;

    if (ppWasUp !== true) console.log(`ProPresenter connected at ${ppBase}`);
    ppWasUp = true;
    ppAllTimerNames = timers.map(t => t.name);
    ppTimersAll = timers;
    publish('pp', { connected: true, timers: wantedTimers(timers),
                    stageMessage: String(stageMessage || '').trim(), videoCountdown,
                    ...(controlsOn() ? { allTimers: timers } : {}) });   // pages with controls list every timer
  } catch (e) {
    if (ppWasUp !== false) console.warn(`ProPresenter not reachable at ${ppBase} (${e.message})`);
    ppWasUp = false;
    publish('pp', { connected: false, error: e.message, timers: [] });
  } finally {
    if (once !== true) setTimeout(pollPP, pp.pollMs);
  }
}

// ---------------------------------------------------------------- Planning Center
const pco = cfg.pco;
const PCO_API = process.env.PCO_API_BASE || 'https://api.planningcenteronline.com/services/v2';
const pcoAuth = 'Basic ' + Buffer.from(`${pco.appId}:${pco.secret}`).toString('base64');
let plan = null, items = [];

async function pcoGet(p) {
  const url = p.startsWith('http') ? p : PCO_API + p;
  const r = await fetchWithTimeout(url, { headers: { Authorization: pcoAuth } }, 10000);
  if (r.status === 429) throw new Error('Planning Center rate limit hit, will retry');
  if (!r.ok) throw new Error(`Planning Center HTTP ${r.status} on ${p.replace(PCO_API, '')}`);
  return r.json();
}

async function pcoAll(p) {
  let url = PCO_API + p;
  const data = [], included = [];
  while (url) {
    const j = await pcoGet(url);
    data.push(...(j.data || []));
    included.push(...(j.included || []));
    url = j.links && j.links.next;
  }
  return { data, included };
}

// ---- Choosing between several service types and plan IDs
// Every planPollMinutes the dashboard gathers candidates: the next upcoming plans (and the latest past
// plan, for the hold period) in each listed service type, plus every listed plan ID. It fetches their
// service times once per poll. The choice itself is re-made every refresh (each minute) from those
// cached times, so it switches on time without asking Planning Center more often.
function idList(x) {
  if (x == null || x === '') return [];
  if (Array.isArray(x)) return x.flatMap(idList);
  if (typeof x === 'object') return [x];
  return String(x).split(/[\s,]+/).filter(Boolean);
}
// Lists of names (teams, categories, channels, keywords...): names can contain spaces ("All Crew",
// "Worship Team", "dim house"), so each list entry stays whole; a single string splits only at commas.
function nameList(x) {
  if (x == null || x === '') return [];
  if (Array.isArray(x)) return x.flatMap(v => (v && typeof v === 'object') ? [v] : [String(v).trim()]).filter(v => v !== '');
  if (typeof x === 'object') return [x];
  return String(x).split(',').map(s => s.trim()).filter(Boolean);
}

function planEntries() {
  const out = [], seen = new Set();
  for (const x of [...idList(pco.planIds), ...idList(pco.planId)]) {
    const id = String(typeof x === 'object' ? x.planId || x.id || '' : x).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ planId: id, stId: typeof x === 'object' && x.serviceTypeId ? String(x.serviceTypeId) : '' });
  }
  return out;
}

function serviceTypeList() {
  const out = [];
  for (const x of [...idList(pco.serviceTypeIds), ...idList(pco.serviceTypeId)]) {
    const id = String(typeof x === 'object' ? x.id || x.serviceTypeId || '' : x).trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// Use the pooled, hourly mode when more than one service type is listed, or any plan IDs are listed
function multiPlanMode() {
  return planEntries().length > 0 || serviceTypeList().length > 1;
}

const planCache = new Map();   // planId -> { planId, stId, data, times: [ms], fetchedAt, error, source }
const autoByType = new Map();  // serviceTypeId -> last good list of candidate plans from that type
let allServiceTypeIds = null;
let planPollAt = 0, lastChoice = null;
const warned = new Set();
function warnOnce(msg) { if (!warned.has(msg)) { warned.add(msg); console.warn('Planning Center: ' + msg); } }

async function locatePlan(entry) {
  const tryTypes = [...new Set([entry.stId, (planCache.get(entry.planId) || {}).stId, ...serviceTypeList()].filter(Boolean))];
  for (const st of tryTypes) {
    try { return { stId: st, data: (await pcoGet(`/service_types/${st}/plans/${entry.planId}`)).data }; }
    catch (e) { if (!/HTTP 404/.test(e.message)) throw e; }
  }
  // Not in the expected service types: look through every service type once
  if (!allServiceTypeIds) allServiceTypeIds = (await pcoAll('/service_types?per_page=100')).data.map(s => s.id);
  for (const st of allServiceTypeIds) {
    if (tryTypes.includes(st)) continue;
    try { return { stId: st, data: (await pcoGet(`/service_types/${st}/plans/${entry.planId}`)).data }; }
    catch (e) { if (!/HTTP 404/.test(e.message)) throw e; }
  }
  throw new Error(`plan ${entry.planId} was not found in any service type`);
}

async function planTimes(stId, planId, data) {
  const times = (await pcoAll(`/service_types/${stId}/plans/${planId}/plan_times?per_page=50`)).data
    .filter(t => t.attributes.time_type === 'service')
    .map(t => Date.parse(t.attributes.starts_at)).filter(n => !Number.isNaN(n)).sort((a, b) => a - b);
  if (!times.length) {                   // no service times entered: fall back to the plan's date
    const d = Date.parse(data.attributes.sort_date);
    if (!Number.isNaN(d)) times.push(d);
  }
  return times;
}

async function refreshPlanCache(force) {
  const pollMs = Math.max(1, Number(pco.planPollMinutes) || 60) * 60e3;
  if (!force && planCache.size && Date.now() - planPollAt < pollMs) return;
  planPollAt = Date.now();
  let hadError = false;

  // 1. Candidates from each service type: next 2 upcoming plans + the latest past one (for the hold period)
  const candidates = new Map();
  for (const st of serviceTypeList()) {
    try {
      const [fut, past] = await Promise.all([
        pcoGet(`/service_types/${st}/plans?filter=future&order=sort_date&per_page=2`),
        pcoGet(`/service_types/${st}/plans?filter=past&order=-sort_date&per_page=1`),
      ]);
      autoByType.set(st, [...(fut.data || []), ...(past.data || [])]);
    } catch (e) {
      hadError = true;
      warnOnce(`service type ${st}: ${e.message}`);       // keep that type's previous candidates
    }
    for (const p of autoByType.get(st) || []) candidates.set(p.id, { planId: p.id, stId: st, data: p, source: `service type ${st}` });
  }
  // 2. Listed plan IDs (a plan already found through its service type isn't fetched twice)
  for (const e of planEntries()) {
    if (candidates.has(e.planId)) continue;
    try {
      const old = planCache.get(e.planId);
      const loc = await locatePlan({ ...e, stId: e.stId || (old && old.stId) });
      candidates.set(e.planId, { planId: e.planId, stId: loc.stId, data: loc.data, source: 'plan ID' });
    } catch (err) {
      hadError = true;
      warnOnce(err.message);
      const old = planCache.get(e.planId);
      if (old && old.data) candidates.set(e.planId, old);  // keep last good data
    }
  }
  // 3. Service times for every candidate
  for (const c of candidates.values()) {
    try { planCache.set(c.planId, { ...c, times: await planTimes(c.stId, c.planId, c.data), fetchedAt: Date.now(), error: '' }); }
    catch (err) {
      hadError = true;
      warnOnce(`plan ${c.planId}: ${err.message}`);
      const old = planCache.get(c.planId);
      planCache.set(c.planId, { ...c, times: (old && old.times) || [], fetchedAt: Date.now(), error: err.message });
    }
  }
  for (const id of [...planCache.keys()]) if (!candidates.has(id)) planCache.delete(id);
  // If something failed, try again in 5 minutes rather than waiting the full poll interval
  if (hadError) planPollAt = Date.now() - pollMs + 5 * 60e3;
}

// Pure choice so it can be tested: current service first, then the next upcoming one, then the latest past one
function choosePlan(cands, now, holdMs) {
  let current = null, next = null, recent = null;
  for (const c of cands) {
    if (!c.data || !c.times.length) continue;
    const first = c.times[0], last = c.times[c.times.length - 1];
    const started = c.times.filter(t => t <= now);
    if (first <= now && now <= last + holdMs) {
      const latestStart = started[started.length - 1];
      if (!current || latestStart > current.at) current = { c, at: latestStart };
    }
    const upcoming = c.times.find(t => t > now);
    if (upcoming != null && (!next || upcoming < next.at)) next = { c, at: upcoming };
    if (!recent || last > recent.at) recent = { c, at: last };
  }
  return (current || next || recent || { c: null }).c;
}

// ---- A plan picked by hand (click the plan name in a page's header) is for that screen and page only: the
// page asks for that plan's details (/api/plans/view) and keeps its choice in the browser. The plan the
// dashboard runs on (Live, alerts, analytics, the Controls) is always the scheduled one.
// (Older versions switched every screen and kept that in plan-override.json; it's no longer used.)
try { fs.unlinkSync(path.join(ROOT, 'plan-override.json')); console.log('Planning Center: removed the old all-screens plan override; picked plans are per screen now'); } catch { /* none */ }
async function findPlan() { return findScheduledPlan(); }
// Every screen: a page with planPickAll (the Producer's, by default) can show a picked plan on every screen
// that hasn't picked its own. Still only what the screens show: Live, alerts, the Controls and analytics
// stay on the scheduled plan. Kept in plan-override-all.json so it survives a restart.
const allPickFile = path.join(ROOT, 'plan-override-all.json');
let allPick = null, allPickTimer = null;   // { planId, stId, until, title, by }
try { const o = JSON.parse(fs.readFileSync(allPickFile, 'utf8')); if (o && o.until > Date.now()) allPick = o; } catch { /* none */ }
function setAllPick(o) {
  allPick = o && o.until > Date.now() ? o : null;
  try { if (allPick) fs.writeFileSync(allPickFile, JSON.stringify(allPick)); else fs.unlinkSync(allPickFile); } catch { /* fine */ }
  clearTimeout(allPickTimer);
  if (allPick) allPickTimer = setTimeout(() => { console.log('Planning Center: the every-screen plan override ended; back to the schedule'); setAllPick(null); },
    Math.min(allPick.until - Date.now() + 200, 2 ** 31 - 1));
  publish('planOverride', allPick || { none: true });
}
setTimeout(() => setAllPick(allPick), 0);
const viewCache = new Map();   // "stId/planId" -> { at, data }: a picked plan's details, shared by the screens showing it
async function planView(stId, planId) {
  const k = stId + '/' + planId, c = viewCache.get(k);
  if (c && Date.now() - c.at < 60e3) return c.data;
  const j = await pcoGet(`/service_types/${stId}/plans/${planId}`);
  if (!(stId in serviceTypeNames)) { try { serviceTypeNames[stId] = (await pcoGet(`/service_types/${stId}`)).data.attributes.name || ''; } catch { serviceTypeNames[stId] = ''; } }
  const data = await loadPlanData({ ...j.data, stId });
  viewCache.set(k, { at: Date.now(), data });
  for (const [key, v] of viewCache) if (Date.now() - v.at > 10 * 60e3) viewCache.delete(key);
  return data;
}
// Plans someone can pick: recent and upcoming plans of every watched service type
let pickCache = null, pickAt = 0;
async function pickablePlans() {
  if (pickCache && Date.now() - pickAt < 60e3) return pickCache;
  const types = [...new Set([...serviceTypeList(), ...planEntries().map(e => e.stId).filter(Boolean)].map(String))];
  const out = [];
  for (const st of types.slice(0, 8)) {
    if (!(st in serviceTypeNames)) { try { serviceTypeNames[st] = (await pcoGet(`/service_types/${st}`)).data.attributes.name || ''; } catch { serviceTypeNames[st] = ''; } }
    const [fut, past] = await Promise.all([
      pcoGet(`/service_types/${st}/plans?filter=future&order=sort_date&per_page=8`).catch(() => ({ data: [] })),
      pcoGet(`/service_types/${st}/plans?filter=past&order=-sort_date&per_page=4`).catch(() => ({ data: [] })),
    ]);
    for (const p of [...(past.data || []).reverse(), ...(fut.data || [])])
      out.push({ planId: p.id, stId: st, serviceType: serviceTypeNames[st] || '', title: p.attributes.title || '', series: p.attributes.series_title || '',
                 dates: p.attributes.dates || '', sortDate: p.attributes.sort_date || null, past: Date.parse(p.attributes.sort_date) < Date.now() - 12 * 3600e3 });
  }
  pickCache = out; pickAt = Date.now();
  return out;
}
async function handlePlanPick(req, res, url) {
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/api/plans' && req.method === 'GET') {
    const pg = String(url.searchParams.get('page') || '').toLowerCase(), pv = VIEWS[VIEW_ALIASES[pg] || pg];
    try { json(200, { plans: await pickablePlans(), current: plan ? String(plan.id) : null, all: allPick, canAll: !!(pv && pv.planPickAll),
                      needPin: !!(cfg.controls && cfg.controls.pin), defaultHours: Number(pco.manualPlanHours) || 4 }); }
    catch (e) { json(502, { error: e.message }); }
    return true;
  }
  // A picked plan's details, for the screen showing it (read-only, like the list above)
  if (url.pathname === '/api/plans/view' && req.method === 'GET') {
    const stId = String(url.searchParams.get('st') || ''), planId = String(url.searchParams.get('plan') || '');
    const ok = (await pickablePlans().catch(() => [])).some(x => String(x.planId) === planId && String(x.stId) === stId);
    if (!ok) { json(404, { error: 'That plan isn’t in the watched service types' }); return true; }
    try { json(200, await planView(stId, planId)); } catch (e) { json(502, { error: e.message }); }
    return true;
  }
  // Picking a plan on a screen checks the Controls PIN (if one is set); the choice itself stays on that screen
  if (url.pathname !== '/api/plans/pick') return false;
  if (req.method !== 'POST' || req.headers['x-dashboard-control'] !== '1') { json(400, { error: 'Bad request' }); return true; }
  let b = ''; for await (const d of req) { b += d; if (b.length > 2000) break; }
  let a = {}; try { a = JSON.parse(b || '{}'); } catch { /* ignore */ }
  const want = String((cfg.controls && cfg.controls.pin) || '');
  if (want) {
    const crypto = require('crypto');
    const ok = crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a.pin || '')).digest(), crypto.createHash('sha256').update(want).digest());
    if (!ok) { await new Promise(r => setTimeout(r, 800)); json(401, { error: a.pin ? 'Wrong PIN' : 'Enter the Controls PIN', needPin: true }); return true; }
  }
  // Every screen: only from a page allowed to (Settings → Pages → "Plan override on every screen")
  const pg = String(a.page || '').toLowerCase(), pageName = VIEW_ALIASES[pg] || pg, pv = VIEWS[pageName];
  const everyScreen = a.scope === 'all';
  if (everyScreen && !(pv && pv.planPickAll)) { json(403, { error: 'This page can’t change the plan on every screen' }); return true; }
  if (a.clear) {
    if (everyScreen) { setAllPick(null); console.log(`Planning Center: every screen back to the scheduled plan (from the ${(pv && pv.title) || pageName} page)`); }
    json(200, { ok: true }); return true;
  }
  const p = (await pickablePlans().catch(() => [])).find(x => String(x.planId) === String(a.planId) && String(x.stId) === String(a.stId));
  if (!p) { json(400, { error: 'That plan isn’t in the watched service types' }); return true; }
  let until;
  if (a.until === 'midnight') { const d = new Date(); d.setHours(24, 0, 0, 0); until = d.getTime(); }
  else until = Date.now() + Math.max(0.25, Math.min(48, Number(a.hours) || Number(pco.manualPlanHours) || 4)) * 3600e3;
  const pick = { planId: String(p.planId), stId: String(p.stId), until, title: [p.serviceType, p.dates, p.title].filter(Boolean).join(' · ') };
  if (everyScreen) {
    setAllPick({ ...pick, by: (pv && pv.title) || pageName });
    console.log(`Planning Center: every screen shows "${pick.title}" until ${new Date(until).toLocaleString()} (from the ${(pv && pv.title) || pageName} page; Live and analytics stay on the scheduled plan)`);
  }
  json(200, { ok: true, scope: everyScreen ? 'all' : 'screen', pick });
  return true;
}

async function findScheduledPlan() {
  if (multiPlanMode()) {
    await refreshPlanCache(false);
    const pick = choosePlan([...planCache.values()], Date.now(), pco.holdHours * 3600e3);
    if (!pick) throw new Error('No upcoming plans found in the listed service types or plan IDs');
    if (lastChoice !== pick.planId) {
      console.log(`Planning Center: showing plan ${pick.planId} "${pick.data.attributes.title || pick.data.attributes.dates || ''}"` +
                  ` from ${pick.source} (chosen from ${planCache.size} candidate plans)`);
      lastChoice = pick.planId;
    }
    return { ...pick.data, stId: pick.stId };
  }
  // Single service type, no plan IDs: pick its next plan (checked every refresh, as before)
  const st = serviceTypeList()[0];
  const [fut, past] = await Promise.all([
    pcoGet(`/service_types/${st}/plans?filter=future&order=sort_date&per_page=1`),
    pcoGet(`/service_types/${st}/plans?filter=past&order=-sort_date&per_page=1`),
  ]);
  const p = past.data && past.data[0];
  if (p) {
    const last = Date.parse(p.attributes.last_time_at || p.attributes.sort_date);
    if (last + pco.holdHours * 3600e3 > Date.now()) return { ...p, stId: st };
  }
  const f = (fut.data && fut.data[0]) || p || null;
  return f ? { ...f, stId: st } : null;
}

function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

const serviceTypeNames = {};

// ---- Order people within a team by position, the way the positions are listed in Planning Center
const positionOrder = {};   // teamId -> { at, order: { "worship leader": 0, ... } }
async function loadPositionOrder(teamIds) {
  for (const id of teamIds) {
    const c = positionOrder[id];
    if (c && Date.now() - c.at < 3600e3) continue;        // re-read each team's positions once an hour
    try {
      const list = (await pcoAll(`/teams/${id}/team_positions?per_page=100`)).data;
      const order = {};
      list.map((p, i) => ({ name: String(p.attributes.name || '').trim().toLowerCase(),
                            seq: p.attributes.sequence != null ? Number(p.attributes.sequence) : i }))
          .sort((a, b) => a.seq - b.seq).forEach((p, i) => { if (!(p.name in order)) order[p.name] = i; });
      positionOrder[id] = { at: Date.now(), order };
    } catch (e) {
      positionOrder[id] = { at: Date.now(), order: (c && c.order) || null };  // fall back to A-Z; retry in an hour
    }
  }
}
function sortMembers(list) {
  const rank = m => {
    const o = positionOrder[m.teamId] && positionOrder[m.teamId].order;
    const k = String(m.position || '').trim().toLowerCase();
    return o && k in o ? o[k] : 9999;                      // positions not in the list go last
  };
  return [...list].sort((a, b) => rank(a) - rank(b)
    || String(a.position).localeCompare(String(b.position), undefined, { numeric: true })
    || String(a.name).localeCompare(String(b.name)));
}

// Everything a page shows about one plan: items, teams, mics, notes and times (the scheduled plan, or one a
// screen picked to look at)
async function loadPlanData(plan) {
    const base = `/service_types/${plan.stId}/plans/${plan.id}`;
    // Service type name for the header (looked up once per service type)
    if (!(plan.stId in serviceTypeNames)) {
      try { serviceTypeNames[plan.stId] = (await pcoGet(`/service_types/${plan.stId}`)).data.attributes.name || ''; }
      catch { serviceTypeNames[plan.stId] = ''; }
    }
    const [it, tm, times, notes] = await Promise.all([
      pcoAll(`${base}/items?per_page=100&include=item_notes,song,arrangement`),
      pcoAll(`${base}/team_members?per_page=100&include=team`),
      pcoAll(`${base}/plan_times?per_page=50`),
      pcoAll(`${base}/notes?per_page=100`).catch(() => ({ data: [] })),
    ]);

    // Item notes, teams and plan notes are sent in full; each page applies its own filters
    const itemNotes = {};
    for (const inc of it.included) {
      if (inc.type !== 'ItemNote') continue;
      const category = inc.attributes.category_name || '';
      const content = stripHtml(inc.attributes.content).split('\n').map(l => l.trim()).filter(Boolean).join('\n');
      if (content) itemNotes[inc.id] = { category, content };
    }
    // Songs and arrangements (BPM, meter, sequence, author, CCLI), when the item is a song
    const incOf = (type, rel, i) => {
      const r = i.relationships && i.relationships[rel] && i.relationships[rel].data;
      return r ? it.included.find(x => x.type === type && x.id === r.id) : null;
    };
    const seqText = s => (Array.isArray(s) ? s : []).map(x => typeof x === 'string' ? x : (x && (x.label || x.name || x.short)) || '').filter(Boolean).join(' ');
    const songInfo = i => {
      const a = (incOf('Arrangement', 'arrangement', i) || {}).attributes || {}, s = (incOf('Song', 'song', i) || {}).attributes || {};
      const ia = i.attributes || {};
      return {
        bpm: a.bpm ? Math.round(Number(a.bpm) * 10) / 10 : null,
        meter: a.meter || '',
        arrangement: a.name || '',
        // the item's own sequence if it was changed for this service, else the arrangement's
        sequence: seqText(ia.custom_arrangement_sequence_short) || seqText(ia.custom_arrangement_sequence) || seqText(a.sequence_short) || seqText(a.sequence),
        author: s.author || '',
        ccli: s.ccli_number ? String(s.ccli_number) : '',
      };
    };
    const notesFor = i => {
      const refs = (i.relationships && i.relationships.item_notes && i.relationships.item_notes.data) || [];
      return refs.map(r => itemNotes[r.id]).filter(Boolean);
    };

    const items = it.data
      .sort((a, b) => a.attributes.sequence - b.attributes.sequence)
      .map(i => ({
        id: i.id,
        title: i.attributes.title,
        type: i.attributes.item_type,           // song | header | media | item
        length: i.attributes.length || 0,
        key: i.attributes.key_name || '',
        position: i.attributes.service_position, // pre | during | post
        description: stripHtml(i.attributes.description).split('\n')[0].trim(),
        details: stripHtml(i.attributes.description).replace(/\s+/g, ' ').trim(),   // full description, for keyword alerts
        notes: notesFor(i),
        ...songInfo(i),
      }));

    const teamInfo = {};
    for (const inc of tm.included) if (inc.type === 'Team')
      teamInfo[inc.id] = { name: inc.attributes.name, seq: inc.attributes.sequence ?? 999 };

    const members = tm.data
      .filter(m => !(pco.hideDeclined && m.attributes.status === 'D'))
      .map(m => {
        const tid = m.relationships && m.relationships.team && m.relationships.team.data && m.relationships.team.data.id;
        const t = teamInfo[tid] || { name: 'Other', seq: 9999 };
        return { name: m.attributes.name, position: m.attributes.team_position_name || '',
                 status: m.attributes.status, team: t.name, teamSeq: t.seq, teamId: tid };
      });
    await loadPositionOrder([...new Set(members.map(m => m.teamId).filter(Boolean))]);

    // Mic assignments
    const mc = cfg.mics;
    let mics = [], micTeam = null;
    if (mc.source === 'team') {
      micTeam = String(mc.team).toLowerCase();
      mics = members.filter(m => m.team.toLowerCase() === micTeam)
        .map(m => ({ label: m.position || 'Mic', name: m.name, status: m.status }));
    } else if (mc.source === 'positions') {
      const re = new RegExp(mc.positionPattern, 'i');
      mics = members.filter(m => re.test(m.position))
        .map(m => ({ label: m.position, name: m.name, status: m.status }));
    } else if (mc.source === 'note') {
      const want = String(mc.noteCategory).toLowerCase();
      for (const n of notes.data) {
        if ((n.attributes.category_name || '').toLowerCase() !== want) continue;
        for (const line of stripHtml(n.attributes.content).split('\n')) {
          // Split at the first ":" or "=", else a spaced dash (" - "), else any dash,
          // so names like "HH-1 - Hannah" still split in the right place
          const m = line.match(/^\s*(.+?)\s*[:=]\s*(.+?)\s*$/) ||
                    line.match(/^\s*(.+?)\s+[-–—]\s+(.+?)\s*$/) ||
                    line.match(/^\s*(.+?)\s*[-–—]\s*(.+?)\s*$/);
          const open = !m && line.match(/^\s*(.+?)\s*[:=\-–—]+\s*$/);   // "Mic 2 -": the mic, with no one on it yet
          if (m) mics.push({ label: m[1], name: m[2].trim() });
          else if (open) mics.push({ label: open[1], name: '' });
          else if (line.trim()) mics.push({ label: '', name: line.trim() });
        }
      }
    }
    // Notes keep the order they were typed in; team/position lists are sorted by mic name
    if (mc.source !== 'note') mics.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));

    // Every team in Planning Center order; pages choose which ones to show
    const grouped = {};
    for (const m of members) (grouped[m.team] = grouped[m.team] || { name: m.team, seq: m.teamSeq, members: [] }).members.push(m);
    const teams = Object.values(grouped).sort((a, b) => a.seq - b.seq)
      .map(t => ({ name: t.name, members: sortMembers(t.members).map(({ name, position, status }) => ({ name, position, status })) }));
    const hideTeam = micTeam && mc.hideMicTeamFromScheduled ? mc.team : '';   // the Mics team, when it feeds the mic panel

    // Every plan note with text (line breaks kept); pages choose categories
    const planNotes = notes.data
      .map(n => ({ category: n.attributes.category_name || '',
                   content: stripHtml(n.attributes.content).split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim() }))
      .filter(n => n.content);

    // Every time on the plan (rehearsals, services, other) for the header; services alone for the countdown
    const planTimes = times.data
      .map(t => ({ name: t.attributes.name || '', startsAt: t.attributes.starts_at, endsAt: t.attributes.ends_at || null,
                   type: t.attributes.time_type || 'other' }))
      .filter(t => t.startsAt && !Number.isNaN(Date.parse(t.startsAt)))
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    const serviceTimes = planTimes.filter(t => t.type === 'service');

    return {
      ok: true,
      plan: { id: plan.id, stId: plan.stId, title: plan.attributes.title || '', series: plan.attributes.series_title || '',
              dates: plan.attributes.dates || '', serviceType: serviceTypeNames[plan.stId] || '' },
      serviceTimes, planTimes, items, teams, hideTeam, mics, planNotes,
    };
}

async function refreshPCO() {
  try {
    const prevId = plan && plan.id;
    plan = await findPlan();
    if (!plan) { publish('pco', { ok: false, error: 'No upcoming plan found for this service type' }); return; }
    if (prevId && prevId !== plan.id) { publish('live', { currentItemId: null }); setTimeout(refreshLive, 500); }
    const data = await loadPlanData(plan);
    items = data.items;
    publish('pco', data);
  } catch (e) {
    console.warn('Planning Center refresh failed:', e.message);
    publish('pco', { ...(latest.pco || {}), ok: false, error: e.message });
  }
}

// The Planning Center person the dashboard signs in as (for "who controls Live")
let pcoMe = null;
async function pcoWhoAmI() {
  if (pcoMe) return pcoMe;
  const j = await pcoGet('/me');
  const a = (j.data && j.data.attributes) || {};
  pcoMe = { id: j.data && j.data.id, name: a.full_name || [a.first_name, a.last_name].filter(Boolean).join(' ') || a.name || 'the dashboard' };
  return pcoMe;
}
const personName = p => { const a = (p && p.attributes) || {}; return a.full_name || [a.first_name, a.last_name].filter(Boolean).join(' ') || a.name || 'someone'; };

let liveLastItem = null, liveEnded = { planId: null, ended: false };
async function refreshLive() {
  if (!plan) return;
  try {
    const j = await pcoGet(`/service_types/${plan.stId}/plans/${plan.id}/live?include=current_item_time,controller`);
    const ref = j.data && j.data.relationships && j.data.relationships.current_item_time &&
                j.data.relationships.current_item_time.data;
    let currentItemId = null;
    if (ref) {
      const it = (j.included || []).find(x => x.type === 'ItemTime' && x.id === ref.id);
      currentItemId = it && it.relationships && it.relationships.item && it.relationships.item.data
        ? it.relationships.item.data.id : null;
    }
    // Who is controlling Live right now (only one person can)
    const cref = j.data && j.data.relationships && j.data.relationships.controller && j.data.relationships.controller.data;
    const cp = cref && (j.included || []).find(x => x.type === 'Person' && x.id === cref.id);
    const me = controlsOn() ? await pcoWhoAmI().catch(() => null) : null;
    if (analytics) analytics.live(currentItemId);   // how long each item runs, and the sound level during it
    // End of Service: Live went from the plan's last item to no item (Next on the last item, here or in Live)
    const lastId = (() => { const l = items.filter(x => x.type !== 'header'); return l.length ? String(l[l.length - 1].id) : null; })();
    if (currentItemId) liveEnded = { planId: plan.id, ended: false };
    else if (liveLastItem && lastId && String(liveLastItem) === lastId) liveEnded = { planId: plan.id, ended: true, at: Date.now() };
    if (liveEnded.planId !== plan.id) liveEnded = { planId: plan.id, ended: false };
    liveLastItem = currentItemId;
    publish('live', { currentItemId, ended: !currentItemId && liveEnded.ended, endedAt: !currentItemId && liveEnded.ended ? liveEnded.at || null : null, controller: cref ? { id: cref.id, name: cp ? personName(cp) : 'someone' } : null,
                      me: me ? me.name : null, mine: !!(me && cref && me.id === cref.id) });
  } catch (e) {
    publish('live', { currentItemId: null, error: e.message });
  }
}

// ---- Services Live controls (from the Controls drawer, with the Controls PIN)
async function pcoPost(p) {
  const r = await fetchWithTimeout(PCO_API + p, { method: 'POST', headers: { Authorization: pcoAuth, 'Content-Type': 'application/json' }, body: '{}' }, 10000);
  if (r.ok) return;
  let detail = '';
  try { const j = await r.json(); detail = ((j.errors || [])[0] || {}).detail || ((j.errors || [])[0] || {}).title || ''; } catch { /* no details */ }
  if (r.status === 403 || r.status === 422) throw new Error(detail || 'Planning Center refused: take control of Live first (and the dashboard’s Planning Center account needs permission to control Live).');
  throw new Error(`Planning Center HTTP ${r.status}${detail ? ': ' + detail : ''}`);
}
async function liveNow() {
  const j = await pcoGet(`/service_types/${plan.stId}/plans/${plan.id}/live?include=current_item_time,controller`);
  const ref = j.data && j.data.relationships && j.data.relationships.current_item_time && j.data.relationships.current_item_time.data;
  const it = ref && (j.included || []).find(x => x.type === 'ItemTime' && x.id === ref.id);
  const cref = j.data && j.data.relationships && j.data.relationships.controller && j.data.relationships.controller.data;
  return { itemId: it && it.relationships && it.relationships.item && it.relationships.item.data ? it.relationships.item.data.id : null, controllerId: cref ? cref.id : null };
}
async function liveControl(a) {
  if (!String(a.action || '').startsWith('live-')) return null;
  if (!pco.appId || !pco.secret || !plan) throw new Error('Planning Center isn’t connected');
  if (followOn) throw new Error('This campus is following the main campus’s Live. Switch to its own plan to control Live here.');
  const base = `/service_types/${plan.stId}/plans/${plan.id}/live`;
  const step = async dir => { await pcoPost(`${base}/${dir > 0 ? 'go_to_next_item' : 'go_to_previous_item'}`); };
  let msg;
  if (a.action === 'live-next' || a.action === 'live-previous') { await step(a.action === 'live-next' ? 1 : -1); msg = a.action === 'live-next' ? 'Live: next item' : 'Live: previous item'; }
  else if (a.action === 'live-control') {
    const me = await pcoWhoAmI(), now = await liveNow();
    const mine = now.controllerId === me.id;
    if (a.take ? !mine : mine) await pcoPost(`${base}/toggle_control`);
    msg = a.take ? `Live: controlling as ${me.name}` : 'Live: control released';
  } else if (a.action === 'live-jump') {
    // No "jump to item" in the API: step one item at a time until the item is live
    const list = items.filter(x => x.type !== 'header');
    const target = list.findIndex(x => String(x.id) === String(a.itemId));
    if (target < 0) throw new Error('That item isn’t in the plan');
    for (let n = 0; n < 60; n++) {
      const nowId = String((await liveNow()).itemId);
      const cur = list.findIndex(x => String(x.id) === nowId);
      if (cur === target) break;
      await step(cur < 0 || cur < target ? 1 : -1);
    }
    msg = `Live: ${list[target].title}`;
  } else if (a.action === 'live-end') {
    // End of Service: step forward past the last item (as Next on the last item does in Live)
    const list = items.filter(x => x.type !== 'header');
    if (!list.length) throw new Error('The plan has no items');
    const lastId = String(list[list.length - 1].id);
    let seenLast = false;
    for (let n = 0; n < 80; n++) {
      const nowId = (await liveNow()).itemId;
      if (!nowId && seenLast) break;
      if (nowId && String(nowId) === lastId) seenLast = true;
      await step(1);
      if (seenLast) { liveLastItem = lastId; break; }
    }
    if (!seenLast) throw new Error('Couldn’t reach the end of the plan in Live');
    msg = 'Live: End of Service';
  } else throw new Error('Unknown Live action');
  setTimeout(refreshLive, 150);
  return msg;
}

// ---------------------------------------------------------------- Shure wireless (QLXD / SLXD)
// Talks to each receiver over its command-string protocol on TCP 2202:
//   send  < GET 1 BATT_BARS >      receive  < REP 1 BATT_BARS 004 >
// Receivers also push REP lines on their own when values change.
const shureCfg = cfg.shure;
const shureRx = [];        // { host, sock, connected, lastData, buf, model, channels: {n: {...}} }

// RF readings: QLXD reports RX_RF_LVL (dBm = value - 128); SLXD reports RSSI per antenna (dBm = value - 120)
const RF_OFFSET = { RX_RF_LVL: 128, RSSI: 120 };

function rfBars(dbm) {
  if (dbm == null) return 0;
  if (dbm >= -60) return 5;
  if (dbm >= -70) return 4;
  if (dbm >= -78) return 3;
  if (dbm >= -85) return 2;
  if (dbm >= -92) return 1;
  return 0;
}

function shureChannel(rx, n) {
  return rx.channels[n] || (rx.channels[n] = { name: '', battBars: null, battMinutes: null, battCharge: null,
                                               battType: '', rf: {}, txType: '', at: 0 });
}

function shureHandle(rx, line) {
  // line like: "REP 1 BATT_BARS 004"  or  "REP 1 RSSI 2 085"  or  "REP MODEL {QLXD4}"  or  "SAMPLE 1 ALL XB 102 040"
  const m = line.match(/^(REP|SAMPLE)\s+(\d+)\s+(\w+)\s*(.*)$/);
  if (!m) {
    const d = line.match(/^REP\s+MODEL\s+\{?([^}]*)\}?/);
    if (d) rx.model = d[1].trim();
    return;
  }
  const [, kind, chs, key, rest] = m;
  const n = Number(chs);
  if (n < 1 || n > 8) return;
  const ch = shureChannel(rx, n);
  const val = rest.replace(/[{}]/g, '').trim();
  const num = v => (/^\d+$/.test(v) ? Number(v) : null);
  ch.at = Date.now();
  if (kind === 'SAMPLE') {                    // QLXD metering: SAMPLE n ALL <antenna> <rf> <audio>
    const p = val.split(/\s+/);
    if (key === 'ALL' && p.length >= 2 && num(p[1]) != null) ch.rf.sample = num(p[1]) - RF_OFFSET.RX_RF_LVL;
    return;
  }
  switch (key) {
    case 'CHAN_NAME': ch.name = val; break;
    case 'BATT_BARS': { const v = num(val); ch.battBars = v == null || v > 5 ? null : v; break; }
    case 'BATT_RUN_TIME': { const v = num(val); ch.battMinutes = v == null || v >= 65533 ? null : v; break; }
    case 'BATT_CHARGE': { const v = num(val); ch.battCharge = v == null || v > 100 ? null : v; break; }
    case 'BATT_TYPE': ch.battType = val === 'UNKN' ? '' : val; break;
    case 'TX_TYPE': case 'TX_MODEL': ch.txType = /UNKN|NONE/i.test(val) ? '' : val; break;
    case 'RX_RF_LVL': { const v = num(val); if (v != null) ch.rf.lvl = v - RF_OFFSET.RX_RF_LVL; break; }
    case 'RSSI': {                            // SLXD: "RSSI <antenna> <value>"
      const p = val.split(/\s+/), v = num(p[p.length - 1]);
      if (v != null) ch.rf['ant' + (p.length > 1 ? p[0] : '1')] = v - RF_OFFSET.RSSI;
      break;
    }
  }
}

function shureConnect(rx) {
  const sock = net.createConnection({ host: rx.host, port: shureCfg.port });
  rx.sock = sock; rx.buf = '';
  sock.setEncoding('utf8');
  sock.setTimeout(15000);
  sock.on('connect', () => {
    rx.connected = true; rx.lastData = Date.now();
    console.log(`Shure receiver connected: ${rx.host}`);
    sock.write('< GET MODEL >');
    sock.write('< GET 0 ALL >');
    for (let n = 1; n <= 4; n++) sock.write(`< SET ${n} METER_RATE 01000 >`);  // QLXD: RF samples every second
  });
  sock.on('data', d => {
    rx.lastData = Date.now();
    rx.buf += d;
    let i;
    while ((i = rx.buf.indexOf('>')) >= 0) {
      const raw = rx.buf.slice(0, i), start = raw.lastIndexOf('<');
      rx.buf = rx.buf.slice(i + 1);
      if (start >= 0) shureHandle(rx, raw.slice(start + 1).trim());
    }
    if (rx.buf.length > 10000) rx.buf = '';
  });
  sock.on('timeout', () => sock.destroy(new Error('no response')));
  sock.on('error', e => { if (rx.connected !== false) console.warn(`Shure receiver ${rx.host}: ${e.message}`); });
  sock.on('close', () => {
    rx.connected = false; rx.sock = null;
    setTimeout(() => shureConnect(rx), 5000);
  });
}

function shurePoll() {
  for (const rx of shureRx) {
    if (!rx.connected || !rx.sock) continue;
    const known = Object.keys(rx.channels).map(Number);
    const chans = known.length ? known : [1, 2, 3, 4];
    for (const n of chans) {
      for (const k of ['BATT_BARS', 'BATT_RUN_TIME', 'BATT_CHARGE', 'RX_RF_LVL', 'RSSI 1', 'RSSI 2', 'TX_TYPE'])
        rx.sock.write(`< GET ${n} ${k} >`);
    }
    if (Date.now() - (rx.namesAt || 0) > 60000) {
      rx.namesAt = Date.now();
      for (const n of chans) rx.sock.write(`< GET ${n} CHAN_NAME >`);
    }
  }
  shurePublish();
}

function shurePublish() {
  const channels = [];
  for (const rx of shureRx) {
    for (const [n, ch] of Object.entries(rx.channels)) {
      if (!ch.name && ch.battBars == null && !Object.keys(ch.rf).length) continue;
      const fresh = rx.connected && Date.now() - ch.at < 20000;
      const rfVals = Object.values(ch.rf).filter(v => v != null);
      const rfDbm = rfVals.length ? Math.max(...rfVals) : null;
      // Transmitter counts as on when the receiver reports a battery or a usable signal
      const txOn = fresh && (ch.battBars != null || (rfDbm != null && rfDbm > -95));
      channels.push({
        id: `${rx.host}:${n}`, host: rx.host, channel: Number(n), model: rx.model || '',
        name: ch.name || `${rx.host} ch ${n}`, online: fresh, txOn,
        battBars: txOn ? ch.battBars : null, battMinutes: txOn ? ch.battMinutes : null,
        battCharge: txOn ? ch.battCharge : null, battType: ch.battType,
        rfDbm: txOn ? rfDbm : null, rfBars: txOn ? rfBars(rfDbm) : 0,
      });
    }
  }
  // Sennheiser EW-DX channels join the same list (the mic panel treats them alike)
  for (const c of senn.channels()) channels.push({ ...c, rfBars: c.txOn ? rfBars(c.rfDbm) : 0 });
  channels.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  publish('shure', {
    receivers: [...shureRx.map(r => ({ host: r.host, connected: !!r.connected, model: r.model || '' })), ...senn.receivers()],
    channels,
  });
}
// Sennheiser EW-DX (sennheiser.js): polled over HTTPS; publishes through shurePublish
const senn = require('./sennheiser').createSennheiser({
  receivers: () => (shureCfg.sennheiser || []).map(r => (typeof r === 'string' ? { host: r } : r)).filter(r => r && r.host),
  password: () => (cfg.sennheiser && cfg.sennheiser.password) || '',
  pollMs: (Number(shureCfg.sennheiserPollSeconds) || 2) * 1000,
  onChange: () => { clearTimeout(sennPubT); sennPubT = setTimeout(shurePublish, 150); },
  log: m => console.log(m),
});
let sennPubT = null;

function startShure() {
  const list = (shureCfg.receivers || []).map(r => (typeof r === 'string' ? { host: r } : r)).filter(r => r.host);
  if (!list.length) return;
  for (const r of list) {
    const rx = { host: r.host, channels: {}, connected: null };
    shureRx.push(rx);
    shureConnect(rx);
  }
  setInterval(shurePoll, shureCfg.pollSeconds * 1000);
}

// ---------------------------------------------------------------- ProdCom transcript
// ProdCom's Application API (local network): live transcript over Server-Sent Events at
// /api/v1/transcript/stream, channel names/colors at /api/v1/channels, keywords at /api/v1/keywords.
const pc = cfg.prodcom;
const pcBase = `http://${pc.host}:${pc.port}`;
const pcState = { connected: false, error: '', entries: new Map(), channels: [], keywords: [], lastEventId: null };
let pcPublishTimer = null, pcStreamCtl = null, pcWasUp = null;

function pcHeaders(extra = {}) {
  const h = { ...extra };
  if (pc.apiKey) h.Authorization = `Bearer ${pc.apiKey}`;
  return h;
}

async function pcGet(p) {
  const r = await fetchWithTimeout(pcBase + p, { headers: pcHeaders() }, 4000);
  if (!r.ok) throw new Error(r.status === 401 ? 'ProdCom rejected the API key (401)' : `HTTP ${r.status} ${p}`);
  return r.json();
}

function pcWanted(channelId, channelName) {
  const want = (pc.channels || []).map(s => String(s).toLowerCase());
  if (!want.length) return true;
  return want.includes(String(channelId).toLowerCase()) || want.includes(String(channelName || '').toLowerCase());
}

function pcUpsert(e) {
  if (!e || !e.id || typeof e.text !== 'string') return;
  const old = pcState.entries.get(e.id);
  if (old && e.revision != null && old.revision != null && e.revision < old.revision) return;  // stale update
  pcState.entries.set(e.id, e);
  if (pcState.entries.size > 400) {                       // keep memory bounded: drop the oldest
    const sorted = [...pcState.entries.values()].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    for (const x of sorted.slice(0, pcState.entries.size - 300)) pcState.entries.delete(x.id);
  }
}

// Hide words ProdCom marks as sensitive (same asterisks ProdCom shows in its own app).
// Applied on every channel, even for channel-specific keywords, because these screens are public.
function pcMask(text) {
  const words = pcState.keywords.filter(k => k.isSensitive && k.text).map(k => k.text);
  if (!words.length || !text) return text;
  let out = '', at = 0;
  for (const m of KW.find(text, words)) { out += text.slice(at, m.start) + '*'.repeat(m.end - m.start); at = m.end; }
  return out + text.slice(at);
}

function pcPublishSoon() {
  if (pcPublishTimer) return;
  pcPublishTimer = setTimeout(() => { pcPublishTimer = null; pcPublish(); }, BUILTIN ? 50 : 200);   // built-in: live words straight to the TVs
}

function pcPublish() {
  const chans = new Map(pcState.channels.map(c => [c.id, c]));
  const entries = [...pcState.entries.values()]
    .filter(e => pcWanted(e.channelId, e.channelName || (chans.get(e.channelId) || {}).name))
    .filter(e => e.text.trim() || e.inProgress)
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
    .slice(-Math.max(pc.productionLines, pc.dashboardLines, 1))
    .map(e => ({
      id: e.id, channelId: e.channelId,
      channel: e.channelName || (chans.get(e.channelId) || {}).name || '',
      text: pcMask(e.text, e.channelId),
      translated: e.translatedText ? pcMask(e.translatedText, e.channelId) : '',
      inProgress: !!e.inProgress, source: e.source || 'audio', date: e.date, speaker: e.speaker || '',
    }));
  publish('prodcom', {
    enabled: true, connected: pcState.connected, error: pcState.error,
    channels: pcState.channels.map(c => ({ id: c.id, name: c.name, color: c.color || null })),
    highlights: pcState.keywords.filter(k => k.shouldHighlight && !k.isSensitive && k.text)
      .map(k => ({ text: k.text, color: k.highlightColor || null, channelId: k.channelId || null })),
    entries,
  });
}

async function pcRefreshMeta() {
  try {
    const [ch, kw] = await Promise.all([pcGet('/api/v1/channels'), pcGet('/api/v1/keywords').catch(() => ({ data: [] }))]);
    pcState.channels = (ch.data || []).map(c => ({ id: c.id, name: c.name, color: c.color }));
    const kws = (kw.data || []).map(k => ({ ...k, channelId: null }));
    for (const c of ch.data || []) for (const k of c.keywords || []) kws.push({ ...k, channelId: c.id });
    pcState.keywords = kws;
    pcPublishSoon();
  } catch (e) { /* the stream reports connection problems */ }
}

function pcHandleEvent(event, data, id) {
  if (id) pcState.lastEventId = id;
  let d = null;
  try { d = data ? JSON.parse(data) : null; } catch { return; }
  if (event === 'transcript.cursor') return;
  if (event === 'transcript.reset') {
    // ProdCom lost our place: start over with a fresh snapshot (or live-only if that's unavailable)
    pcState.entries.clear();
    pcState.lastEventId = null;
    pcState.snapshotOk = !(d && d.reason === 'snapshot_unavailable');
    pcPublishSoon();
    if (pcStreamCtl) pcStreamCtl.abort();
    return;
  }
  if (event === 'transcript.snapshot') {
    const list = Array.isArray(d) ? d : (d && (d.entries || d.data)) || [];
    for (const e of list) pcUpsert(e);
    pcPublishSoon();
    return;
  }
  if (/clear/i.test(event || '')) { pcState.entries.clear(); pcPublishSoon(); return; }
  const e = d && (d.entry || (d.data && d.data.id ? d.data : null) || d);
  if (/delete|remove/i.test(event || '') && e && e.id) { pcState.entries.delete(e.id); pcPublishSoon(); return; }
  pcUpsert(e);
  pcPublishSoon();
}

async function pcStream() {
  const params = !pcState.lastEventId && pcState.snapshotOk !== false ? '?snapshot=true' : '';
  pcState.snapshotOk = true;
  const headers = pcHeaders({ Accept: 'text/event-stream' });
  if (pcState.lastEventId) headers['Last-Event-ID'] = pcState.lastEventId;
  pcStreamCtl = new AbortController();
  try {
    const r = await fetch(pcBase + '/api/v1/transcript/stream' + params, { headers, signal: pcStreamCtl.signal });
    if (!r.ok) throw new Error(r.status === 401 ? 'ProdCom rejected the API key (401)' : `HTTP ${r.status}`);
    pcState.connected = true; pcState.error = '';
    if (pcWasUp !== true) console.log(`ProdCom connected at ${pcBase}`);
    pcWasUp = true;
    pcRefreshMeta();
    pcPublishSoon();
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pcState.lastData = Date.now();
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        let event = '', id = '', data = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith(':')) continue;                 // SSE comment / keep-alive
          const c = line.indexOf(':');
          const f = c < 0 ? line : line.slice(0, c);
          const v = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '');
          if (f === 'event') event = v; else if (f === 'data') data.push(v); else if (f === 'id') id = v;
        }
        if (data.length || event) pcHandleEvent(event, data.join('\n'), id);
      }
    }
    throw new Error('stream ended');
  } catch (e) {
    const aborted = e.name === 'AbortError', ended = e.message === 'stream ended';
    pcState.connected = false;
    pcState.error = aborted || ended ? '' : e.message;
    if (!aborted && !ended && pcWasUp !== false) console.warn(`ProdCom not reachable at ${pcBase} (${e.cause ? e.cause.code || e.message : e.message})`);
    if (!aborted && !ended) pcWasUp = false;
    pcPublishSoon();
    setTimeout(pcStream, aborted ? 200 : ended ? 1000 : 5000);
  }
}

// ---- built-in transcription: fills the same state as ProdCom, so everything after this is shared
const Comms = require('./transcribe');
const commsCfg = cfg.comms || {};
const BUILTIN = !!commsCfg.enabled;
let comms = null;
function startComms() {
  comms = new Comms.CommsEngine({
    root: ROOT, cfg: commsCfg, ffmpegPath: (cfg.spl && cfg.spl.ffmpegPath) || 'ffmpeg', log: m => console.log(m), audio: audioX, intercom,
    onChange: () => {
      pcState.entries = comms.entries;
      pcState.channels = comms.channels().map(c => ({ id: c.id, name: c.name, color: c.color }));
      pcState.keywords = comms.keywords();
      pcState.connected = comms.state.connected; pcState.error = comms.state.error;
      pcPublishSoon();
    },
  });
  comms.o.onChange();
  comms.start();
}

function startProdcom() {
  if (BUILTIN) return startComms();
  if (!pc.enabled) return;
  pcStream();
  setInterval(pcRefreshMeta, 30000);
  // The stream can go quiet for a long time; a ping catches a ProdCom that has gone away
  setInterval(async () => {
    if (!pcState.connected) return;
    try { await pcGet('/api/v1/ping'); }
    catch { if (pcStreamCtl) pcStreamCtl.abort(); }
  }, 15000);
}

// ---------------------------------------------------------------- Pages (views)
// Each page has its own filters. Lists of names: [] = everything (item notes, teams, ProdCom channels,
// timers) except planNoteCategories, where [] = no plan notes panel. "*" also means everything.
const VIEW_BASE = {
  title: '',
  showOrder: true, itemNotes: true, itemNoteCategories: [],
  showTeam: true, teams: [], teamTitle: '',
  planNoteCategories: [], planNotesTitle: 'Plan Notes',
  showMics: false,
  transcript: false,            // false | "strip" (bottom) | "panel" (big left column)
  transcriptChannels: [], transcriptLines: null,
  spl: false, splBoxes: null,   // splBoxes: this page's own boxes (same format as spl.boxes)
  timers: [], showVideoCountdown: true, showServiceCountdown: true, showStageMessage: true, showPlanTimes: true,
  alerts: ['*'],                // keyword alerts this page shows: ["*"] = all, [] = none, or names
  chat: false, chatChannels: ['*'], chatLines: null,   // chat: false | "panel" | "strip"
  chatCompose: false,           // true: people can also send messages from this page (needs a keyboard)
  // Main campus strip (only at the other campuses): the main campus's clocks, NOW / NEXT and ProdCom, delayed
  mainFeed: false, mainTimers: [], mainNowNext: true, mainProdcomChannels: [],
  mainDelayControls: false,     // +/– buttons on the strip to nudge this campus's delay live (needs a mouse)
  // Custom layout: [] = automatic (as before), or columns left to right, each { panels: [...stacked top to
  // bottom], width, row } with panels from order, notes, team, mics, transcript, chat, comms, controls.
  // row (1-3, default 1) puts the column in a second or third row; layoutRows gives each row's relative height.
  layout: [], layoutRows: [1, 1, 1],
  mobile: false,   // on screens narrower than 900 px: one column that scrolls like a web page
  cues: false,          // a Cues button / panel (the producer's cue lights; uses the Controls PIN)
  planPickAll: false,   // this page's plan picker can also show a plan on every screen (not only this one)
  signage: false,       // off-hours: show the signage (slides, calendar...) when nothing's scheduled for signageHours
  signageHours: 12,
  signagePlaylist: '',  // the signage tool's playlist for this page ('' = every slide), e.g. "lobby"
  alertDismissAll: false,   // this page's alert Dismiss button clears the alert on every page (and the stage display), not just this page
  // What the order of service shows under / beside each item
  orderDetails: ['description', 'key', 'length'],   // also: bpm, meter, arrangement, sequence, author, ccli
  orderScrollSpeed: 'normal',   // how fast the order of service scrolls: "slow", "normal", "fast", "faster"
  teamScrollSpeed: 'normal', notesScrollSpeed: 'normal',   // the same for the team and plan notes boxes
  textSize: {},                 // text size per box, in %: { order, notes, team, transcript, chat, mics, timers } (missing = 100)
  pageSize: 100,                // the whole page's size in % (each screen can change its own with ⌘− / ⌘+)
  emergencyAlerts: 'off',       // the signage tool's emergency alerts on this page: "off", "strip" (along the top), "full" (strip, and
                                // the whole screen for the alerts the tool fills the screen with)
  orderScroll: 'bounce', teamScroll: 'bounce', notesScroll: 'bounce',   // the team and plan notes boxes too        // when Services Live isn't running: "bounce" (down and back), "loop" (continuous), "manual" (by hand)
  commsStation: '',             // intercom station this page uses ('' = no intercom on this page)
  commsMode: 'button',          // "button": a Comms button opens it; "background": listen only, always on, nothing on screen
  commsVolume: 100,             // background listening volume, percent
  // ProPresenter controls (needs controls.pin): a Controls button opens a drawer with these groups
  bandButton: false,            // a Band button that opens the band director page (/band) in a window
  controls: false, controlGroups: [], controlMacros: [],   // [] = all groups / all macros
  controlLiveNotes: false, controlLiveNoteCategories: [],    // item notes under each item in Services Live controls ([] = all categories)
};
const VIEW_DEFAULTS = {
  // "/" keeps using the older settings, so existing TVs look the same
  worship: { showMics: cfg.mics.source !== 'none', itemNotes: pco.showItemNotes !== false,
             itemNoteCategories: pco.itemNoteCategories || [], teams: pco.teams || [],
             transcript: pc.showOnDashboard ? 'strip' : false, spl: !!(cfg.spl && cfg.spl.showOnDashboard),
             showServiceCountdown: cfg.showServiceCountdown !== false, planNoteCategories: ['*'] },
  sound: { title: 'Sound', itemNoteCategories: ['Audio', 'Sound'], teams: ['Band', 'Audio', 'Sound'],
           planNoteCategories: ['Audio', 'Sound'], planNotesTitle: 'Audio Notes', teamTitle: 'Sound Team', showMics: true, spl: true },
  media: { title: 'Media', itemNoteCategories: ['Media', 'Slides', 'Lyrics', 'ProPresenter'], teams: ['Media', 'ProPresenter'],
           planNoteCategories: ['Media'], planNotesTitle: 'Media Notes', teamTitle: 'Media Team' },
  lighting: { title: 'Lighting', itemNoteCategories: ['Lighting', 'Lights'], teams: ['Lighting'],
              planNoteCategories: ['Lighting'], planNotesTitle: 'Lighting Notes' },
  video: { title: 'Video', itemNoteCategories: (cfg.video && cfg.video.itemNoteCategories) || ['Cameras'],
           teams: (cfg.video && cfg.video.teams) || ['Video'], teamTitle: 'Video Team',
           planNoteCategories: (cfg.video && cfg.video.planNoteCategories) || ['Cameras'], planNotesTitle: 'Camera Notes' },
  producer: { title: 'Producer', showTeam: false, showMics: true, spl: true, transcript: 'panel', alertDismissAll: true, planPickAll: true, cues: true },
};
const VIEW_ALIASES = { production: 'producer' };
const TEXT_BOXES = ['order', 'notes', 'team', 'transcript', 'chat', 'mics', 'timers'];   // boxes with their own text size
const VIEWS = {};
{
  const user = cfg.views && typeof cfg.views === 'object' ? cfg.views : {};
  const names = [...new Set([...Object.keys(VIEW_DEFAULTS), ...Object.keys(user)])]
    .filter(n => /^[a-z0-9-]+$/i.test(n) && !['settings', 'api', 'events', 'chat', 'comms', 'intercom', 'analytics'].includes(n.toLowerCase()));
  for (const name of names) {
    const v = { ...VIEW_BASE, ...(VIEW_DEFAULTS[name] || { title: name.charAt(0).toUpperCase() + name.slice(1) }), ...(user[name] || {}) };
    for (const k of ['itemNoteCategories', 'teams', 'planNoteCategories', 'transcriptChannels', 'timers', 'alerts', 'chatChannels', 'controlGroups', 'controlMacros', 'controlLiveNoteCategories'])
      v[k] = nameList(v[k]).map(x => String(typeof x === 'object' ? x.name || '' : x)).filter(Boolean);
    if (v.transcript === true) v.transcript = 'strip';
    if (!['strip', 'panel'].includes(v.transcript)) v.transcript = false;
    if (v.chat === true) v.chat = 'panel';
    v.chatCompose = v.chatCompose === true;
    v.controls = v.controls === true;
    v.mobile = v.mobile === true;
    v.alertDismissAll = v.alertDismissAll === true;
    v.planPickAll = v.planPickAll === true;
    v.cues = v.cues === true;
    v.signage = v.signage === true;
    v.signageHours = Math.max(1, Math.min(168, Number(v.signageHours) || 12));
    v.signagePlaylist = String(v.signagePlaylist || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
    for (const k of ['orderScrollSpeed', 'teamScrollSpeed', 'notesScrollSpeed']) v[k] = ['slow', 'fast', 'faster'].includes(v[k]) ? v[k] : 'normal';
    const ts = v.textSize && typeof v.textSize === 'object' ? v.textSize : {};
    v.textSize = {};
    for (const k of TEXT_BOXES) { const n = Number(ts[k]); if (Number.isFinite(n) && n !== 100) v.textSize[k] = Math.max(50, Math.min(250, Math.round(n))); }
    v.emergencyAlerts = ['strip', 'full'].includes(v.emergencyAlerts) ? v.emergencyAlerts : 'off';
    { const n = Number(v.pageSize); v.pageSize = Number.isFinite(n) ? Math.max(50, Math.min(200, Math.round(n))) : 100; }
    const DETAILS = ['description', 'key', 'length', 'bpm', 'meter', 'arrangement', 'sequence', 'author', 'ccli'];
    v.orderDetails = Array.isArray(v.orderDetails) ? v.orderDetails.map(String).filter(d => DETAILS.includes(d)) : ['description', 'key', 'length'];
    const PANELS = ['order', 'notes', 'team', 'mics', 'transcript', 'chat', 'comms', 'controls', 'cues'];
    v.layout = (Array.isArray(v.layout) ? v.layout : []).map(c => ({
      panels: [...new Set((Array.isArray(c && c.panels) ? c.panels : []).map(String).filter(p => PANELS.includes(p)))],
      width: Math.max(0.2, Math.min(6, Number(c && c.width) || 1)),
      row: Math.max(1, Math.min(3, parseInt(c && c.row, 10) || 1)) })).filter(c => c.panels.length);
    v.layoutRows = [0, 1, 2].map(i => Math.max(0.2, Math.min(6, Number((Array.isArray(v.layoutRows) ? v.layoutRows : [])[i]) || 1)));
    if (!['strip', 'panel'].includes(v.chat)) v.chat = false;
    VIEWS[name.toLowerCase()] = v;
  }
}
const publicViews = () => Object.fromEntries(Object.entries(VIEWS).map(([n, v]) => {
  const { splBoxes, splBoxesNorm, ...rest } = v;
  return [n, { ...rest, ownSplBoxes: !!splBoxesNorm }];
}));

// ---------------------------------------------------------------- SPL meter
const splCfg = cfg.spl;
const BOX_TYPES = ['fast', 'slow', 'leq', 'max', 'peak', 'dose'];   // dose: exposure since a time of day
const normBoxes = list => (Array.isArray(list) ? list : []).slice(0, 6).map(b => ({
  ...b,
  type: BOX_TYPES.includes(String(b.type).toLowerCase()) ? String(b.type).toLowerCase() : 'fast',
  weighting: ['A', 'C', 'Z'].includes(String(b.weighting || 'A').toUpperCase()) ? String(b.weighting || 'A').toUpperCase() : 'A',
  minutes: Math.min(60, Math.max(1, Number(b.minutes) || (String(b.type).toLowerCase() === 'max' ? 15 : 1))),
  // exposure ("dose") boxes: from a time of day, for some hours, against a standard
  since: /^\d{1,2}:\d{2}$/.test(String(b.since || '').trim()) ? String(b.since).trim().padStart(5, '0') : '06:30',
  hours: Math.max(0.25, Math.min(16, Number(b.hours) || 8)),
  standard: ['niosh', 'osha', 'none'].includes(b.standard) ? b.standard : 'niosh',
}));
const splBoxes = normBoxes(splCfg.boxes);
// Pages with their own SPL boxes
for (const v of Object.values(VIEWS)) if (Array.isArray(v.splBoxes) && v.splBoxes.length) v.splBoxesNorm = normBoxes(v.splBoxes);
// Audio inputs. "spl.inputs" lists them; without it, spl.device / channel / calibration are the one input.
// Each input has its own meter, ffmpeg capture and calibration. Boxes pick an input by id (default: the first).
function normInputs(c) {
  const list = Array.isArray(c.inputs) && c.inputs.length ? c.inputs
    : [{ id: 'main', name: 'Main', device: c.device, channel: c.channel, calibration: c.calibration }];
  const seen = new Set();
  return list.slice(0, 4).map((x, i) => {
    let id = String(x.id || `in${i + 1}`).replace(/[^\w-]/g, '') || `in${i + 1}`;
    while (seen.has(id)) id += '_';
    seen.add(id);
    return { id, name: String(x.name || (i ? `Input ${i + 1}` : 'Main')), device: x.device == null ? '' : x.device,
             channel: Math.max(1, parseInt(x.channel, 10) || 1), calibration: Number(x.calibration) || 0,
             meter: new SPL.SplMeter(), state: { ok: false, error: 'Starting audio capture…' } };
  });
}
const splInputs = normInputs(splCfg);
const inputFor = b => splInputs.find(x => x.id === b.input) || splInputs[0];
// Exposure boxes: every second each input's meter closes goes to the trackers of the boxes that use it
const exposure = new SPL.Exposure(), exposureFile = path.join(ROOT, 'spl-exposure.json');
try { exposure.load(JSON.parse(fs.readFileSync(exposureFile, 'utf8'))); } catch { /* first run */ }
const doseBoxes = () => [...splBoxes, ...Object.values(VIEWS).flatMap(v => v.splBoxesNorm || [])].filter(b => b.type === 'dose');
for (const inp of splInputs) inp.meter.onSecond = (w, ms) => {
  const mine = doseBoxes().filter(b => inputFor(b) === inp);
  if (mine.length) exposure.add(inp.id, mine, w, ms, inp.calibration);
};
const saveExposure = () => { if (!doseBoxes().length) return; try { fs.writeFileSync(exposureFile + '.tmp', JSON.stringify(exposure)); fs.renameSync(exposureFile + '.tmp', exposureFile); } catch { /* fine */ } };
setInterval(saveExposure, 30e3);
process.on('exit', saveExposure);
const splMeter = splInputs[0].meter;          // the first input (also what the demo feeds)
const splState = splInputs[0].state;

function splPublish() {
  const now = Date.now();
  const status = splInputs.map(x => {
    const live = x.state.ok && now - x.meter.lastSample < 3000;
    return { id: x.id, name: x.name, ok: live, error: live ? '' : x.state.error, uncalibrated: x.calibration === 0,
             clipping: now - x.meter.clipAt < 2000,
             raw: live ? Object.fromEntries(['A', 'C', 'Z'].map(w => {
               const r = x.meter.read({ type: 'slow', weighting: w }, 0).db;
               return [w, r == null ? null : Math.round(r * 10) / 10];
             })) : null };
  });
  const readBoxes = list => list.map(b => {
    const inp = inputFor(b), st = status[splInputs.indexOf(inp)], cal = inp.calibration;
    const lbl = SPL.boxLabel(b);
    if (b.type === 'dose') {   // exposure since a time of day: the running Leq and the dose so far (kept even while the input is down)
      const x = exposure.read(inp.id, b, cal);
      const db = x.db == null ? null : Math.round(x.db * 10) / 10, limit = Number(b.limit) || null;
      const dose = x.dose == null ? null : Math.round(x.dose * 10) / 10;
      // The average level that uses up exactly the day's allowance over this period, and where today is heading:
      // the dose so far scaled from the time measured to the whole period (after a minute of readings)
      const H = b.hours, safe = x.standard === 'osha' ? 90 + 5 * Math.log2(8 / H) : x.standard === 'niosh' ? 85 + 10 * Math.log10(8 / H) : null;
      const total = (x.end - x.start) / 1000;
      const pace = dose != null && x.running && x.measured >= 60 ? Math.round(dose * total / x.measured) : null;
      const state = db == null ? 'nodata' : cal === 0 ? 'ok' : (dose != null && dose >= 100) || (limit && db >= limit) ? 'over'
        : (dose != null && dose >= 80) || (pace != null && pace >= 100) || (limit && db >= limit - 3) ? 'near' : 'ok';
      return { title: b.label || lbl.title, code: lbl.code, type: 'dose', db, limit, state, dose, standard: x.standard,
               pace, safe: safe == null ? null : Math.round(safe * 10) / 10,
               since: b.since, hours: b.hours, start: x.start, end: x.end, first: x.first, measured: x.measured, running: x.running,
               filled: 1, input: inp.id, inputName: inp.name, uncalibrated: cal === 0 };
    }
    const r = st.ok ? inp.meter.read(b, cal) : { db: null, filled: 0 };
    // Treat anything below -100 dBFS as silence (works the same before and after calibration)
    const db = r.db == null || r.db < cal - 100 ? null : Math.round(r.db * 10) / 10;
    const limit = Number(b.limit) || null;
    const margin = b.warnMargin != null ? Number(b.warnMargin) : Number(splCfg.warnMargin) || 3;
    const state = db == null ? 'nodata' : cal === 0 ? 'ok'      // limits are in real dB SPL, so ignore them until calibrated
      : limit && db >= limit ? 'over' : limit && db >= limit - margin ? 'near' : 'ok';
    return { title: b.label || lbl.title, code: lbl.code, type: b.type, minutes: b.minutes, db, limit, state,
             filled: Math.round(r.filled * 100) / 100, input: inp.id, inputName: inp.name, uncalibrated: cal === 0 };
  });
  // Pages with their own "splBoxes" get their own readings; the rest use spl.boxes
  const views = {};
  for (const [name, v] of Object.entries(VIEWS)) if (v.splBoxesNorm) views[name] = readBoxes(v.splBoxesNorm);
  const first = status[0];
  publish('spl', { enabled: true, inputs: status, boxes: readBoxes(splBoxes), views,
                   // whole-meter summary (first input), kept for older pages
                   ok: status.some(x => x.ok), error: first.error, uncalibrated: first.uncalibrated,
                   clipping: status.some(x => x.clipping), raw: first.raw });
}

function startSpl() {
  if (!splCfg.enabled) return;
  // One capture per device: inputs on the same device share it (each reads its own channel)
  const byDevice = new Map();
  for (const inp of splInputs) {
    const k = String(inp.device ?? '');
    if (!byDevice.has(k)) byDevice.set(k, []);
    byDevice.get(k).push(inp);
  }
  for (const [device, group] of byDevice) {
    // ffmpeg quietly outputs silence for a channel the device doesn't have, so first ask the device
    // how many channels it has (1 second), and flag inputs set beyond that.
    let deviceChannels = 0, layout = '';
    const apply = s => {
      for (const inp of group) {
        if (s.ok && deviceChannels && inp.channel > deviceChannels)
          Object.assign(inp.state, { ok: false, error: `The device only has ${deviceChannels} channel${deviceChannels === 1 ? '' : 's'} (${layout}); this input is set to channel ${inp.channel}. Use Test in Settings to see where the signal is.` });
        else Object.assign(inp.state, s);
      }
      const who = splInputs.length > 1 ? `SPL meter (${group.map(x => x.name).join(', ')})` : 'SPL meter';
      if (s.ok) console.log(`${who}: audio capture running` + (deviceChannels ? ` (device has ${deviceChannels} channels)` : ''));
      else console.warn(`${who}: ${s.error}`);
      for (const inp of group) if (s.ok && !inp.state.ok) console.warn(`SPL meter (${inp.name}): ${inp.state.error}`);
    };
    const cap = new SPL.SplCapture({ ffmpegPath: splCfg.ffmpegPath, device, channels: group.map(x => x.channel) },
      group.map(x => x.meter), apply);
    SPL.probeDevice(splCfg.ffmpegPath || 'ffmpeg', device, 1)
      .then(r => { deviceChannels = r.channels; layout = r.layout; })
      .catch(() => {})                                   // if it can't be probed, the capture reports the error
      .then(() => cap.start());
  }
  setInterval(splPublish, 200);
}

async function listAudioDevices() {
  try {
    const out = await SPL.listDevices(splCfg.ffmpegPath || 'ffmpeg');
    console.log('\nAudio devices ffmpeg can see:\n');
    console.log(out.split('\n').filter(l => /audio|\[\d+\]|"|alsa|card|hw:/i.test(l) && !/Input\/output error|dummy/.test(l))
      .map(l => '  ' + l.replace(/^\[[^\]]+\]\s*/, '')).join('\n'));
    console.log('\nPut the device in config.json -> spl.device');
    console.log(process.platform === 'darwin' ? '(on a Mac use the number in [brackets] under "AVFoundation audio devices", e.g. "2")\n'
      : process.platform === 'win32' ? '(on Windows use the name in quotes, e.g. "Line In (USB Audio CODEC)")\n' : '\n');
  } catch (e) {
    console.error(e.code === 'ENOENT' ? 'ffmpeg is not installed. On a Mac run: brew install ffmpeg' : e.message);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- demo data
function startDemo() {
  const t0 = Date.now();
  setInterval(() => {
    const el = Math.floor((Date.now() - t0) / 1000);
    const walkIn = 300 - (el % 360);
    publish('pp', {
      connected: true,
      stageMessage: el % 60 < 20 ? 'Pastor: 2 minutes left'
        : el % 60 < 45 ? 'Reminder: baptism candidates please meet in the green room after the second song, and ushers prepare for communion during the final worship set' : '',
      videoCountdown: 95 - (el % 95),
      timers: [
        { id: 'a', name: 'Service Countdown', type: 'countdown', seconds: walkIn,
          state: walkIn < 0 ? 'overrunning' : 'running', allowsOverrun: true },
        { id: 'b', name: 'Sermon', type: 'countdown', seconds: 1800 - el, state: 'running', allowsOverrun: true },
        { id: 'c', name: 'Worship Set', type: 'elapsed', seconds: 412 + el, state: 'running' },
      ],
    });
  }, 250);

  const today = new Date(); today.setHours(10, 30, 0, 0);
  const soon = new Date(Date.now() + 47 * 60e3);
  const demoItems = [
    ['Pre-Service', 'header', 0, '', 'pre'], ['Walk-in Loop', 'media', 300, '', 'pre'],
    ['Welcome', 'header', 0, '', 'during'], ['Countdown Video', 'media', 300, '', 'during'],
    ['Welcome & Announcements', 'item', 240, '', 'during', 'Host: Sarah'],
    ['Worship', 'header', 0, '', 'during'], ['Build My Life', 'song', 300, 'G', 'during'],
    ['Firm Foundation', 'song', 330, 'B', 'during'], ['Goodness of God', 'song', 360, 'A', 'during'],
    ['Prayer', 'item', 120, '', 'during', 'Elder: Mike'],
    ['Message', 'header', 0, '', 'during'], ['Sermon: Rooted', 'item', 1800, '', 'during', 'Colossians 2:6–7'],
    ['Response', 'header', 0, '', 'during'], ['Communion', 'item', 300, '', 'during'],
    ['Way Maker', 'song', 360, 'E', 'during'], ['Benediction', 'item', 60, '', 'during'],
    ['Post-Service', 'header', 0, '', 'post'], ['Exit Loop', 'media', 600, '', 'post'],
  ].map((r, i) => ({ id: String(i + 1), title: r[0], type: r[1], length: r[2], key: r[3],
                     position: r[4], description: r[5] || '', notes: [] }));
  demoItems[4].notes = [{ category: 'Audio', content: 'Host on HH 3' }];
  demoItems[6].notes = [{ category: 'Lighting', content: 'Start dim, full wash at chorus' },
                        { category: 'Vocals', content: 'Hannah leads verse 1, Ashley verse 2' }];
  demoItems[9].notes = [{ category: 'Audio', content: 'Lav 1 for prayer' }];
  demoItems[11].notes = [{ category: 'Slides', content: 'Scripture: Col 2:6-7 (ESV)\nSermon notes are in ProPresenter' }];
  demoItems[3].notes.push(...[{ category: 'Cameras', content: 'Full-screen countdown, no cameras on program' }]);
  demoItems[4].notes.push(...[{ category: 'Cameras', content: 'Cam 2 on host, stage left' }]);
  demoItems[6].notes.push(...[{ category: 'Cameras', content: 'Cam 1 wide on band, Cam 3 tight on Hannah\nJib slow push on chorus' }]);
  demoItems[8].notes.push(...[{ category: 'Cameras', content: 'Keys solo at bridge: Cam 3 on Megan' }]);
  demoItems[11].notes.push(...[{ category: 'Cameras', content: 'Cam 2 locked on pulpit, Cam 1 audience reaction shots only' }]);
  demoItems[13].notes.push(...[{ category: 'Cameras', content: 'No close-ups of people taking communion' }]);
  demoItems[3].notes.push({ category: 'Media', content: 'Countdown video from the Media folder, audio from ProPresenter' });
  demoItems[6].notes.push({ category: 'Media', content: 'Lyrics: verse 1 starts after the 4-bar intro' });
  demoItems[11].notes.push({ category: 'Media', content: 'Sermon slides: 14 slides, scripture on slide 2' });
  demoItems[13].notes.push({ category: 'Lighting', content: 'Dim house to 30%, warm wash on the table' });
  demoItems[14].notes.push({ category: 'Audio', content: 'Acoustic-led, drums out until the bridge' });
  if (!userCfg.keywordAlerts) cfg.keywordAlerts = [
    { name: 'House lights', keywords: ['dim house', 'house lights'], when: 'both', color: 'amber' },
    { name: 'Keys solo', keywords: ['solo'], when: 'next', color: 'blue' },
    { name: 'Scripture', keywords: ['colossians'], when: 'both', color: 'purple', sources: ['description'] },
    { name: 'Pastor long', keywords: ['running', 'long'], color: 'red', sources: ['chat'], channels: ['All Crew'] },
    { name: 'Camera standby', keywords: ['standby camera', 'camera one'], color: 'yellow', sources: ['prodcom'], channels: ['Director'] },
  ];
  const tm = (team, list) => ({ name: team, members: list.map(([position, name, status = 'C']) => ({ position, name, status })) });
  publish('pco', {
    ok: true,
    plan: { id: 'demo', title: 'Rooted', series: 'Colossians', dates: today.toDateString(), serviceType: 'Sunday Morning' },
    serviceTimes: [{ name: '', startsAt: soon.toISOString(), type: 'service' }],
    planTimes: [
      { name: 'Band Rehearsal', type: 'rehearsal', startsAt: new Date(soon - 150 * 60e3).toISOString(), endsAt: new Date(soon - 75 * 60e3).toISOString() },
      { name: 'Run-through', type: 'rehearsal', startsAt: new Date(soon - 30 * 60e3).toISOString(), endsAt: new Date(soon - 5 * 60e3).toISOString() },
      { name: '', type: 'service', startsAt: soon.toISOString(), endsAt: new Date(soon.getTime() + 75 * 60e3).toISOString() },
      { name: '', type: 'service', startsAt: new Date(soon.getTime() + 120 * 60e3).toISOString(), endsAt: new Date(soon.getTime() + 195 * 60e3).toISOString() },
    ],
    items: demoItems,
    teams: [
      tm('Band', [['Worship Leader', 'Hannah Lee'], ['Acoustic Guitar', 'Chris Patel'], ['Electric Guitar', 'Jordan Reyes'],
                  ['Keys', 'Megan Brooks'], ['Bass', 'Tyler Nguyen', 'U'], ['Drums', 'Sam Carter'], ['Vocals', 'Ashley Kim']]),
      tm('Audio', [['Front of House', 'Dave Wilson'], ['Monitors', 'Kyle Grant'], ['Stage Hand', 'Owen Hart']]),
      tm('Lighting', [['Lighting Director', 'Marcus Hall'], ['Spot Op', 'Mia Turner']]),
      tm('Media', [['ProPresenter', 'Emily Clark'], ['Lyrics', 'Zoe Bennett', 'U']]),
      tm('Video', [['Director', 'Rachel Adams'], ['Camera 1', 'Noah Price'], ['Camera 2', 'Ella Rivera'],
                   ['Camera 3', 'Ben Ortiz', 'U'], ['Jib', 'Caleb Reed'], ['Graphics', 'Ava Collins'], ['Livestream', 'Liam Foster']]),
      tm('Hospitality', [['Greeter', 'Linda Moore'], ['Greeter', 'Tom Baker', 'U'], ['Coffee', 'Grace Young']]),
    ],
    mics: [
      { label: 'HH 1', name: 'Hannah Lee' }, { label: 'HH 2', name: 'Ashley Kim' }, { label: 'HH 3', name: 'Sarah (Host)' },
      { label: 'Headset 1', name: 'Pastor James' }, { label: 'Lav 1', name: 'Mike (Prayer)' }, { label: 'Spare', name: '—' },
    ],
    hideTeam: '',
    planNotes: [
      { category: 'Cameras', content: 'Baptisms today after the message: Cam 2 moves to the baptistry during Response.\nJib battery swap during announcements.\nLivestream starts at 8:55.' },
      { category: 'Audio', content: 'Baptistry lav (Lav 2) for the baptisms.\nWalk-in playlist at 30% until 8:58.' },
      { category: 'Lighting', content: 'Baptistry spot on at the end of the message.' },
      { category: 'Media', content: 'Baptism testimony videos are cued in order: Emma, then Josh.' },
    ],
  });
  let n = 7;
  const step = () => {
    publish('live', { currentItemId: String(n) });
    do { n = n >= 16 ? 4 : n + 1; } while (demoItems[n - 1].type === 'header');
  };
  // Demo Shure receivers
  const demoShure = () => {
    const wob = k => Math.round(Math.sin(Date.now() / 4000 + k) * 4);
    const ch = (id, name, bars, mins, dbm, on = true) => ({ id, host: '192.168.1.50', channel: 1, model: 'QLXD4', name,
      online: true, txOn: on, battBars: on ? bars : null, battMinutes: on ? mins : null, battCharge: null,
      battType: on ? 'LION' : '', rfDbm: on ? dbm : null, rfBars: on ? rfBars(dbm) : 0 });
    publish('shure', { receivers: [{ host: '192.168.1.50', connected: true, model: 'QLXD4' }], channels: [
      ch('a', 'HH 1', 5, 412, -55 + wob(1)), ch('b', 'HH 2', 3, 190, -68 + wob(2)), ch('c', 'HH 3', 1, 24, -74 + wob(3)),
      ch('d', 'Headset 1', 4, 305, -62 + wob(4)), ch('e', 'Lav 1', 2, 96, -83 + wob(5)), ch('f', 'HH 4', 0, 0, 0, false),
    ] });
  };
  demoShure(); setInterval(demoShure, 3000);

  // Demo SPL: synthetic "music" noise through the real meter, with 20 minutes of made-up history
  {
    splCfg.enabled = true;
    for (const x of splInputs) if (x.calibration === 0) x.calibration = 118;
    const demoTwo = !(userCfg.spl && userCfg.spl.inputs);
    if (demoTwo) {
      splInputs[0].name = 'FOH';
      splInputs.push({ id: 'stage', name: 'Stage', device: '', channel: 2, calibration: 112,
                       meter: new SPL.SplMeter(), state: { ok: true, error: '' } });
    }
    if (!userCfg.spl || !userCfg.spl.boxes) {
      splBoxes.splice(0, splBoxes.length,
        { type: 'fast', weighting: 'A', minutes: 1, limit: 100 }, { type: 'slow', weighting: 'C', minutes: 1, limit: 105 },
        { type: 'leq', weighting: 'A', minutes: 1, limit: 98 }, { type: 'leq', weighting: 'A', minutes: 15, limit: 96 },
        { type: 'fast', weighting: 'A', minutes: 1, limit: 95, input: 'stage' }, { type: 'peak', weighting: 'C', minutes: 1, limit: 125, input: 'stage' });
    }
    const lvl = t => -31 + 6 * Math.sin(t / 23) + 3 * Math.sin(t / 7.3) + (Math.sin(t / 61) > 0.85 ? 5 : 0);
    for (let s = 1200; s > 0; s--) {
      const e = Math.pow(10, lvl(-s) / 10);
      splMeter.pushBin('A', e, e * 1.6, Math.sqrt(e) * 4); splMeter.pushBin('C', e * 1.5, e * 2.2, Math.sqrt(e * 1.5) * 4);
      splMeter.pushBin('Z', e * 1.7, e * 2.4, Math.sqrt(e * 1.7) * 4);
    }
    const chunk = new Float32Array(SPL.FS / 10);
    let t = 0, b0 = 0, b1 = 0, b2 = 0;
    setInterval(() => {
      t += 0.1;
      const amp = Math.pow(10, lvl(t) / 20) * 2.2;
      for (let i = 0; i < chunk.length; i++) {        // roughly pink noise
        const w = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527;
        chunk[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.1848) * amp * 0.25));
      }
      splMeter.process(chunk);
      if (splInputs[1]) splInputs[1].meter.process(chunk.map(v => v * 0.6));
    }, 100);
    for (const x of splInputs) x.state.ok = true;   // every demo input gets sample sound
    setInterval(splPublish, 200);
  }

  // Demo ProdCom transcript
  if (pc.enabled !== false || DEMO) {
    pc.enabled = true;
    pcState.connected = true;
    pcState.channels = [{ id: 'd', name: 'Director', color: '#FF6B35' }, { id: 'a', name: 'Audio', color: '#4EA1FF' },
                        { id: 'l', name: 'Lights', color: '#C77DFF' }, { id: 's', name: 'Stage', color: '#34D17A' }];
    pcState.keywords = [{ text: 'standby', shouldHighlight: true, highlightColor: '#FFD60A' },
                        { text: 'go', shouldHighlight: true, highlightColor: '#34D17A' }];
    const lines = [['d', 'Standby camera two, wide shot on the band'], ['a', 'Pastor\'s headset is hot, HH 3 is muted'],
      ['l', 'Lights standby for the worship wash'], ['d', 'Camera two go'], ['s', 'Hannah needs a little more vocal in her wedge'],
      ['a', 'Copy, bumping her mix'], ['d', 'Standby lyrics, chorus is next'], ['l', 'Lights go'],
      ['s', 'Pastor is in the green room, two minutes out'], ['d', 'Camera one, get ready on the pulpit']];
    let k = 0;
    const say = () => {
      const [ch, text] = lines[k++ % lines.length];
      const id = 'demo-' + k, date = new Date().toISOString();
      pcUpsert({ id, channelId: ch, text: text.split(' ').slice(0, 3).join(' '), inProgress: true, source: 'audio', date });
      pcPublishSoon();
      setTimeout(() => { pcUpsert({ id, channelId: ch, text, inProgress: false, source: 'audio', date }); pcPublishSoon(); }, 1200);
    };
    for (let i = 0; i < 6; i++) say();
    setInterval(say, 3500);
  }

  // Demo: no live session for the first 30 seconds, then Live "starts"
  publish('live', { currentItemId: null });
  setTimeout(() => { step(); setInterval(step, 15000); }, 30000);
}

// ---------------------------------------------------------------- HTTP server
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
               '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

// ---------------------------------------------------------------- keyword alerts
// "m:ss", "h:mm:ss" or plain seconds -> seconds
const clockSecs = v => { if (typeof v === 'number') return v; const p = String(v || '').trim().split(':').map(Number); if (!p.length || p.some(isNaN)) return null; return p.reduce((t, x) => t * 60 + x, 0); };
function keywordAlerts() {
  const list = Array.isArray(cfg.keywordAlerts) ? cfg.keywordAlerts : [];
  return list.map(a => ({
    name: String(a.name || '').trim(),
    // what sets it off: keywords (notes, descriptions, chat, transcript), a ProPresenter timer reaching a time, or a cue
    // button the producer presses (like a theatre cue light)
    // ("chat": an urgent chat message, or the Alert button, on the alert's channels)
    trigger: ['keyword', 'timer', 'cue', 'chat'].includes(a.trigger) ? a.trigger : 'keyword',
    timer: String(a.timer || '').trim(),
    timerAt: clockSecs(a.timerAt) ?? 0,     // countdown: at or below this; elapsed timer: at or above
    // cue: "go" = one tap puts it up, the next takes it down; "standby" = standby first (flashing, crew acknowledge),
    // then GO (solid, clears itself after cueGoSeconds), like a theatre cue light
    cueMode: a.cueMode === 'standby' ? 'standby' : 'go',
    standbyColor: String(a.standbyColor || '').trim(), goColor: String(a.goColor || '').trim(),   // two-step cue: a color for each step
    keywords: nameList(a.keywords).map(k => String(k).trim()).filter(Boolean),
    when: ['now', 'next', 'both'].includes(a.when) ? a.when : 'both',
    color: String(a.color || 'red'),
    categories: nameList(a.categories).map(k => String(k).trim()).filter(Boolean),
    // where to look: item notes, item descriptions, chat messages (older alerts: notes only)
    sources: (() => { const s = nameList(a.sources).map(x => String(x).toLowerCase()).filter(x => ['notes', 'description', 'chat', 'prodcom'].includes(x)); return s.length ? s : ['notes']; })(),
    // chat / ProdCom channels to watch ([] = all); "chatChannels" is the older name
    channels: [...new Set([...nameList(a.channels), ...nameList(a.chatChannels)].map(k => String(k).trim()).filter(Boolean))],
    // with campuses: watch this campus ("here"), the main campus's delayed feed ("main"), or "both"
    from: ['here', 'main', 'both'].includes(a.from) ? a.from : 'here',
    // optional: also show this on ProPresenter's stage display while the alert is on ({alert} {item} {text})
    stageMessage: String(a.stageMessage || '').trim().slice(0, 300),
    // optional: switch the stage display to this layout (by name) while the alert is on; stageScreen '' = every stage screen
    stageLayout: String(a.stageLayout || '').trim(), stageScreen: String(a.stageScreen || '').trim(),
  })).filter(a => a.name && (a.trigger === 'cue' || a.trigger === 'chat' || (a.trigger === 'timer' ? !!a.timer : a.keywords.length)));
}

// ---------------------------------------------------------------- alerts -> ProPresenter stage message
// The TVs work out their own alerts; this does the same on the server for alerts that have a stage
// message, so each campus's ProPresenter gets it once (not once per TV). It only clears a stage message
// it showed itself, and only if nobody has changed it since.
const akey = s => String(s == null ? '' : s).trim().toLowerCase().replace(/[\s\-_.,:;'"’()\/&]+/g, '');
const fmtClock = sec => { const neg = sec < 0, x = Math.abs(Math.round(sec)), h = Math.floor(x / 3600), m = Math.floor(x % 3600 / 60), r = x % 60;
  return (neg ? '−' : '') + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0'); };
function alertHits(a) {
  // A ProPresenter timer that reached the time (while it runs); it stays up until the timer is stopped or reset
  if (a.trigger === 'timer') {
    const t = ppTimersAll.find(x => x.name.trim().toLowerCase() === a.timer.toLowerCase());
    if (!t || t.seconds == null || !(t.state === 'running' || t.state === 'overrunning')) return null;
    const reached = t.type === 'elapsed' ? t.seconds >= a.timerAt : t.seconds <= a.timerAt;
    if (!reached) return null;
    const label = t.type === 'elapsed' ? fmtClock(t.seconds) : t.seconds < 0 ? fmtClock(-t.seconds) + ' over' : fmtClock(t.seconds) + ' left';
    return { rank: 0, item: t.name, text: label, key: 'timer' + t.id, kind: 'timer', sub: `${t.name} · ${label}` };
  }
  // A cue button the producer pressed (Controls → Cues); up until they press it again
  if (a.trigger === 'cue') {
    const c = cues[a.name];
    if (!c) return null;
    const ph = c.phase === 'standby' ? 'STANDBY' : c.phase === 'go' ? 'GO' : '';
    return { rank: 0, item: ph, text: `from ${c.by}`, key: 'cue' + c.at, kind: 'cue', phase: c.phase,
             sub: ph ? `from ${c.by}` : `Cue · from ${c.by}` };   // (the banner already says STANDBY / GO in big)
  }
  // An urgent chat message (or the Alert button) on the alert's channels, for keywordChatSeconds
  if (a.trigger === 'chat') {
    const since = Date.now() - (Number(cfg.keywordChatSeconds) || 30) * 1000, ch = a.channels.map(akey), msgs = (latest.chat && latest.chat.messages) || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]; if (m.at < since) break;
      if (m.urgent && (!ch.length || ch.includes(akey(m.channel)))) return { rank: 1, item: m.name, text: m.text, key: 'chat' + m.id };
    }
    return null;
  }
  const has = t => KW.hasAny(t, a.keywords);   // whole words; "sound*" for words starting with sound
  const cats = a.categories.map(akey), chans = a.channels.map(akey);
  const noteHit = it => {
    if (!it) return false;
    if (a.sources.includes('notes') && it.notes && has(it.notes.filter(n => !cats.length || cats.includes(akey(n.category))).map(n => n.content).join('\n'))) return true;
    return a.sources.includes('description') && has(it.details || it.description);
  };
  const sets = [];
  const remote = !!(LINK && hubCampus && thisCampus && hubCampus.id !== thisCampus.id);
  if (a.from !== 'main' || !remote) sets.push({ items: (latest.pco && latest.pco.items) || [], cur: latest.live && latest.live.currentItemId, pc: latest.prodcom, lag: 0, where: '' });
  if (a.from !== 'here' && remote) sets.push({ items: (main.pco && main.pco.items) || [], cur: main.live && main.live.currentItemId, pc: main.prodcom, lag: follow.delaySeconds * 1000, where: hubCampus.name });
  const windowMs = (Number(cfg.keywordChatSeconds) || 30) * 1000;
  for (const S of sets) {
    const list = S.items, ci = list.findIndex(x => x.id === S.cur);
    let ni = -1;
    if (ci >= 0) for (let i = ci + 1; i < list.length; i++) if (list[i].type !== 'header') { ni = i; break; }
    if (ci >= 0 && a.when !== 'next' && noteHit(list[ci])) return { rank: 0, item: list[ci].title, text: '', key: 'now' + list[ci].id + S.where };
    if (ci >= 0 && a.when !== 'now' && ni >= 0 && noteHit(list[ni])) return { rank: 2, item: list[ni].title, text: '', key: 'next' + list[ni].id + S.where };
  }
  if (a.sources.includes('chat') && latest.chat && latest.chat.messages) {
    const since = Date.now() - windowMs;
    for (let i = latest.chat.messages.length - 1; i >= 0; i--) {
      const m = latest.chat.messages[i];
      if (m.at < since) break;
      if (chans.length && !chans.includes(akey(m.channel))) continue;
      if (has(m.text)) return { rank: 1, item: '', text: m.text, key: 'chat' + m.id };
    }
  }
  if (a.sources.includes('prodcom')) for (const S of sets) {
    const es = (S.pc && S.pc.entries) || [], since = Date.now() - S.lag - windowMs;
    for (let i = es.length - 1; i >= 0; i--) {
      const e = es[i], at = Date.parse(e.date);
      if (e.inProgress) continue;
      if (!isNaN(at) && at < since) break;
      if (chans.length && !chans.includes(akey(e.channel)) && !chans.includes(akey(e.channelId))) continue;
      if (has(e.text)) return { rank: 1, item: '', text: e.text, key: 'pc' + e.id + S.where };
    }
  }
  return null;
}
// When each item alert first came up, and which alerts someone dismissed, for every screen (and the stage
// display) to go by: an item alert ends keywordItemSeconds after it came up, or when dismissed.
// Keys: the alert's name + "|" + the hit's key; a key is forgotten once that hit is over.
// dismissed[key] = { all, pages: [...] }: Dismiss clears an alert only on the page it was clicked on, unless
// that page has alertDismissAll (the producer's, by default): then on every page and the stage display.
const alertState = { seen: {}, dismissed: {}, active: [] };
// Cues the producer has put up (Controls → Cues): name -> { at, by }
const cues = {};
function cueAction(a) {
  const al = keywordAlerts().find(x => x.trigger === 'cue' && x.name === a.name);
  if (!al) throw new Error('No cue called that');
  const by = String(a.page || 'the producer').slice(0, 60), cur = cues[al.name];
  // Each tap moves the cue on: off -> (standby ->) GO / on -> off. a.to picks a step directly.
  const steps = al.cueMode === 'standby' ? ['off', 'standby', 'go'] : ['off', 'on'];
  const now = cur ? cur.phase : 'off';
  const to = steps.includes(a.to) ? a.to : steps[(steps.indexOf(now) + 1) % steps.length];
  if (to === 'off') delete cues[al.name];
  else cues[al.name] = { at: Date.now(), by, phase: to,
                         until: to === 'go' ? Date.now() + (Number(cfg.cueGoSeconds) || 10) * 1000
                              : to === 'on' && Number(cfg.cueOnSeconds) > 0 ? Date.now() + Number(cfg.cueOnSeconds) * 1000 : 0 };
  console.log(`Cue "${al.name}": ${to.toUpperCase()} (${by})`);
  alertTrack(); alertStageTick();
  return `${al.name}: ${to === 'off' ? 'cleared' : to === 'on' ? 'on' : to.toUpperCase()}`;
}
let alertStateSig = '';
const alertKey = (a, h) => a.name + '|' + h.key;
function alertBlocked(a, h) {
  const k = alertKey(a, h);
  if (alertState.dismissed[k] && alertState.dismissed[k].all) return true;
  if (h.kind === 'timer') { const ts = Number(cfg.keywordTimerSeconds) || 0; return ts > 0 && alertState.seen[k] && Date.now() - alertState.seen[k] > ts * 1000; }
  if (h.kind) return false;   // cues and chat end on their own
  const secs = Number(cfg.keywordItemSeconds) || 0;
  return (h.rank === 0 || h.rank === 2) && secs > 0 && alertState.seen[k] && Date.now() - alertState.seen[k] > secs * 1000;
}
function alertTrack() {
  const now = Date.now(), live = new Set(), active = [];
  for (const a of keywordAlerts()) {
    const h = alertHits(a); if (!h) continue;
    const k = alertKey(a, h); live.add(k);
    if ((h.kind === 'timer' || (!h.kind && (h.rank === 0 || h.rank === 2))) && !alertState.seen[k]) alertState.seen[k] = now;
    // timer and cue alerts: the screens show these as the server says (a timer alert past its time limit drops off)
    const ts = Number(cfg.keywordTimerSeconds) || 0;
    const timerExpired = h.kind === 'timer' && ts > 0 && now - alertState.seen[k] > ts * 1000;
    if (h.kind && !timerExpired) active.push({ name: a.name, key: h.key, kind: h.kind, sub: h.sub, phase: h.phase || null });
  }
  alertState.active = active;
  for (const m of [alertState.seen, alertState.dismissed]) for (const k of Object.keys(m)) if (!live.has(k)) delete m[k];
  for (const n of Object.keys(cues)) if (cues[n].until && now > cues[n].until) delete cues[n];
  const sig = JSON.stringify(alertState);
  if (sig !== alertStateSig) { alertStateSig = sig; publish('alertState', { ...alertState, itemSeconds: Number(cfg.keywordItemSeconds) || 0 }); }
}
setInterval(alertTrack, 1000);
async function handleAlertDismiss(req, res, url) {
  if (url.pathname !== '/api/alerts/dismiss') return false;
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (req.method !== 'POST' || req.headers['x-dashboard-control'] !== '1') { json(400, { error: 'Bad request' }); return true; }
  let b = ''; for await (const d of req) { b += d; if (b.length > 20000) break; }
  let body = {}; try { body = JSON.parse(b || '{}'); } catch { /* ignore */ }
  const keys = Array.isArray(body.keys) ? body.keys : [];
  const name = String(body.page || '').toLowerCase(), page = VIEWS[VIEW_ALIASES[name] || name] ? (VIEW_ALIASES[name] || name) : 'worship';
  const all = !!VIEWS[page].alertDismissAll;
  for (const k of keys.slice(0, 50)) {
    if (typeof k !== 'string' || k.length > 500) continue;
    const d = alertState.dismissed[k] || (alertState.dismissed[k] = { all: false, pages: [] });
    if (all) d.all = true; else if (!d.pages.includes(page)) d.pages.push(page);
  }
  console.log(`Alert dismissed ${all ? 'on every page' : 'on the ' + page + ' page'} (${(VIEWS[page].title || page)}): ${keys.map(k => String(k).split('|')[0]).join(', ')}`);
  alertTrack(); alertStageTick();
  json(200, { ok: true });
  return true;
}
let stageOwned = null;    // { text } the stage message an alert put up
let layoutOwned = null;   // { key, layoutId, restore: [{ screen, layout }] } stage layouts an alert switched
async function ppReq(method, p, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetchWithTimeout(ppBase + p, opts, 3000);
  if (!r.ok) throw new Error(`ProPresenter answered HTTP ${r.status} (${method} ${p})`);
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
}
const setStage = text => text ? ppReq('PUT', '/v1/stage/message', text) : ppReq('DELETE', '/v1/stage/message');
async function stageScreensNow() {
  const map = await ppReq('GET', '/v1/stage/layout_map');
  return (Array.isArray(map) ? map : []).map(x => ({ id: x.screen && x.screen.uuid, name: (x.screen && x.screen.name) || '', layout: x.layout && x.layout.uuid })).filter(x => x.id);
}
async function switchLayout(a) {
  const layouts = await ppReq('GET', '/v1/stage/layouts');
  const target = (Array.isArray(layouts) ? layouts : []).find(l => l.id && akey(l.id.name) === akey(a.stageLayout));
  if (!target) throw new Error(`no stage layout called "${a.stageLayout}" in ProPresenter`);
  const screens = (await stageScreensNow()).filter(x => !a.stageScreen || akey(x.name) === akey(a.stageScreen));
  if (!screens.length) throw new Error(a.stageScreen ? `no stage screen called "${a.stageScreen}"` : 'no stage screens set up in ProPresenter');
  const restore = layoutOwned ? layoutOwned.restore : [];
  for (const sc of screens) {
    if (!restore.some(r => r.screen === sc.id)) restore.push({ screen: sc.id, layout: sc.layout });   // what to go back to
    if (sc.layout !== target.id.uuid) await ppReq('GET', `/v1/stage/screen/${sc.id}/layout/${target.id.uuid}`);
  }
  return { layoutId: target.id.uuid, restore };
}
async function restoreLayouts() {
  if (!layoutOwned) return;
  const now = await stageScreensNow();
  for (const r of layoutOwned.restore) {
    const sc = now.find(x => x.id === r.screen);
    // put it back only if it still shows the alert's layout (someone may have changed it since)
    if (sc && r.layout && sc.layout === layoutOwned.layoutId && r.layout !== layoutOwned.layoutId) await ppReq('GET', `/v1/stage/screen/${r.screen}/layout/${r.layout}`);
  }
  layoutOwned = null;
}
let stageBusy = false;
async function alertStageTick() {
  if (stageBusy || DEMO || !ppWasUp) return;
  const withStage = keywordAlerts().filter(a => a.stageMessage || a.stageLayout);
  if (!withStage.length && !stageOwned && !layoutOwned) return;
  stageBusy = true;
  try {
    // The alert to show: one on the NOW item first, then chat / transcript, then NEXT (like the banner)
    let lead = null;
    for (const a of withStage) {
      const h = alertHits(a);
      if (h && !alertBlocked(a, h) && (!lead || h.rank < lead.h.rank)) lead = { a, h };
    }
    // Stage message
    const msgLead = lead && lead.a.stageMessage ? lead : null;
    if (msgLead) {
      const text = msgLead.a.stageMessage.replace(/\{alert\}/gi, msgLead.a.name).replace(/\{item\}/gi, msgLead.h.item).replace(/\{text\}/gi, msgLead.h.text)
        .replace(/\s+/g, ' ').trim().slice(0, 300);
      if (text && (!stageOwned || stageOwned.text !== text)) {
        await setStage(text);
        if (!stageOwned || stageOwned.name !== msgLead.a.name) console.log(`Alert "${msgLead.a.name}": stage message "${text}"`);   // (a timer alert's text changes every second)
        stageOwned = { text, name: msgLead.a.name };
      }
    } else if (stageOwned) {
      if (String((latest.pp && latest.pp.stageMessage) || '').trim() === stageOwned.text) { await setStage(''); console.log('Alert ended: stage message cleared'); }
      stageOwned = null;
    }
    // Stage layout
    const layLead = lead && lead.a.stageLayout ? lead : null;
    const want = layLead ? akey(layLead.a.stageLayout) + '|' + akey(layLead.a.stageScreen) : null;
    if (want && (!layoutOwned || layoutOwned.key !== want)) {
      const r = await switchLayout(layLead.a);
      layoutOwned = { key: want, ...r };
      console.log(`Alert "${layLead.a.name}": stage layout "${layLead.a.stageLayout}"${layLead.a.stageScreen ? ' on ' + layLead.a.stageScreen : ''}`);
    } else if (!want && layoutOwned) {
      await restoreLayouts();
      console.log('Alert ended: stage layouts put back (where nobody changed them)');
    }
  } catch (e) {
    console.warn('Alert stage display: ' + e.message);
    if (/no stage (layout|screen)/.test(e.message)) layoutOwned = { key: lead ? akey(lead.a.stageLayout) + '|' + akey(lead.a.stageScreen) : 'x', layoutId: null, restore: [] };   // don't retry every second
  } finally { stageBusy = false; }
}
setInterval(alertStageTick, 1000);

// ---------------------------------------------------------------- settings page
function serveFile(res, rel) {
  fs.readFile(path.join(ROOT, 'public', rel), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
function parseAudioDevices(out) {
  const list = [];
  if (process.platform === 'darwin') {
    let inAudio = false;
    for (const line of out.split('\n')) {
      if (/AVFoundation audio devices/i.test(line)) { inAudio = true; continue; }
      if (/AVFoundation video devices/i.test(line)) { inAudio = false; continue; }
      const m = inAudio && line.match(/\]\s*\[(\d+)\]\s*(.+)$/);
      if (m) list.push({ value: m[1], label: `${m[2].trim()} (device ${m[1]})` });
    }
  } else if (process.platform === 'win32') {
    for (const line of out.split('\n')) {
      const m = line.match(/"([^"]+)"\s*\(audio\)/);
      if (m) list.push({ value: m[1], label: m[1] });
    }
  } else {
    for (const line of out.split('\n')) {
      const m = line.match(/^\s*\*?\s*(\S+)\s+\[(.+)\]\s*$/);
      if (m) list.push({ value: m[1], label: `${m[2]} (${m[1]})` });
    }
  }
  return list;
}
// ---------------------------------------------------------------- crew chat
if (DEMO) {
  cfg.chat = { ...cfg.chat, enabled: true,
    channels: (userCfg.chat && userCfg.chat.channels) || [{ name: 'All Crew', color: 'blue' }, { name: 'Audio', color: 'green' },
                                                          { name: 'Video', color: 'purple' }, { name: 'Lighting', color: 'amber' }],
    positions: (userCfg.chat && userCfg.chat.positions) || ['Producer', 'FOH', 'Monitors', 'Director', 'Camera 1', 'Lighting', 'ProPresenter'] };
}
const chat = require('./chat')({ root: ROOT, cfg, publish, campusName: thisCampus ? thisCampus.name : '',
  onShared: m => { if (linkHub) linkHub.shareChat(m); else if (linkAgent) linkAgent.sendChat(m); } });
if (DEMO) {
  const say = [['All Crew', 'Rachel', 'Producer', 'Two minutes to walk-in. Everyone in position?'],
    ['Audio', 'Dave', 'FOH', 'Hannah, your wedge is up 3 dB'], ['Video', 'Rachel', 'Director', 'Cam 3, hold tight on the keys solo'],
    ['Lighting', 'Marcus', 'Lighting', 'Haze is warming up'], ['All Crew', 'Rachel', 'Producer', 'Pastor is running 5 minutes long'],
    ['Audio', 'Kyle', 'Monitors', 'Drum fill is too hot, pulling it back'], ['Video', 'Noah', 'Camera 1', 'Need a battery swap after this song']];
  let k = 0;
  const post = urgent => { const [channel, name, position, text] = say[k++ % say.length];
    chat.add({ id: 'd' + Date.now() + k, at: Date.now(), channel, name, position, text, urgent: !!urgent }); };
  for (let i = 0; i < 5; i++) post(i === 4);
  setInterval(() => post(false), 20000);
  for (const n of ['producer', 'sound']) if (VIEWS[n] && !(userCfg.views && userCfg.views[n] && 'chat' in userCfg.views[n]))
    VIEWS[n].chat = n === 'producer' ? 'panel' : 'strip';
  if (VIEWS.sound && !(userCfg.views && userCfg.views.sound && userCfg.views.sound.chatChannels)) VIEWS.sound.chatChannels = ['All Crew', 'Audio'];
}

// ---------------------------------------------------------------- campus link
const Link = require('./link');
// Audio between campuses: this campus's sends, sources from the other campuses, and outputs here
const Audio = require('./audio');
const audioCfg = cfg.audio || {};
const audioX = new Audio.AudioExchange({ campusId: thisCampus ? thisCampus.id : 'here', campusName: thisCampus ? thisCampus.name : '',
  ffmpegPath: (cfg.spl && cfg.spl.ffmpegPath) || 'ffmpeg', log: m => console.log(m) });
let outputDevCache = null, outputDevAt = 0;
async function outputDevices() {
  if (!outputDevCache || Date.now() - outputDevAt > 5 * 60e3) { outputDevCache = await Audio.listOutputDevices((cfg.spl && cfg.spl.ffmpegPath) || 'ffmpeg'); outputDevAt = Date.now(); }
  return outputDevCache;
}
// ---------------------------------------------------------------- intercom
// Every campus's audio sends, by source id: "<campus>.<send>" -> "Campus A: Talkback"
function sendNames() {
  const m = new Map();
  for (const c of campusList) for (const x of ((c.audio && c.audio.sends) || []).filter(x => x && x.name))
    m.set(`${c.id}.${Audio.slug(x.id || x.name)}`, `${c.name}: ${x.name}`);
  // one campus: this computer's inputs are "here.<input>"
  if (!thisCampus) for (const x of (audioCfg.sends || []).filter(x => x && x.name)) m.set(`here.${Audio.slug(x.id || x.name)}`, x.name);
  return m;
}
const intercom = require('./intercom').createIntercom({
  cfg: cfg.intercom, audio: audioX, campusId: thisCampus ? thisCampus.id : 'here', campusName: thisCampus ? thisCampus.name : '',
  otherCampuses: thisCampus ? campusList.filter(c => c.id !== thisCampus.id).map(c => ({ id: c.id, name: c.name })) : [],
  httpsPort: () => (cfg.https && cfg.https.enabled ? Number(cfg.https.port) || 8443 : null),
  // audio sends fed into intercom channels at this campus (Settings → Audio between campuses → Into the intercom)
  injectors: (Array.isArray(audioCfg.toIntercom) ? audioCfg.toIntercom : []).filter(x => x && x.source && x.channel)
    .map(x => ({ ...x, label: sendNames().get(x.source) || x.source })),
  log: m => console.log(m),
});

function startAudio() {
  const sends = audioX.startSends(audioCfg.sends);
  // An output playing an intercom channel ("ic:<channel>"): the channel's mix, without audio fed in from
  // hardware (so a hardware intercom wired both ways doesn't hear itself), into the audio exchange
  for (const o of (audioCfg.outputs || []).filter(x => x && /^ic:/.test(String(x.source || '')))) {
    const name = String(o.source).slice(3), id = 'ic:' + name;
    if (audioX.sources.has(id)) continue;
    audioX.source(id, { name: `Intercom: ${name}`, campus: thisCampus ? thisCampus.name : '', local: true });
    const ok = intercom.subscribeChannel(name, frame => {
      const out = Buffer.allocUnsafe(frame.length * 4);
      for (let i = 0; i < frame.length; i++) { out.writeInt16LE(frame[i], i * 4); out.writeInt16LE(frame[i], i * 4 + 2); }
      audioX.ingest(id, {}, out);
    }, { leaveOutInjected: true });
    if (!ok) console.warn(`Audio: no intercom channel called "${name}"`);
  }
  audioX.startOutputs(audioCfg.outputs);
  if (sends.length || (audioCfg.outputs || []).length) console.log(`Audio: sending ${sends.length}, playing ${(audioCfg.outputs || []).length}`);
  if (LINK && linkAgent) {
    // Sources from other campuses that this campus plays or transcribes
    const own = (thisCampus ? thisCampus.id : '') + '.';
    const wanted = new Set([...(audioCfg.outputs || []).map(o => o && o.source).filter(x => x && !/^ic:/.test(x)),
      ...(audioCfg.toIntercom || []).map(x => x && x.source),
      ...((commsCfg.enabled && commsCfg.channels) || []).map(c => c && /^net:/.test(String(c.device || '')) ? String(c.device).slice(4) : null)]
      .filter(x => x && !x.startsWith(own)));
    // plus the intercom's campus-shared channels (this campus's talkers out; the other campuses' in)
    linkAgent.startAudio({ sends: [...sends.map(id => ({ id, name: audioX.source(id).name })), ...intercom.sendIds()],
                           fetch: [...wanted, ...intercom.fetchIds()] });
  }
}
const linkHub = LINK ? null : Link.createHub({
  audio: audioX,
  readUserCfg: () => readConfig(fs.readFileSync(cfgPath, 'utf8')),
  sharedChat: () => chat.sharedRecent(),
  // A shared-channel message from another campus: keep it here and pass it on to every campus
  onCampusChat: (m, campus) => {
    if (!m || !chat.isShared(m.channel)) return false;
    const msg = { ...m, campus: m.campus || campus.name || campus.id };
    if (chat.addExternal(msg)) linkHub.shareChat(msg);
    return true;
  },
});
if (linkHub && thisCampus) {
  feedSink = linkHub.record;
  const histFile = path.join(ROOT, 'feed-history.json');
  linkHub.loadHistory(histFile);
  process.on('exit', () => linkHub.saveHistory(histFile));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
}

// ---------------------------------------------------------------- main campus feed (at the other campuses)
// The main campus's clocks, Live item and ProdCom arrive here and are shown after this campus's delay.
// "order": "own" = this campus runs its own plan and Services Live (default); "main" = follow the main
// campus's order of service and Live item (delayed). If the feed drops, it goes back to its own.
const hubCampus = LINK ? campusList.find(c => c.id === cfg.hubCampus) || null : null;
const followCfg = (thisCampus && thisCampus.follow) || {};
const follow = {
  order: (LINK && ['own', 'main'].includes(LINK.order)) ? LINK.order : followCfg.order === 'main' ? 'main' : 'own',
  orderFromHub: followCfg.order === 'main' ? 'main' : 'own',
  hubDelaySeconds: Math.max(0, Math.min(900, Number(followCfg.delaySeconds ?? 300) || 0)),
};
// The campus can nudge its delay live (+/– on a page, or its Settings page); that stays until reset
follow.delaySeconds = LINK && typeof LINK.delaySeconds === 'number' ? Math.max(0, Math.min(900, LINK.delaySeconds)) : follow.hubDelaySeconds;
function changeDelay(j) {
  if (j.reset) setDelay(0, true);
  else if (Number.isFinite(Number(j.delta)) && Math.abs(Number(j.delta)) <= 600) setDelay(follow.delaySeconds + Number(j.delta), false);
  else if (Number.isFinite(Number(j.seconds))) setDelay(Number(j.seconds), false);
}
function setDelay(seconds, reset) {
  follow.delaySeconds = reset ? follow.hubDelaySeconds : Math.max(0, Math.min(900, Math.round(seconds)));
  if (reset) delete LINK.delaySeconds; else LINK.delaySeconds = follow.delaySeconds;
  try {   // remember it in this computer's own config.json (the hub's settings never change it)
    const u = readConfig(fs.readFileSync(cfgPath, 'utf8'));
    u.link = { ...(u.link || {}) };
    if (reset) delete u.link.delaySeconds; else u.link.delaySeconds = follow.delaySeconds;
    fs.writeFileSync(cfgPath + '.tmp', JSON.stringify(u, null, 2) + '\n'); fs.renameSync(cfgPath + '.tmp', cfgPath);
  } catch (e) { console.warn('Could not save the delay: ' + e.message); }
  if (linkAgent) linkAgent.rewind();
  console.log(`Main campus delay: ${follow.delaySeconds} s${reset ? ' (main campus setting)' : ''}`);
  mainStatus();
}
const main = { pp: null, live: null, pco: null, prodcom: null, connected: false, lastRecv: 0, lostAt: 0 };
const FALLBACK_AFTER_MS = 30e3;   // a short blip in the link doesn't flip the order of service back and forth
function mainStatus() {
  publish('mainstatus', { name: hubCampus ? hubCampus.name : 'Main campus', delaySeconds: follow.delaySeconds,
    hubDelaySeconds: follow.hubDelaySeconds, delayChanged: follow.delaySeconds !== follow.hubDelaySeconds,
    connected: main.connected, following: followOn, order: follow.order, hasData: !!(main.pp || main.live) });
}
function followedPco() {
  const o = ownLatest.pco && ownLatest.pco.ok ? ownLatest.pco : {};
  const m = main.pco || {};
  return { serviceTimes: m.serviceTimes, planTimes: m.planTimes, ...o, ok: true, plan: m.plan, items: m.items || [], followMain: true };
}
function applyFollow(changed) {
  const want = !!(LINK && follow.order === 'main' && main.pco && (main.connected || Date.now() - main.lostAt < FALLBACK_AFTER_MS));
  if (want !== followOn) {
    followOn = want;
    console.log(want ? `Order of service: following ${hubCampus ? hubCampus.name : 'the main campus'} (${Math.round(follow.delaySeconds / 60 * 10) / 10} min delay)`
                     : `Order of service: using ${thisCampus ? thisCampus.name : 'this campus'}'s own plan`);
    if (want) { publish('pco', followedPco(), undefined, true); if (main.live) publish('live', main.live, undefined, true); }
    else { if (ownLatest.pco) publish('pco', ownLatest.pco, undefined, true); if (ownLatest.live) publish('live', ownLatest.live, undefined, true); }
    mainStatus();
    return;
  }
  if (followOn && changed === 'pco') publish('pco', followedPco(), undefined, true);
  if (followOn && changed === 'live' && main.live) publish('live', main.live, undefined, true);
}
if (LINK) setInterval(() => applyFollow(), 5e3);

let linkAgent = null;
const restartWorker = why => {
  console.log(`Settings: ${why}. Restarting the dashboard...`);
  setTimeout(() => process.exit(75), 400);
};
const compactSpl = () => latest.spl && latest.spl.enabled
  ? { raw: latest.spl.raw || null, inputs: (latest.spl.inputs || []).map(i => ({ id: i.id, name: i.name, raw: i.raw || null })) } : null;
let audioListCache = null, audioListAt = 0;

// ---------------------------------------------------------------- analytics
const analytics = DEMO ? null : require('./analytics').createAnalytics({
  root: ROOT, serveFile, log: m => console.log(m),
  campus: () => (thisCampus ? thisCampus.name : ''),
  plan: () => plan ? { id: plan.id, stId: plan.stId, title: plan.attributes.title || '', dates: plan.attributes.dates || '', serviceType: serviceTypeNames[plan.stId] || '' } : null,
  items: () => items,
  planTimes: () => (latest.pco && latest.pco.planTimes) || [],   // for the day's exposure windows (call time, service times)
  splInputs: () => splInputs.map(x => ({ id: x.id, name: x.name, meter: x.meter, calibration: Number(x.calibration) || 0,
                                         live: !!(splCfg.enabled && x.state.ok && Date.now() - x.meter.lastSample < 3000) })),
});

// ---------------------------------------------------------------- ProPresenter controls
function controlsOn() { return !!(cfg.controls && cfg.controls.pin) && Object.values(VIEWS).some(v => v.controls || v.cues); }
const ppCtl = require('./ppcontrol').createControls({
  ppBase, fetchWithTimeout, publish, log: m => console.log(m),
  pin: () => cfg.controls && cfg.controls.pin,
  enabled: () => !DEMO && controlsOn(),
  refresh: () => pollPP(true),
  extra: a => (a.action === 'cue' ? cueAction(a) : liveControl(a)),   // Services Live controls, and cue alerts
});

// Band director page: Yamaha TF input faders (band.js, yamaha-tf.js). Uses the Controls PIN.
const band = require('./band').createBand({
  cfg: () => cfg.bandDirector, pin: () => cfg.controls && cfg.controls.pin, publish,
  sendOnly: (event, data) => { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const res of clients) if (res.only && res.only.has(event)) res.write(msg); },
  planStId: () => (plan && plan.stId) || '', log: m => console.log(m),
});
if (!DEMO) band.start();

const admin = require('./admin')({
  root: ROOT, cfgPath, readConfig, merge, defaults, demo: DEMO, latest, fetchWithTimeout, pcoApi: PCO_API,
  pcoAll, serviceTypeList, canUsePco: () => !!(pco.appId && pco.secret),
  resolvedViews: () => Object.fromEntries(Object.entries(VIEWS).map(([n, v]) => {
    const { splBoxesNorm, ...rest } = v; return [n, rest];
  })),
  viewDefaults: () => Object.fromEntries(Object.keys(VIEWS).map(n => [n, { ...VIEW_BASE, ...(VIEW_DEFAULTS[n] || {}) }])),
  builtInViews: () => Object.keys(VIEW_DEFAULTS),
  campusInfo: () => ({ sections: CAMPUS_SECTIONS, pcoKeys: CAMPUS_PCO_KEYS, thisCampus: thisCampus ? thisCampus.id : null }),
  viewBase: () => VIEW_BASE,
  timerNames: () => ppAllTimerNames,
  prodcomChannels: () => pcState.channels.map(c => c.name),
  shureChannels: () => ((latest.shure && latest.shure.channels) || []).map(c => ({ id: c.id, name: c.name })),
  sennTest: (host, password) => senn.test(host, password),
  tfTest: (host, port, inputs) => band.test(host, port, inputs),
  bandCurrent: () => band.current(),
  audioDevices: async () => parseAudioDevices(await SPL.listDevices(splCfg.ffmpegPath || 'ffmpeg')),
  outputDevices,
  // Stage layout and screen names, for the keyword alert editor
  stageLists: async () => {
    const [l, m] = await Promise.all([ppReq('GET', '/v1/stage/layouts').catch(() => []), ppReq('GET', '/v1/stage/layout_map').catch(() => [])]);
    return { layouts: (Array.isArray(l) ? l : []).map(x => x.id && x.id.name).filter(Boolean),
             screens: (Array.isArray(m) ? m : []).map(x => x.screen && x.screen.name).filter(Boolean) };
  },
  audioStatus: () => ({ sources: audioX.list(), outputs: audioX.outputList() }),
  probeAudio: (device, seconds) => SPL.probeDevice(splCfg.ffmpegPath || 'ffmpeg', device, seconds),
  ffmpegVersion: p => new Promise((resolve, reject) => {
    const proc = require('child_process').spawn(p, ['-version']);
    let out = '';
    proc.stdout.on('data', d => { out += d; });
    proc.on('error', e => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed (or the path is wrong)' : e.message)));
    proc.on('close', () => resolve((out.split('\n')[0] || 'ffmpeg found').slice(0, 120)));
  }),
  serveFile,
  chatClear: () => chat.clear(),
  comms: {
    clear: () => { if (comms) comms.clear(); },
    exportText: () => comms ? comms.exportText() : '',
    levels: () => comms ? comms.levels() : [],
    build: () => Comms.buildHelper(ROOT),
    check: lang => Comms.checkHelper(ROOT, lang || commsCfg.language),
  },
  requestRestart: restartWorker,
  link: {
    hub: linkHub,
    agent: () => LINK ? { hub: LINK.hub, campus: LINK.campus, campusName: thisCampus ? thisCampus.name : LINK.campus,
                          follow: { order: follow.order, override: LINK.order || '', orderFromHub: follow.orderFromHub, delaySeconds: follow.delaySeconds, hubDelaySeconds: follow.hubDelaySeconds,
                                    following: followOn, feedConnected: main.connected, hubName: hubCampus ? hubCampus.name : 'the main campus' },
                          cachedAt: linkCache ? linkCache.at : null, ...(linkAgent ? linkAgent.state : {}) } : null,
    tryJoin: code => Link.tryJoin(code, fetchWithTimeout),
    changeDelay: j => { if (LINK) changeDelay(j); },
    setOrder: o => { LINK.order = o; follow.order = ['own', 'main'].includes(o) ? o : follow.orderFromHub; applyFollow(); mainStatus(); },
    cachePath: linkCachePath,
  },
});

// ---------------------------------------------------------------- off-hours signage (a separate tool: signage-tool/)
// Pages show the tool's player (signageUrl + /signage) in a frame during off-hours (public/app.js). The tool reads the
// next service times (/api/dashboard/plan-times, for its bottom bar) and the ProPresenter timers (/api/dashboard/pp-timers,
// for its countdowns) from here: read only, and nothing the TVs don't already show.
const signageUrl = () => String(cfg.signageUrl || '').trim().replace(/\/+$/, '');
// Emergency alerts on dashboard pages (Settings → Pages → Emergency alerts): the signage tool already reads the
// weather service, CAP feeds and alerting webhooks; this reads its alert list (public, no feed addresses) every
// 15 s, only while a page wants it, and passes it to the pages. The tool's own rules decide what fills the screen.
let emergencyState = { ok: null, error: '' };
async function pollEmergency() {
  const want = signageUrl() && Object.values(VIEWS).some(v => v && v.emergencyAlerts && v.emergencyAlerts !== 'off');
  if (!want) { if (latest.emergency && latest.emergency.alerts.length) publish('emergency', { alerts: [], srp: null, base: '' }); emergencyState = { ok: null, error: '' }; return; }
  try {
    const r = await fetchWithTimeout(signageUrl() + '/api/signage/alerts', { headers: { Accept: 'application/json' } }, 8000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const alerts = (Array.isArray(j.alerts) ? j.alerts : []).slice(0, 20);
    if (emergencyState.ok === false) console.log('Emergency alerts: the signage tool is answering again');
    emergencyState = { ok: true, error: '' };
    const before = new Set(((latest.emergency || {}).alerts || []).map(a => a.id));
    for (const a of alerts) if (!before.has(a.id)) console.log(`Emergency alert on pages: ${a.event}${a.test ? ' (test)' : ''}`);
    publish('emergency', { alerts, srp: j.srp || null, base: signageUrl() });
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'no answer' : (e.cause && e.cause.code) || e.message;
    if (emergencyState.error !== msg) console.warn(`Emergency alerts: can't read the signage tool (${signageUrl()}): ${msg}`);
    // keep showing what was there until it expires on its own (pages drop expired alerts)
    emergencyState = { ok: false, error: msg };
  }
}
setInterval(() => pollEmergency().catch(() => {}), 15e3);
setTimeout(() => pollEmergency().catch(() => {}), 5000);

function handleSignage(req, res, url) {
  const p = url.pathname;
  if (p === '/api/dashboard/plan-times' && req.method === 'GET') {
    const pco = latest.pco || {};
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: !!pco.ok, at: Date.now(), plan: { serviceType: (pco.plan && pco.plan.serviceType) || '', title: (pco.plan && pco.plan.title) || '' },
      planTimes: (pco.planTimes || []).slice(0, 20).map(t => ({ name: t.name || '', type: t.type || '', startsAt: t.startsAt || null, endsAt: t.endsAt || null })) }));
    return true;
  }
  // ProPresenter timers for the tool's countdowns (every timer, not just the ones pages show); read only
  if (p === '/api/dashboard/pp-timers' && req.method === 'GET') {
    const cur = latest.pp || {}, list = ppTimersAll.length ? ppTimersAll : cur.allTimers || cur.timers || [];
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ connected: !!cur.connected, error: cur.connected ? '' : cur.error || 'ProPresenter isn’t connected', at: Date.now(),
      timers: cur.connected ? list.slice(0, 40).map(t => ({ name: t.name || '', type: t.type || 'countdown', seconds: Number(t.seconds) || 0, state: t.state || '' })) : [] }));
    return true;
  }
  // Old addresses from when signage was built in: on to the tool (TVs pointed at /signage keep working)
  if (p === '/signage' || p === '/signage/' || p === '/signage/admin' || p === '/signage/admin/') {
    if (!signageUrl()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Signage is a separate tool now (signage-tool/). Set its address in Settings → Pages → Off-hours signage.'); return true; }
    res.writeHead(302, { Location: signageUrl() + p.replace(/\/$/, '') + url.search }); res.end();
    return true;
  }
  return false;
}

if (LINK) {
  linkAgent = Link.createAgent({
    audio: audioX,
    link: LINK, cachePath: linkCachePath, cachedVersion: linkCache ? linkCache.version : null, fetchWithTimeout,
    log: m => console.log(m),
    restart: restartWorker,
    runTest: (what, c) => admin.test(what, c),
    collectSpl: compactSpl,
    feed: {
      delayMs: () => follow.delaySeconds * 1000,
      deliver: (e, d) => {
        main[e] = d; main.lastRecv = Date.now();
        if (e === 'pp') publish('mainpp', d);
        else if (e === 'live') publish('mainlive', d);
        else if (e === 'pco') publish('mainpco', { plan: d.plan || null, items: d.items || [], ok: !!d.ok });
        else if (e === 'prodcom') publish('mainprodcom', { connected: !!d.connected, channels: d.channels || [], entries: d.entries || [] });
        if (e === 'pco' || e === 'live') applyFollow(e);
        if (e === 'pp' || e === 'live') mainStatus();
      },
      status: up => { main.connected = up; if (up) main.lastRecv = Date.now(); else main.lostAt = Date.now(); applyFollow(); mainStatus(); },
      chat: m => chat.addExternal(m),
    },
    collect: async () => {
      if (!audioListCache || Date.now() - audioListAt > 5 * 60e3) {
        try { audioListCache = parseAudioDevices(await SPL.listDevices(splCfg.ffmpegPath || 'ffmpeg')); } catch { audioListCache = []; }
        audioListAt = Date.now();
      }
      const p = latest.pco || {};
      return {
        info: {
          tvs: clients.size,
          propresenter: ppWasUp,
          plan: p.ok && p.plan ? [p.plan.serviceType, p.plan.title || p.plan.dates].filter(Boolean).join(' · ') : null,
          planError: p.ok ? null : p.error || null,
          prodcom: pc.enabled || BUILTIN ? !!pcState.connected : null,
          spl: splCfg.enabled ? !!(latest.spl && latest.spl.ok) : null,
          settingsFrom: linkCache ? linkCache.at : null,
          audio: { sources: audioX.list().filter(x => x.local), outputs: audioX.outputList() },
          delaySeconds: follow.delaySeconds, following: followOn, feed: main.connected,
        },
        lists: {
          timers: ppAllTimerNames, prodcomChannels: pcState.channels.map(c => c.name),
          shureChannels: ((latest.shure && latest.shure.channels) || []).map(c => ({ id: c.id, name: c.name })),
          audioDevices: audioListCache, outputDevices: await outputDevices().catch(() => []),
        },
        spl: compactSpl(),
      };
    },
  });
}

// The logo's address changes with the picture, so screens never show an old one from their cache
function logoUrl() {
  const d = cfg.logo && cfg.logo.data;
  return d ? '/logo?v=' + require('crypto').createHash('sha1').update(d).digest('hex').slice(0, 12) : null;
}
const server = http.createServer(async (req, res) => {
  // (requestTimeout is turned off below: campus audio uploads are requests that last as long as the service)
  const url = new URL(req.url, 'http://x');
  if (linkHub && await linkHub.handle(req, res, url)) return;
  if (await ppCtl.handle(req, res, url)) return;
  if (await band.handle(req, res, url)) return;
  if (url.pathname === '/band' || url.pathname === '/band/') return serveFile(res, 'band.html');
  if (await handlePlanPick(req, res, url)) return;
  if (await handleAlertDismiss(req, res, url)) return;
  if (analytics && analytics.handle(req, res, url)) return;
  if (await admin.handle(req, res, url)) return;
  if (handleSignage(req, res, url)) return;
  if (await chat.handle(req, res, url)) return;
  if (url.pathname === '/chat' || url.pathname === '/chat/') return serveFile(res, 'chat.html');
  if (url.pathname === '/comms' || url.pathname === '/comms/') return serveFile(res, 'comms.html');
  if (intercom.handle(req, res, url)) return;
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
                         Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 2000\n\nevent: tick\ndata: ${JSON.stringify({ now: Date.now(), build: BUILD })}\n\n`);
    const only = url.searchParams.get('only');
    if (only) res.only = new Set(only.split(',').map(s => s.trim()).filter(Boolean));
    for (const [ev, data] of Object.entries(latest)) if (!res.only || res.only.has(ev)) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/logo') {
    const m = String((cfg.logo && cfg.logo.data) || '').match(/^data:(image\/(?:png|jpeg|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
                         'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
    return res.end(Buffer.from(m[2], 'base64'));
  }
  if (url.pathname === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ title: cfg.title, warnSeconds: pp.warnSeconds, logo: logoUrl(), logoSize: (cfg.logo && cfg.logo.size) || 'medium',
      showServiceCountdown: cfg.showServiceCountdown, serviceLength: Number(cfg.serviceLength) || 75, serviceLead: cfg.serviceLead == null ? 15 : Number(cfg.serviceLead), showMics: cfg.mics.source !== 'none',
      shureMap: shureCfg.map || {}, shureShowUnassigned: shureCfg.showUnassigned !== false,
      lowBatteryBars: shureCfg.lowBatteryBars,
      prodcomEnabled: !!pc.enabled || BUILTIN || DEMO, transcriptSource: BUILTIN ? 'Transcript' : 'ProdCom', prodcomOnDashboard: !!pc.showOnDashboard,
      prodcomDashboardLines: pc.dashboardLines, prodcomProductionLines: pc.productionLines,
      splEnabled: !!splCfg.enabled || DEMO, splOnDashboard: !!splCfg.showOnDashboard,
      views: publicViews(), aliases: VIEW_ALIASES, signageUrl: signageUrl(),
      micNoteCategory: cfg.mics.source === 'note' ? cfg.mics.noteCategory : '',
      campus: thisCampus ? { id: thisCampus.id, name: thisCampus.name } : null,
      campuses: campusList.map(c => ({ id: c.id, name: c.name })),
      mainCampus: hubCampus && thisCampus && hubCampus.id !== thisCampus.id ? { id: hubCampus.id, name: hubCampus.name } : null,
      keywordAlerts: keywordAlerts(), keywordFlashSeconds: Number(cfg.keywordFlashSeconds) || 0,
      keywordChatSeconds: Number(cfg.keywordChatSeconds) || 30, keywordItemSeconds: Number(cfg.keywordItemSeconds) || 0, keywordTimerSeconds: Number(cfg.keywordTimerSeconds) || 0,
      chatEnabled: !!(cfg.chat && cfg.chat.enabled), chatAlertSeconds: Number(cfg.chat && cfg.chat.alertSeconds) || 15, controlsEnabled: controlsOn(), bandEnabled: !!(cfg.bandDirector && cfg.bandDirector.enabled), controlStagePresets: ((cfg.controls && cfg.controls.stagePresets) || []).map(String).map(t => t.trim().slice(0, 300)).filter(Boolean).slice(0, 24),
      intercomEnabled: !!(cfg.intercom && cfg.intercom.enabled), intercomNeedPin: !!(cfg.intercom && cfg.intercom.pin),
      secureUrl: cfg.https && cfg.https.enabled ? `https://${String(req.headers.host || 'localhost').replace(/:\d+$/, '')}:${Number(cfg.https.port) || 8443}` : null }));
  }
  // +/– on the main campus strip (campus Macs only). The header keeps other websites from doing this.
  if (url.pathname === '/api/main/delay' && req.method === 'POST') {
    if (!LINK || req.headers['x-dashboard-main'] !== '1') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"error":"Not available here"}'); }
    // Same PIN as crew chat (when one is set), so not everyone on the network can move the delay
    let b = '';
    req.on('data', d => { b += d; if (b.length > 1000) req.destroy(); });
    req.on('end', async () => {
      let j = {}; try { j = JSON.parse(b || '{}'); } catch { /* ignore */ }
      if (!chat.pinOk(j.pin)) {
        await new Promise(r => setTimeout(r, 800));
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: j.pin ? 'Wrong PIN' : 'Enter the chat PIN', needPin: true }));
      }
      changeDelay(j);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, delaySeconds: follow.delaySeconds, hubDelaySeconds: follow.hubDelaySeconds }));
    });
    return;
  }
  if (url.pathname === '/api/state') {   // polling fallback for very old TV browsers
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify({ ...latest, tick: { now: Date.now(), build: BUILD } }));
  }
  const pagePath = (url.pathname.replace(/\/+$/, '') || '/').slice(1).toLowerCase();
  const isPage = pagePath === '' || VIEWS[pagePath] || VIEW_ALIASES[pagePath];
  const rel = isPage ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.join(ROOT, 'public', rel);
  if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

// ---------------------------------------------------------------- start
// node server.js --list-note-categories : plan and item note categories for each watched service type
async function listNoteCategories() {
  if (!pco.appId || !pco.secret) throw new Error('Add pco.appId and pco.secret to config.json first.');
  const types = serviceTypeList();
  if (!types.length) throw new Error('No service types are set (pco.serviceTypeId / pco.serviceTypeIds).');
  for (const st of types) {
    let name = st;
    try { name = `${(await pcoGet(`/service_types/${st}`)).data.attributes.name} (${st})`; } catch { /* keep the id */ }
    console.log(`\n${name}`);
    for (const [label, pathPart] of [['Plan note categories', 'plan_note_categories'], ['Item note categories', 'item_note_categories']]) {
      try {
        const list = (await pcoAll(`/service_types/${st}/${pathPart}?per_page=100`)).data.map(c => c.attributes.name).filter(Boolean);
        console.log(`  ${label}: ${list.length ? '' : '(none)'}`);
        for (const n of list) console.log(`    ${n}`);
      } catch (e) { console.log(`  ${label}: could not read them (${e.message})`); }
    }
  }
  console.log('\nUse these names exactly as shown (capital letters don\'t matter).\n');
}

// node server.js --check-teams : list the teams in the plan the dashboard is showing, and what each page matches
async function checkTeams() {
  if (!pco.appId || !pco.secret) throw new Error('Add pco.appId and pco.secret to config.json first.');
  const key = s => String(s == null ? '' : s).trim().toLowerCase().replace(/[\s\-_.,:;'"’()\/&]+/g, '');
  const p = await findPlan();
  if (!p) throw new Error('No plan found to check.');
  const a = p.attributes || {};
  console.log(`\nPlan the dashboard is showing: ${p.id} "${a.title || ''}" ${a.dates || ''} (service type ${p.stId})`);
  console.log('  (If that is not the plan you looked at in Planning Center, see: node server.js --check-plans)');
  const tm = await pcoAll(`/service_types/${p.stId}/plans/${p.id}/team_members?per_page=100&include=team`);
  const teams = {};
  for (const inc of tm.included) if (inc.type === 'Team') teams[inc.id] = { name: inc.attributes.name, n: { C: 0, U: 0, D: 0 }, people: [] };
  let noTeam = 0;
  for (const m of tm.data) {
    const tid = m.relationships && m.relationships.team && m.relationships.team.data && m.relationships.team.data.id;
    const t = teams[tid];
    if (!t) { noTeam++; continue; }
    const st = m.attributes.status || '?';
    t.n[st] = (t.n[st] || 0) + 1;
    t.people.push(`${m.attributes.name}${m.attributes.team_position_name ? ' (' + m.attributes.team_position_name + ')' : ''}${st === 'D' ? ' [declined]' : st === 'U' ? ' [unconfirmed]' : ''}`);
  }
  console.log(`\nTeams with people scheduled in this plan (${tm.data.length} people):`);
  for (const t of Object.values(teams)) {
    if (!t.people.length) continue;
    console.log(`  ${JSON.stringify(t.name)}  - ${t.n.C || 0} confirmed, ${t.n.U || 0} unconfirmed, ${t.n.D || 0} declined`);
    console.log(`      ${t.people.join(', ')}`);
  }
  if (noTeam) console.log(`  (${noTeam} people without a team)`);
  console.log('\nWhat each page asks for:');
  const have = Object.values(teams).filter(t => t.people.length).map(t => key(t.name));
  for (const [name, v] of Object.entries(VIEWS)) {
    if (v.showTeam === false) { console.log(`  ${name.padEnd(10)} team panel turned off`); continue; }
    if (!v.teams.length || v.teams.includes('*')) { console.log(`  ${name.padEnd(10)} all teams`); continue; }
    const res = v.teams.map(t => `${JSON.stringify(t)} ${have.includes(key(t)) ? 'matches' : 'NOT FOUND in this plan'}`);
    console.log(`  ${name.padEnd(10)} ${res.join(', ')}`);
  }
  console.log('');
}

// node server.js --check-plans : explain which plan the dashboard would show, and why
async function checkPlans() {
  if (!pco.appId || !pco.secret) throw new Error('Add pco.appId and pco.secret to config.json first.');
  const fmt = t => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const types = serviceTypeList(), ids = planEntries();
  console.log('\nWhat config.json says (pco section):');
  console.log(`  serviceTypeId : ${JSON.stringify(userCfg.pco && userCfg.pco.serviceTypeId)}`);
  console.log(`  serviceTypeIds: ${JSON.stringify(userCfg.pco && userCfg.pco.serviceTypeIds)}`);
  console.log(`  planIds       : ${JSON.stringify(userCfg.pco && userCfg.pco.planIds)}`);
  if (userCfg.serviceTypeIds || userCfg.planIds)
    console.log('  !! serviceTypeIds / planIds are outside the "pco" section, so they are ignored. Move them inside "pco".');
  console.log(`  -> watching service types [${types.join(', ')}] and plan IDs [${ids.map(e => e.planId).join(', ')}]`);
  if (!multiPlanMode()) console.log('  -> only one service type and no plan IDs: the simple "next plan" mode is used');

  let names = {};
  try { for (const s of (await pcoAll('/service_types?per_page=100')).data) names[s.id] = s.attributes.name; } catch { /* names are optional */ }
  for (const st of types) if (!names[st]) console.log(`  !! service type ${st} is not in your Planning Center account (check for a typo)`);

  await refreshPlanCache(true);
  const now = Date.now(), hold = pco.holdHours * 3600e3;
  const cands = [...planCache.values()].sort((a, b) => (a.times[0] || 0) - (b.times[0] || 0));
  console.log(`\nCandidate plans (now: ${fmt(now)}, hold: ${pco.holdHours} h after a plan's last service):`);
  for (const c of cands) {
    const a = (c.data && c.data.attributes) || {};
    const st = c.stId ? `${c.stId}${names[c.stId] ? ' ' + names[c.stId] : ''}` : '?';
    const last = c.times[c.times.length - 1];
    const status = !c.times.length ? 'no service times or date' : c.times[0] <= now && now <= last + hold ? 'IN PROGRESS / HOLD'
      : c.times.some(t => t > now) ? 'upcoming' : 'past';
    console.log(`  plan ${c.planId}  "${a.title || a.dates || ''}"  [${st}]  from ${c.source || 'plan ID'}`);
    console.log(`      service times: ${c.times.map(fmt).join(', ') || 'none'}  -> ${status}${c.error ? '  !! ' + c.error : ''}`);
  }
  const pick = choosePlan(cands, now, hold);
  if (!pick) console.log('\nWould show: nothing (no candidate has a date)\n');
  else {
    const upcoming = pick.times.find(t => t > now);
    const why = pick.times[0] <= now && now <= pick.times[pick.times.length - 1] + hold
      ? 'its service is in progress or within the hold period' : upcoming ? `it has the soonest upcoming service (${fmt(upcoming)})` : 'it is the most recent plan';
    console.log(`\nWould show: plan ${pick.planId} "${pick.data.attributes.title || pick.data.attributes.dates || ''}" because ${why}.\n`);
  }
}

async function listServiceTypes() {
  if (!pco.appId || !pco.secret) { console.error('Add pco.appId and pco.secret to config.json first.'); process.exit(1); }
  const j = await pcoGet('/service_types?per_page=100');
  console.log('\nYour Planning Center service types:\n');
  for (const st of j.data) console.log(`  ${st.id.padEnd(10)} ${st.attributes.name}`);
  console.log('\nPut the right ID in config.json -> pco.serviceTypeId\n');
}

if (ARGS.includes('--list-service-types')) {
  listServiceTypes().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
} else if (ARGS.includes('--list-note-categories')) {
  listNoteCategories().then(() => process.exit(0), e => { console.error('\n' + e.message + '\n'); process.exit(1); });
} else if (ARGS.includes('--check-teams')) {
  checkTeams().then(() => process.exit(0), e => { console.error('\n' + e.message + '\n'); process.exit(1); });
} else if (ARGS.includes('--check-plans')) {
  checkPlans().then(() => process.exit(0), e => { console.error('\n' + e.message + '\n'); process.exit(1); });
} else if (ARGS.includes('--test-audio')) {
  // node server.js --test-audio <device>   listen for 3 seconds and show each channel's level
  const dev = ARGS[ARGS.indexOf('--test-audio') + 1] || '';
  console.log(`\nListening to device "${dev || 'default'}" for 3 seconds... make some noise.\n`);
  SPL.probeDevice(splCfg.ffmpegPath || 'ffmpeg', dev && !dev.startsWith('--') ? dev : '', 3).then(r => {
    console.log(`The device has ${r.channels} channel${r.channels === 1 ? '' : 's'} (${r.layout}):`);
    r.levels.forEach((l, i) => console.log(`  channel ${i + 1}: ${l == null ? 'silent (no signal)' : l + ' dBFS'}`));
    console.log('');
    process.exit(0);
  }, e => { console.error('Could not listen to the device: ' + e.message + '\n'); process.exit(1); });
} else if (ARGS.includes('--test-transcriber')) {
  // node server.js --test-transcriber "<device>" <channel> [seconds]   e.g. --test-transcriber 2 1 30
  const i = ARGS.indexOf('--test-transcriber');
  const device = ARGS[i + 1] || '', channel = ARGS[i + 2] || 1, seconds = Number(ARGS[i + 3]) || 30;
  console.log(`\nListening to device "${device || 'default'}" channel ${channel} for ${seconds} seconds. Talk into it...\n`);
  Comms.testChannel({ root: ROOT, ffmpegPath: (cfg.spl && cfg.spl.ffmpegPath) || 'ffmpeg', device, channel, language: commsCfg.language, seconds, print: m => console.log(m) })
    .then(r => {
      console.log(`\n${r.partial} live updates, ${r.final} corrected lines, ${r.audioSeconds.toFixed(1)} s of audio received.`);
      if (r.chunkMs != null) console.log(`Audio reached the speech engine every ${r.chunkMs} ms (longest wait ${r.chunkMaxMs} ms).`);
      if (!r.audioSeconds) console.log('No audio arrived: check the device and channel (node server.js --list-audio-devices).');
      else if (r.final && !r.partial) console.log('The engine sent corrected text but no live words.');
      process.exit(0);
    }, e => { console.error(e.message); process.exit(1); });
} else if (ARGS.includes('--build-transcriber')) {
  Comms.buildHelper(ROOT).then(m => { console.log(m); return Comms.checkHelper(ROOT, commsCfg.language); })
    .then(c => { console.log(`Apple speech engine: ${c.analyzer ? 'SpeechAnalyzer (macOS 26+)' : c.legacy ? 'on-device dictation' + (c.legacyOnDevice ? '' : ' (not on-device for this language)') : 'not available'}; permission: ${c.auth}`); process.exit(0); },
          e => { console.error(e.message); process.exit(1); });
} else if (ARGS.includes('--list-audio-devices')) {
  listAudioDevices().then(() => process.exit(0));
} else {
  server.requestTimeout = 0;
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (!intercom.handleUpgrade(req, socket, head, url)) socket.destroy();
  });
  // Optional secure address (phones need https to use their microphone)
  const hs = cfg.https || {};
  if (hs.enabled) {
    try {
      const sec = require('https').createServer({ cert: fs.readFileSync(path.resolve(ROOT, hs.cert || 'certs/cert.pem')), key: fs.readFileSync(path.resolve(ROOT, hs.key || 'certs/key.pem')) },
        (req, res) => server.emit('request', req, res));
      sec.requestTimeout = 0;
      sec.on('upgrade', (req, socket, head) => server.emit('upgrade', req, socket, head));
      sec.on('error', e => console.warn(`Secure address: ${e.message}`));
      sec.listen(Number(hs.port) || 8443, () => console.log(`Secure address: https://<this-computer>:${Number(hs.port) || 8443}  (phones: https://<this-computer>:${Number(hs.port) || 8443}/comms)`));
    } catch (e) { console.warn(`Secure address not started: ${e.code === 'ENOENT' ? 'certificate files not found (Settings → Intercom → Create a certificate)' : e.message}`); }
  }
  server.listen(cfg.port, () => {
    console.log(`Dashboard running: http://localhost:${cfg.port}  (open http://<this-computer's-IP>:${cfg.port} on each TV)`);
    if (thisCampus) console.log(`Campus: ${thisCampus.name} (one of ${campusList.map(c => c.name).join(', ')})`);
    if (LINK) { console.log(`Campus link: settings come from ${LINK.hub}`); linkAgent.start(); mainStatus(); }
    startAudio();   // with one campus too: intercom hardware bridges (inputs into channels, channels out)
    if (DEMO) { console.log('DEMO MODE: showing sample data'); startDemo(); return; }
    pollPP();
    startShure();
    senn.start();
    startProdcom();
    startSpl();
    if (pco.appId && pco.secret && (serviceTypeList().length || planEntries().length)) {
      console.log(`Planning Center: watching service types [${serviceTypeList().join(', ')}]` +
                  (planEntries().length ? ` and plan IDs [${planEntries().map(e => e.planId).join(', ')}]` : ''));
      refreshPCO().then(refreshLive);
      setInterval(refreshPCO, pco.refreshSeconds * 1000);
      setInterval(refreshLive, pco.liveRefreshSeconds * 1000);
    } else {
      console.warn('Planning Center not configured (need pco.appId, pco.secret, and a service type or plan IDs).');
      publish('pco', { ok: false, error: 'Planning Center not configured yet' });
    }
  });
}

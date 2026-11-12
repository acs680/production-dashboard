/*
 * Service analytics: how long each item ran (from Planning Center Services Live) and the sound level
 * during it (from the SPL meter), plus the whole service. One file per service in analytics/.
 * - A service starts when Live goes to its first item, and ends when Live has stopped for 20 minutes
 *   or a different plan comes up (so 9:00 and 11:00 services are recorded separately).
 * - Each time Live moves, the item that was live gets its actual time. Going back to an item adds
 *   another stretch for it.
 * - Every second, for each SPL input: the A-weighted level of that second (for the average, LAeq),
 *   the loudest Fast reading (LAFmax) and the highest C-weighted peak (LCpeak).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const IDLE_END_MS = 20 * 60e3;
const dbToE = db => Math.pow(10, db / 10);
const eToDb = e => (e > 0 ? Math.round(10 * Math.log10(e) * 10) / 10 : null);
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);

function createAnalytics(ctx) {
  // ctx: { root, campus: () => name, plan: () => { id, title, serviceType, dates, stId }, items: () => [...],
  //        splInputs: () => [{ id, name, meter, calibration, live }], log }
  const dir = path.join(ctx.root, 'analytics');
  let svc = null, seg = null, lastItemId = null, idleSince = 0;

  const blankSpl = () => ({ e: 0, n: 0, max: null, peak: null });
  function sampleSpl(target) {
    for (const inp of ctx.splInputs()) {
      if (!inp.live) continue;
      const leq = inp.meter.read({ type: 'leq', weighting: 'A', minutes: 1 / 60 }, inp.calibration).db;
      const mx = inp.meter.read({ type: 'max', weighting: 'A', minutes: 1 / 60 }, inp.calibration).db;
      const pk = inp.meter.read({ type: 'peak', weighting: 'C' }, inp.calibration).db;
      if (leq == null || leq < inp.calibration - 100) continue;           // silence / nothing arriving
      for (const t of target) {
        const s = t[inp.id] = t[inp.id] || blankSpl();
        s.e += dbToE(leq); s.n++;
        if (mx != null && (s.max == null || mx > s.max)) s.max = mx;
        if (pk != null && (s.peak == null || pk > s.peak)) s.peak = pk;
      }
    }
  }
  const splOut = s => Object.fromEntries(Object.entries(s || {}).map(([id, v]) => [id, { avg: eToDb(v.n ? v.e / v.n : 0), max: r1(v.max), peak: r1(v.peak), seconds: v.n }]));

  function file() { return svc && path.join(dir, svc.file); }
  // The service being recorded, with its open item and raw level sums, so a restart (e.g. after saving
  // settings) carries on with the same service and the same item instead of starting new ones
  const resumeFile = path.join(dir, '.recording.json');
  function saveResume() {
    try {
      if (!svc) { fs.rmSync(resumeFile, { force: true }); return; }
      fs.writeFileSync(resumeFile + '.tmp', JSON.stringify({ svc, seg, lastItemId, savedAt: Date.now() }));
      fs.renameSync(resumeFile + '.tmp', resumeFile);
    } catch (e) { ctx.log('Analytics: could not save the recording state: ' + e.message); }
  }
  function save() {
    if (!svc) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const out = { ...svc, segments: [...svc.segments, ...(seg ? [{ ...seg, end: Date.now(), open: true }] : [])].map(x => ({ ...x, spl: splOut(x.splRaw), splRaw: undefined })),
                    spl: splOut(svc.splRaw), splRaw: undefined, inputs: ctx.splInputs().map(i => ({ id: i.id, name: i.name, calibrated: i.calibration !== 0 })) };
      fs.writeFileSync(file() + '.tmp', JSON.stringify(out, null, 1)); fs.renameSync(file() + '.tmp', file());
    } catch (e) { ctx.log('Analytics: could not save: ' + e.message); }
    saveResume();
  }
  function closeSeg(at) {
    if (!seg) return;
    seg.end = at;
    svc.segments.push(seg);
    seg = null;
  }
  function endService(at) {
    if (!svc) return;
    closeSeg(at);
    svc.end = svc.lastLive || at;
    save();
    ctx.log(`Analytics: recorded "${svc.title}" (${svc.segments.length} item${svc.segments.length === 1 ? '' : 's'})`);
    svc = null; seg = null;
    saveResume();
  }

  // After a restart: pick the recording back up if it was going a moment ago; if it stopped long ago, finish it
  try {
    const r = JSON.parse(fs.readFileSync(resumeFile, 'utf8'));
    if (r && r.svc && r.svc.file && /^[\w-]+\.json$/.test(r.svc.file)) {
      svc = r.svc; seg = r.seg || null; lastItemId = r.lastItemId || null;
      const at = Number(r.savedAt) || Date.now();
      if (Date.now() - Math.max(at, svc.lastLive || 0) > IDLE_END_MS) { closeSeg(at); endService(at); }
      else ctx.log(`Analytics: carrying on recording "${svc.title}"${seg ? ` (item "${seg.title}")` : ''}`);
    }
  } catch { /* nothing was being recorded */ }

  // Called with the Live item whenever it's known (every few seconds)
  function live(itemId) {
    const now = Date.now(), plan = ctx.plan();
    if (svc && plan && plan.id !== svc.planId) endService(now);              // a different plan
    if (!itemId) {
      if (seg) { closeSeg(now); save(); }
      if (svc && !idleSince) idleSince = now;
      if (svc && now - idleSince > IDLE_END_MS) endService(now);
      lastItemId = null;
      return;
    }
    idleSince = 0;
    if (svc && seg === null && now - (svc.lastLive || 0) > IDLE_END_MS) endService(now);   // Live came back after a long stop
    if (!svc) {
      if (!plan) return;
      const d = new Date(now), p2 = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
      svc = { file: `${stamp}_${String(plan.id).replace(/[^\w-]/g, '')}.json`, planId: plan.id, title: plan.title || 'Service', serviceType: plan.serviceType || '',
              dates: plan.dates || '', campus: ctx.campus() || '', start: now, end: null, lastLive: now, segments: [], splRaw: {} };
      ctx.log(`Analytics: recording "${svc.title}"`);
    }
    svc.lastLive = now;
    if (itemId !== lastItemId || !seg) {
      closeSeg(now);
      const it = ctx.items().find(x => String(x.id) === String(itemId)) || {};
      seg = { itemId: String(itemId), title: it.title || 'Item', type: it.type || '', planned: it.length || 0, start: now, end: null, splRaw: {} };
      save();
    }
    lastItemId = itemId;
  }
  setInterval(() => { if (svc) sampleSpl(seg ? [svc.splRaw, seg.splRaw] : [svc.splRaw]); }, 1000);
  setInterval(save, 30e3);
  // On the way out (a restart), save without ending the open item: the next start carries on with it
  process.on('exit', () => { if (svc) save(); });

  // ---- HTTP: /analytics (page), /api/analytics (list), /api/analytics/<file>(.csv)
  function list() {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /^[\w-]+\.json$/.test(f)).sort().reverse(); } catch { /* none yet */ }
    return files.map(f => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const planned = j.segments.reduce((a, x) => a + (x.planned || 0), 0);
        return { file: f, title: j.title, serviceType: j.serviceType, dates: j.dates, campus: j.campus, start: j.start, end: j.end || (svc && svc.file === f ? null : j.lastLive),
                 recording: !!(svc && svc.file === f), items: new Set(j.segments.map(x => x.itemId)).size };
      } catch { return null; }
    }).filter(Boolean);
  }
  function csv(j) {
    const ins = j.inputs || [];
    const head = ['Item', 'Started', 'Planned (s)', 'Actual (s)', 'Over (+) / under (-) (s)', ...ins.flatMap(i => [`${i.name} avg dB(A)`, `${i.name} max dB(A)`, `${i.name} peak dB(C)`])];
    const q = v => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const rows = j.segments.map(x => {
      const act = Math.round(((x.end || x.start) - x.start) / 1000);
      return [x.title, new Date(x.start).toLocaleTimeString(), x.planned || '', act, x.planned ? act - x.planned : '',
              ...ins.flatMap(i => { const s = (x.spl || {})[i.id] || {}; return [s.avg, s.max, s.peak]; })];
    });
    return [head, ...rows].map(r => r.map(q).join(',')).join('\n') + '\n';
  }
  function handle(req, res, url) {
    if (url.pathname === '/analytics' || url.pathname === '/analytics/') return ctx.serveFile(res, 'analytics.html'), true;
    if (url.pathname === '/api/analytics') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ services: list(), campus: ctx.campus() || '' }));
      return true;
    }
    const m = url.pathname.match(/^\/api\/analytics\/([\w-]+\.json)(\.csv)?$/);
    if (!m) return false;
    if (svc && svc.file === m[1]) save();
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, m[1]), 'utf8')); } catch { res.writeHead(404); res.end(); return true; }
    if (m[2]) {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${m[1].replace(/\.json$/, '')}.csv"` });
      res.end(csv(j));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ...j, recording: !!(svc && svc.file === m[1]) }));
    }
    return true;
  }
  return { live, handle };
}

module.exports = { createAnalytics };

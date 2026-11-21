/*
 * Emergency alerts for the signage player, in the Common Alerting Protocol (CAP 1.2, OASIS).
 *
 * Sources (set in the signage content area, /signage/admin):
 * - "nws": the National Weather Service's active alerts (api.weather.gov, free, no key). The area is a state ("TN"),
 *   NWS zone / county codes ("TNZ062", "TNC001"), or a point ("36.10,-84.13").
 * - "url": any CAP feed: a single CAP 1.2 <alert>, a document holding several <alert>s (IPAWS public feeds), an ATOM
 *   feed with CAP fields in its entries, or NWS-style GeoJSON. "Only areas containing" keeps alerts whose area text or
 *   geocodes (SAME / FIPS like 047001, UGC like TNZ062) contain one of the words, for statewide or national feeds.
 *
 * The addresses stay on the server (an IPAWS address can carry an access pin); screens only get the alert text.
 * Nothing is fetched unless alerts are turned on and a source is added.
 */
'use strict';

const SEV = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };
const UA = 'WorshipDashboard-signage/1.0 (church information display)';

// ---------------------------------------------------------------- tiny XML reading (CAP is flat and regular)
function decode(s) {
  return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
const re = name => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>`, 'gi');
const blocks = (x, name) => { const out = []; let m; const r = re(name); while ((m = r.exec(x))) out.push(m[1]); return out; };
const tag = (x, name) => { const b = blocks(x, name)[0]; return b == null ? '' : decode(b).trim(); };
const ms = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };

function capInfo(alert) {   // the English <info> (or the first)
  const infos = blocks(alert, 'info');
  return infos.find(i => /^en/i.test(tag(i, 'language') || 'en')) || infos[0] || '';
}
function fromCapXml(x) {
  const info = capInfo(x), areas = blocks(info, 'area');
  return norm({
    id: tag(x, 'identifier'), sender: tag(x, 'sender'), sent: tag(x, 'sent'), status: tag(x, 'status'), msgType: tag(x, 'msgType'),
    references: tag(x, 'references'), event: tag(info, 'event'), headline: tag(info, 'headline'), description: tag(info, 'description'),
    instruction: tag(info, 'instruction'), severity: tag(info, 'severity'), urgency: tag(info, 'urgency'), certainty: tag(info, 'certainty'),
    onset: tag(info, 'onset') || tag(info, 'effective'), expires: tag(info, 'expires'), senderName: tag(info, 'senderName'),
    area: areas.map(a => tag(a, 'areaDesc')).filter(Boolean).join('; '),
    geocodes: areas.flatMap(a => blocks(a, 'geocode').map(g => tag(g, 'value'))).filter(Boolean),
  });
}
function fromAtomEntry(e) {   // NWS-style ATOM: the CAP fields are in the entry itself
  return norm({
    id: tag(e, 'identifier') || tag(e, 'id'), sent: tag(e, 'sent') || tag(e, 'published') || tag(e, 'updated'), status: tag(e, 'status') || 'Actual',
    msgType: tag(e, 'msgType') || 'Alert', event: tag(e, 'event'), headline: tag(e, 'headline') || tag(e, 'title'),
    description: tag(e, 'description') || tag(e, 'summary'), instruction: tag(e, 'instruction'), severity: tag(e, 'severity'),
    urgency: tag(e, 'urgency'), certainty: tag(e, 'certainty'), onset: tag(e, 'onset') || tag(e, 'effective'), expires: tag(e, 'expires'),
    area: tag(e, 'areaDesc'), geocodes: blocks(e, 'value').map(decode).map(s => s.trim()).filter(Boolean),
  });
}
function fromGeoJson(f) {
  const p = (f && f.properties) || {}, g = p.geocode || {};
  return norm({
    id: p.id || f.id, sender: p.sender, sent: p.sent, status: p.status, msgType: p.messageType,
    references: (p.references || []).map(r => r.identifier || r['@id'] || '').join(' '), event: p.event, headline: p.headline,
    description: p.description, instruction: p.instruction, severity: p.severity, urgency: p.urgency, certainty: p.certainty,
    onset: p.onset || p.effective, expires: p.ends || p.expires, senderName: p.senderName, area: p.areaDesc,
    geocodes: [...(g.SAME || []), ...(g.UGC || [])],
  });
}
function norm(a) {
  const s = v => String(v == null ? '' : v).replace(/\r/g, '').trim();
  const refs = s(a.references).split(/\s+/).filter(Boolean).map(r => { const p = r.split(','); return p.length >= 2 ? p[1] : p[0]; });
  return {
    id: s(a.id).slice(0, 300), sender: s(a.sender).slice(0, 200), sent: ms(a.sent) || Date.now(), status: s(a.status) || 'Actual',
    msgType: s(a.msgType) || 'Alert', references: refs, event: s(a.event).slice(0, 120) || 'Alert', headline: s(a.headline).slice(0, 400),
    description: s(a.description).slice(0, 4000), instruction: s(a.instruction).slice(0, 3000),
    severity: SEV[s(a.severity)] != null ? s(a.severity) : 'Unknown', urgency: s(a.urgency) || 'Unknown', certainty: s(a.certainty) || 'Unknown',
    onset: ms(a.onset), expires: ms(a.expires), senderName: s(a.senderName).slice(0, 200), area: s(a.area).slice(0, 1500),
    geocodes: (a.geocodes || []).map(s).slice(0, 400),
  };
}
// Any feed -> a list of alerts
function parseFeed(text) {
  const t = String(text || '').trim();
  if (t[0] === '{' || t[0] === '[') {
    const j = JSON.parse(t);
    const feats = Array.isArray(j) ? j : j.features || (j.properties ? [j] : []);
    return feats.map(fromGeoJson);
  }
  if (!t.startsWith('<')) throw new Error('that address didn’t return a CAP feed (XML or JSON)');
  const alerts = blocks(t, 'alert');
  if (alerts.length) return alerts.map(fromCapXml);
  const entries = blocks(t, 'entry');
  if (entries.length) return entries.map(fromAtomEntry);
  if (/<(?:[\w-]+:)?(feed|rss)\b/i.test(t)) return [];   // an empty feed: nothing active
  throw new Error('that address didn’t return CAP alerts');
}

// ---------------------------------------------------------------- polling and what screens see
function nwsUrl(area) {
  const a = String(area || '').trim().toUpperCase().replace(/\s+/g, '');
  const base = 'https://api.weather.gov/alerts/active?status=actual&';
  if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(a)) return base + 'point=' + a.split(',').map(n => (+n).toFixed(4)).join(',');
  if (/^[A-Z]{2}(,[A-Z]{2})*$/.test(a)) return base + 'area=' + a;
  if (/^[A-Z]{2}[CZ]\d{3}(,[A-Z]{2}[CZ]\d{3})*$/.test(a)) return base + 'zone=' + a;
  return '';
}
function sourceUrl(src) { return src.kind === 'nws' ? nwsUrl(src.area) : String(src.url || '').trim(); }

function createCap(o) {
  // o: { config: () => content.alerts, fetchWithTimeout, log }
  const state = new Map();   // source key -> { at, ok, error, alerts }
  let test = null;           // a test alert from the content area
  const key = s => s.kind + '|' + sourceUrl(s) + '|' + (s.match || '');

  async function fetchOne(src) {
    const u = sourceUrl(src);
    if (!u) throw new Error(src.kind === 'nws' ? 'enter a state (TN), NWS zone/county codes (TNZ062, TNC001) or a point (36.10,-84.13)' : 'enter the feed’s address');
    const r = await o.fetchWithTimeout(u, { headers: { 'User-Agent': UA, Accept: 'application/geo+json, application/cap+xml, application/atom+xml, application/xml, text/xml, */*' } }, 15000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const text = await r.text();
    if (text.length > 8e6) throw new Error('the feed is too large (over 8 MB)');
    let list = parseFeed(text);
    const words = String(src.match || '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
    if (words.length) list = list.filter(a => { const hay = (a.area + ' ' + a.geocodes.join(' ')).toLowerCase(); return words.some(w => hay.includes(w)); });
    return list;
  }

  let busy = false;
  async function poll(force) {
    const c = o.config();
    if (!c.enabled || !c.sources.length || busy) { if (!c.enabled || !c.sources.length) state.clear(); return; }
    busy = true;
    try {
      const want = new Set(c.sources.map(key));
      for (const k of [...state.keys()]) if (!want.has(k)) state.delete(k);
      for (const src of c.sources) {
        const k = key(src), st = state.get(k) || { at: 0, ok: null, error: '', alerts: [] };
        if (!force && Date.now() - st.at < c.pollSeconds * 1000) continue;
        st.at = Date.now(); state.set(k, st);
        try {
          const list = await fetchOne(src), before = new Set(st.alerts.map(a => a.id));
          st.alerts = list.map(a => ({ ...a, source: src.name || (src.kind === 'nws' ? 'National Weather Service' : 'CAP feed') }));
          for (const a of visible(st.alerts)) if (!before.has(a.id)) o.log(`Signage alert: ${a.event} (${a.severity}) ${a.area ? '— ' + a.area.slice(0, 80) : ''}`);
          if (st.ok === false) o.log(`Signage alerts: "${src.name || k}" working again`);
          st.ok = true; st.error = '';
        } catch (e) {
          if (st.error !== e.message) o.log(`Signage alerts: "${src.name || sourceUrl(src) || src.kind}": ${e.message}`);
          st.ok = false; st.error = e.message;   // keep the last good list until it expires
        }
      }
    } finally { busy = false; }
  }
  setInterval(() => poll(false).catch(() => {}), 15e3);
  setTimeout(() => poll(true).catch(() => {}), 4000);

  // The alerts to show, most serious first
  function visible(list) {
    const c = o.config(), now = Date.now();
    const ignore = String(c.ignore || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const gone = new Set();
    for (const a of list) if (a.msgType === 'Cancel' || a.msgType === 'Update') a.references.forEach(r => gone.add(r));
    return list.filter(a => a.status === 'Actual' && a.msgType !== 'Cancel' && a.msgType !== 'Ack' && a.msgType !== 'Error' && !gone.has(a.id) &&
        (a.expires ? a.expires > now : now - a.sent < 6 * 3600e3) && SEV[a.severity] >= SEV[c.minSeverity] && !ignore.includes(a.event.toLowerCase()));
  }
  function takesOver(a) {
    const c = o.config(), always = String(c.always || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (always.includes(a.event.toLowerCase())) return true;
    if (c.takeover === 'off') return false;
    if (c.takeover === 'extreme') return a.severity === 'Extreme';
    if (c.takeover === 'severe') return SEV[a.severity] >= 3;
    return SEV[a.severity] >= 3 && a.urgency === 'Immediate';   // "now": severe or extreme, happening now (warnings)
  }
  function forScreens() {
    const c = o.config();
    let list = [];
    if (c.enabled) { const seen = new Set(); for (const st of state.values()) for (const a of visible(st.alerts)) if (!seen.has(a.id)) { seen.add(a.id); list.push(a); } }
    if (test && test.until > Date.now()) list.unshift(test.alert); else test = null;
    list.sort((a, b) => (a.test ? -1 : 0) - (b.test ? -1 : 0) || SEV[b.severity] - SEV[a.severity] || b.sent - a.sent);
    return list.slice(0, 20).map(a => ({ id: a.id, event: a.event, headline: a.headline, description: a.description, instruction: a.instruction,
      severity: a.severity, urgency: a.urgency, certainty: a.certainty, onset: a.onset, expires: a.expires, sent: a.sent, area: a.area,
      sender: a.senderName || a.source || '', takeover: a.test ? !!a.testTakeover : takesOver(a), test: !!a.test }));
  }
  function status() {
    const c = o.config();
    return c.sources.map(s => { const st = state.get(key(s)); return { ok: st ? st.ok : null, error: st ? st.error : '', count: st ? visible(st.alerts).length : 0, all: st ? st.alerts.length : 0, at: st ? st.at : 0 }; });
  }
  async function testSource(src) {
    try {
      const list = await fetchOne(src), vis = visible(list.map(a => a));
      const first = list.filter(a => a.status === 'Actual' && a.msgType !== 'Cancel')[0];
      return { ok: true, message: `Works: ${list.length} alert${list.length === 1 ? '' : 's'} in the feed right now` +
        (list.length ? `, ${vis.length} at or above your level` + (first ? ` (e.g. ${first.event}${first.area ? ' — ' + first.area.slice(0, 60) : ''})` : '') : ' (nothing active is normal)') };
    } catch (e) { return { ok: false, message: 'Couldn’t read it: ' + e.message }; }
  }
  function sendTest(seconds, takeover) {
    const now = Date.now(), secs = Math.max(10, Math.min(600, Number(seconds) || 120));
    test = { until: now + secs * 1000, alert: { ...norm({ id: 'test-' + now, event: 'Test alert', severity: takeover ? 'Extreme' : 'Moderate', urgency: 'Immediate',
      headline: 'This is a test of the alert display. No action is needed.', instruction: 'If this were a real alert, instructions would appear here.',
      area: 'This building', expires: new Date(now + secs * 1000).toISOString(), senderName: 'Signage test' }), test: true, testTakeover: !!takeover } };
    o.log(`Signage alerts: test alert sent to screens for ${secs} s`);
  }
  function clearTest() { test = null; }
  return { poll, forScreens, status, testSource, sendTest, clearTest };
}

module.exports = { createCap, parseFeed, nwsUrl, SEV };

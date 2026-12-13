/* Dashboard Settings page. Every option in config.json is edited here; Save writes config.json
   (keeping a backup) and the dashboard restarts with the new settings. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const H = { 'X-Dashboard-Admin': '1', 'Content-Type': 'application/json' };
  let data = null, work = null, opts = {}, section = 'general', page = 'worship', dirty = false, errors = [];
  let splLive = null;

  // ------------------------------------------------------------ small helpers
  const clone = o => JSON.parse(JSON.stringify(o));
  const rawGet = (p, o) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
  // Campuses: in the equipment sections, settings like "propresenter.host" belong to the campus picked at the
  // top of the section, so they read and write campuses.<n>.propresenter.host (falling back to the defaults).
  const CAMPUS_SECS = ['propresenter', 'mics', 'shure', 'prodcom', 'comms', 'audio', 'spl', 'bandDirector'];
  const CAMPUS_PCO = ['serviceTypeId', 'serviceTypeIds', 'planId', 'planIds'];
  const DEVICE_SECTIONS = ['propresenter', 'pco', 'mics', 'shure', 'prodcom', 'audio', 'spl', 'band'];
  let editCampus = 0;
  const campusMode = () => !!(work && Array.isArray(work.campuses) && work.campuses.length);
  function cp(p) {
    if (!campusMode() || !DEVICE_SECTIONS.includes(section)) return p;
    const [sec, k] = p.split('.');
    if (CAMPUS_SECS.includes(sec) || (sec === 'pco' && CAMPUS_PCO.includes(k))) return `campuses.${editCampus}.${p}`;
    return p;
  }
  // Editing another campus's equipment from the hub: lists (timers, channels, audio devices) come from that campus's Mac
  const remoteCampus = () => campusMode() && DEVICE_SECTIONS.includes(section) && work.campuses[editCampus]
    && work.campuses[editCampus].id && work.campuses[editCampus].id !== work.thisCampus ? work.campuses[editCampus] : null;
  function devOpts() {
    const r = remoteCampus();
    if (!r) return opts;
    const l = (opts.campusLists || {})[r.id] || {};
    return { ...opts, timers: l.timers || [], prodcomChannels: l.prodcomChannels || [], shureChannels: l.shureChannels || [], audioDevices: l.audioDevices || [], outputDevices: l.outputDevices || [] };
  }
  function get(p, o) {
    if (o) return rawGet(p, o);
    const q = cp(p), v = rawGet(q, work);
    return v === undefined && q !== p ? rawGet(p, data.deviceDefaults || {}) : v;
  }
  function setPath(p, v) {
    const ks = cp(p).split('.'); let x = work;
    for (let i = 0; i < ks.length - 1; i++) {
      const k = ks[i], arr = /^\d+$/.test(ks[i + 1]);
      if (x[k] == null || typeof x[k] !== 'object' || Array.isArray(x[k]) !== arr) x[k] = arr ? [] : {};
      x = x[k];
    }
    x[ks[ks.length - 1]] = v;
  }
  function set(p, v) { setPath(p, v); markDirty(); }
  // A setting across all campuses (for hints on the Pages tab)
  function everyCampus(p) {
    if (!campusMode()) return [rawGet(p, work)];
    return work.campuses.map(c => { const v = rawGet(p, c); return v === undefined ? rawGet(p, data.deviceDefaults || {}) : v; });
  }
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  async function api(path, body) {
    const r = await fetch('/api/admin/' + path, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== 'login' && path !== 'password') { showGate(true); throw new Error('Please sign in'); }
    if (!r.ok && !j.errors) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  const keyOf = s => String(s == null ? '' : s).trim().toLowerCase();
  let dlId = 0;
  function datalist(values) {
    const id = 'dl' + (++dlId);
    return [id, h('datalist', { id }, (values || []).map(v => h('option', { value: typeof v === 'object' ? v.value : v }, typeof v === 'object' ? v.label : null)))];
  }

  // ------------------------------------------------------------ sign-in
  function showGate(hasPassword) {
    $('app').classList.add('hidden'); $('gate').classList.remove('hidden');
    $('gateTitle').textContent = hasPassword ? 'Dashboard Settings' : 'Create a settings password';
    $('gateText').textContent = hasPassword ? 'Enter the settings password.'
      : 'This password protects the settings page. Anyone on the church network can open it, so pick something only your team knows.';
    $('gatePw2Wrap').classList.toggle('hidden', hasPassword);
    $('gatePw').autocomplete = hasPassword ? 'current-password' : 'new-password';
    $('gateBtn').textContent = hasPassword ? 'Sign in' : 'Create password';
    $('gateForm').dataset.mode = hasPassword ? 'login' : 'setup';
    $('gatePw').focus();
  }
  $('gateForm').addEventListener('submit', async e => {
    e.preventDefault();
    const mode = $('gateForm').dataset.mode, pw = $('gatePw').value;
    $('gateErr').textContent = '';
    if (mode === 'setup' && pw !== $('gatePw2').value) { $('gateErr').textContent = "The two passwords don't match"; return; }
    try {
      const r = await fetch('/api/admin/' + mode, { method: 'POST', headers: H, body: JSON.stringify({ password: pw }) });
      const j = await r.json();
      if (!r.ok) { $('gateErr').textContent = j.error || 'Could not sign in'; return; }
      $('gatePw').value = $('gatePw2').value = '';
      await load();
    } catch (err) { $('gateErr').textContent = err.message; }
  });
  $('logout').addEventListener('click', async () => {
    if (dirty && !confirm('Sign out without saving your changes?')) return;
    await api('logout', {}); dirty = false; showGate(true);
  });

  // ------------------------------------------------------------ load + save
  async function load() {
    data = await api('config');
    work = clone(data.config);
    dirty = false; errors = []; delete tagsUi.shureMapRows; delete tagsUi.alertRows; delete tagsUi.chatRows;
    $('gate').classList.add('hidden'); $('app').classList.remove('hidden');
    render(); updateSaveBar(); refreshLinkStatus();
    api('options').then(o => { opts = o; render(); }).catch(() => {});
    if (!splLive) connectLive();
  }
  function markDirty() { dirty = true; updateSaveBar(); }
  function updateSaveBar() {
    const bar = $('saveBar');
    bar.classList.toggle('hidden', !dirty && !errors.length);
    bar.classList.toggle('error', errors.length > 0);
    $('saveMsg').textContent = errors.length
      ? 'Please fix: ' + errors.map(e => `${label(e.path)} ${e.message}`).join('; ')
      : 'You have unsaved changes';
    renderNav();
  }
  function label(p) {
    const k = Object.keys(FIELD_LABELS).filter(x => p === x || p.startsWith(x + '.')).sort((a, b) => b.length - a.length)[0];
    if (k) return `"${FIELD_LABELS[k]}"` + (p.startsWith('views.') ? ` on the ${p.split('.')[1]} page` : '');
    return p ? `"${p}"` : '';
  }
  $('discard').addEventListener('click', () => { if (confirm('Discard all unsaved changes?')) { work = clone(data.config); dirty = false; errors = []; delete tagsUi.shureMapRows; delete tagsUi.alertRows; delete tagsUi.chatRows; render(); updateSaveBar(); } });
  $('save').addEventListener('click', async () => {
    $('save').disabled = true;
    try {
      const r = await api('config', { config: cleanForSave(clone(work)) });
      if (!r.ok) { errors = r.errors || [{ path: '', message: r.error || 'Could not save' }]; updateSaveBar(); render(); return; }
      errors = []; dirty = false; updateSaveBar();
      overlay('Saved. The dashboard is restarting with the new settings&hellip;<br><span class="muted">The TVs update by themselves in a few seconds.</span>');
      await waitForRestart();
      overlay(null);
      await load();
    } catch (e) { errors = [{ path: '', message: e.message }]; updateSaveBar(); }
    finally { $('save').disabled = false; }
  });
  function cleanForSave(c) {
    const nonEmpty = a => (Array.isArray(a) ? a : []).filter(x => typeof x === 'object' ? x && (x.name || x.host) : String(x).trim());
    const cleanDevices = d => {
      if (d.propresenter && d.propresenter.timers) d.propresenter.timers = nonEmpty(d.propresenter.timers);
      if (d.shure && d.shure.receivers) d.shure.receivers = nonEmpty(d.shure.receivers).map(r => ({ host: String(r.host).trim() }));
      if (d.shure && d.shure.sennheiser) d.shure.sennheiser = nonEmpty(d.shure.sennheiser).map(r => ({ host: String(r.host).trim() }));
      if (d.pco) { if (d.pco.planIds) d.pco.planIds = nonEmpty(d.pco.planIds); if (d.pco.serviceTypeIds) d.pco.serviceTypeIds = nonEmpty(d.pco.serviceTypeIds); }
      if (d.audio) {
        if (Array.isArray(d.audio.sends)) d.audio.sends = d.audio.sends.filter(x => x && String(x.name || '').trim()).map(x => ({ ...x, name: String(x.name).trim(), id: slug(x.name) }));
        if (Array.isArray(d.audio.outputs)) d.audio.outputs = d.audio.outputs.filter(x => x && x.source);
        if (Array.isArray(d.audio.toIntercom)) d.audio.toIntercom = d.audio.toIntercom.filter(x => x && x.source && x.channel);
      }
      if (d.comms) {
        if (Array.isArray(d.comms.channels)) d.comms.channels = d.comms.channels.filter(x => x && String(x.name || '').trim())
          .map(x => ({ ...x, name: String(x.name).trim(), id: slug(x.name) }));
        if (Array.isArray(d.comms.keywords)) d.comms.keywords = d.comms.keywords.filter(x => x && String(x.text || '').trim());
        if (Array.isArray(d.comms.replacements)) d.comms.replacements = d.comms.replacements.filter(x => x && String(x.from || '').trim());
      }
      if (d.bandDirector) {
        const uniq = (list, pre) => { const used = new Set(); return list.map(x => { let id = x.id || bandSlug(x.name) || pre; while (used.has(id)) id += '-2'; used.add(id); return { ...x, id }; }); };
        if (Array.isArray(d.bandDirector.sources)) d.bandDirector.sources = uniq(d.bandDirector.sources.filter(x => x && String(x.name || '').trim())
          .map(x => ({ ...x, name: String(x.name).trim(), channel: x.channel === '' || x.channel == null ? null : x.channel })), 'source');
        if (Array.isArray(d.bandDirector.presets)) d.bandDirector.presets = uniq(d.bandDirector.presets.filter(x => x && String(x.name || '').trim()).map(x => ({ ...x, name: String(x.name).trim() })), 'preset');
      }
      if (d.spl && Array.isArray(d.spl.inputs) && d.spl.inputs[0]) {
        const f = d.spl.inputs[0]; d.spl.device = f.device; d.spl.channel = f.channel; d.spl.calibration = f.calibration;
      }
    };
    cleanDevices(c);
    if (Array.isArray(c.campuses)) {
      const used = new Set();
      c.campuses = c.campuses.filter(x => x && String(x.name || '').trim()).map(x => {
        let id = String(x.id || '').trim() || slug(x.name), n = 2;
        while (used.has(id)) id = slug(x.name) + '-' + n++;
        used.add(id);
        cleanDevices(x);
        return { ...x, id, name: String(x.name).trim() };
      });
      if (!c.campuses.some(x => x.id === c.thisCampus)) c.thisCampus = c.campuses[0] && c.campuses[0].id;
    }
    for (const v of Object.values(c.views || {}))
      for (const k of ['itemNoteCategories', 'teams', 'planNoteCategories', 'transcriptChannels', 'timers', 'alerts', 'chatChannels']) if (k in v) v[k] = nonEmpty(v[k]);
    // keep each alert that has a name and what its trigger needs (keywords; a timer; nothing more for a cue)
    c.keywordAlerts = (c.keywordAlerts || []).filter(a => a.name && a.name.trim() &&
      (a.trigger === 'cue' || a.trigger === 'chat' || (a.trigger === 'timer' ? !!String(a.timer || '').trim() : (a.keywords || []).length)));
    if (c.intercom) {
      const named = l => (Array.isArray(l) ? l : []).filter(x => x && String(x.name || '').trim()).map(x => ({ ...x, name: String(x.name).trim() }));
      c.intercom.channels = named(c.intercom.channels); c.intercom.groups = named(c.intercom.groups); c.intercom.stations = named(c.intercom.stations);
    }
    if (c.chat) { c.chat.channels = (c.chat.channels || []).filter(x => x.name && x.name.trim()); c.chat.positions = nonEmpty(c.chat.positions); }
    return c;
  }
  const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'campus';
  async function waitForRestart() {
    await new Promise(r => setTimeout(r, 1500));
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch('/api/admin/status', { cache: 'no-store' }); if (r.ok) return; } catch { /* still restarting */ }
      await new Promise(r => setTimeout(r, 500));
    }
  }
  function overlay(html) { $('overlay').classList.toggle('hidden', !html); if (html) $('overlayText').innerHTML = html; }
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  $('advToggle').addEventListener('change', render);

  // Live SPL readings for the calibration helper
  function connectLive() {
    try {
      splLive = new EventSource('/events');
      splLive.addEventListener('spl', e => {
        if (remoteCampus()) return;
        const d = JSON.parse(e.data);
        const el = document.querySelector('[data-live-spl]');
        if (el) el.replaceWith(liveSpl(d));
        window.__splRaw = d.raw;
        window.__splInputs = d.inputs || null;
      });
    } catch { /* optional */ }
  }

  function showLive(d) {
    const el = document.querySelector('[data-live-spl]');
    if (el) el.replaceWith(liveSpl(d || {}));
    window.__splRaw = d ? d.raw : null;
    window.__splInputs = d ? d.inputs || null : null;
  }
  setInterval(() => {
    const r = remoteCampus();
    if (!r || section !== 'spl' || document.hidden) return;
    api('link-live?campus=' + encodeURIComponent(r.id)).then(j => showLive(j.spl)).catch(() => {});
  }, 2000);

  // ------------------------------------------------------------ field controls
  function toggle(path, onChange) {
    const inp = h('input', { type: 'checkbox', checked: !!get(path), onchange: e => { set(path, e.target.checked); onChange ? onChange() : render(); } });
    return h('label', { class: 'switch' }, inp, h('span', { class: 'track' }), h('span', null, get(path) ? 'On' : 'Off'));
  }
  function textInput(path, o = {}) {
    const [id, dl] = o.suggest ? datalist(o.suggest) : [null, null];
    const inp = h('input', { type: o.type || 'text', value: get(path) ?? '', placeholder: o.placeholder || '', list: id,
      class: errors.some(e => e.path === path) ? 'bad' : null,
      oninput: e => set(path, o.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value) });
    if (o.type === 'number') { if (o.min != null) inp.min = o.min; if (o.max != null) inp.max = o.max; inp.step = o.step || 'any'; }
    return h('div', { class: 'inline' }, inp, o.unit ? h('span', { class: 'unit' }, o.unit) : null, dl);
  }
  function select(path, choices, o = {}) {
    const cur = get(path);
    const list = choices.slice();
    if (cur != null && cur !== '' && !list.some(c => String(c[0]) === String(cur))) list.push([cur, `${cur} (current)`]);
    const sel = h('select', { onchange: e => { const c = list[e.target.selectedIndex]; set(path, c[0]); render(); } },
      list.map(c => h('option', { selected: String(c[0]) === String(cur ?? '') ? true : null }, c[1])));
    return o.wrap === false ? sel : h('div', { class: 'inline' }, sel);
  }
  function seg(choices, cur, onPick) {
    return h('div', { class: 'seg' }, choices.map(([v, l]) =>
      h('button', { type: 'button', class: JSON.stringify(v) === JSON.stringify(cur) ? 'on' : null, onclick: () => onPick(v) }, l)));
  }
  function secret(path) {
    const isSet = data.secretsSet[cp(path) === path ? path : `campuses.${work.campuses[editCampus].id}.${path}`];
    return h('div', { class: 'ctl' },
      textInput(path, { type: 'password', placeholder: isSet ? '•••••••• saved. Leave blank to keep it' : 'Not set' }),
      isSet ? h('span', { class: 'help' }, 'A value is saved. Type a new one only to replace it.') : null);
  }
  function testButton(what, getCfg, label) {
    const out = h('div', { class: 'test-out hidden' });
    const btn = h('button', { type: 'button', class: 'btn small', onclick: async () => {
      btn.disabled = true; out.className = 'test-out'; out.textContent = 'Testing…';
      try { const r = await api('test', { what, config: getCfg(), campus: campusMode() && DEVICE_SECTIONS.includes(section) && work.campuses[editCampus] ? work.campuses[editCampus].id : null }); out.className = 'test-out ' + (r.ok ? 'ok' : 'bad'); out.textContent = (r.ok ? '✓ ' : '✗ ') + r.message; }
      catch (e) { out.className = 'test-out bad'; out.textContent = '✗ ' + e.message; }
      btn.disabled = false;
    } }, label || (what === 'comms' ? 'Check the speech engine' : 'Test connection'));
    return h('div', { class: 'ctl' }, h('div', null, btn), out);
  }

  // A list of names. mode: 'plain' | 'allIfEmpty' ([] = all) | 'noneAllSome' ([] = none, ["*"] = all)
  function tags(path, o = {}) {
    const raw = get(path);
    const list = (Array.isArray(raw) ? raw : []).map(x => typeof x === 'object' ? (x.name || x.id || '') : String(x)).filter(Boolean);
    const mode = o.mode || 'plain';
    const isAll = mode === 'allIfEmpty' ? (!list.length || list.includes('*')) : list.includes('*');
    const box = h('div', { class: 'ctl' });
    const uiKey = path;
    if (mode === 'allIfEmpty') {
      const some = (tagsUi[uiKey] === 'some') || (!isAll && list.length);
      box.append(seg([['all', o.allLabel || 'All'], ['some', 'Only these']], some ? 'some' : 'all', v => {
        tagsUi[uiKey] = v; if (v === 'all') set(path, []); render();
      }));
      if (!some) return box;
      if (!list.length) box.append(h('div', { class: 'empty-hint' }, 'Add at least one. Until you do, all are shown.'));
    } else if (mode === 'noneAllSome') {
      const cur = !list.length ? (tagsUi[uiKey] === 'some' ? 'some' : 'none') : isAll ? 'all' : 'some';
      box.append(seg([['none', o.noneLabel || 'None'], ['all', o.allLabel || 'All'], ['some', 'Only these']], cur, v => {
        tagsUi[uiKey] = v; set(path, v === 'all' ? ['*'] : []); render();
      }));
      if (cur !== 'some') return box;
      if (!list.length) box.append(h('div', { class: 'empty-hint' }, 'Add at least one. Until you do, none are shown.'));
    }
    const items = list.filter(x => x !== '*');
    const save = arr => { set(path, arr); render(); };
    const labelFor = v => { const s = (o.suggest || []).find(x => typeof x === 'object' && String(x.value) === String(v)); return s ? s.label : v; };
    box.append(h('div', { class: 'tags' }, items.map((v, i) => h('span', { class: 'tag' },
      o.ordered && items.length > 1 ? h('span', { class: 'ord' }, i + 1) : null, labelFor(v),
      o.ordered && i > 0 ? h('button', { type: 'button', title: 'Move earlier', onclick: () => { const a = items.slice(); [a[i - 1], a[i]] = [a[i], a[i - 1]]; save(a); } }, '←') : null,
      o.ordered && i < items.length - 1 ? h('button', { type: 'button', title: 'Move later', onclick: () => { const a = items.slice(); [a[i + 1], a[i]] = [a[i], a[i + 1]]; save(a); } }, '→') : null,
      h('button', { type: 'button', title: 'Remove', onclick: () => save(items.filter((_, k) => k !== i)) }, '✕')))));
    const [id, dl] = datalist(o.suggest);
    const inp = h('input', { type: 'text', list: id, placeholder: o.placeholder || 'Type a name, then Add' });
    const add = () => {
      let v = inp.value.trim(); if (!v) return;
      const s = (o.suggest || []).find(x => typeof x === 'object' && keyOf(x.label) === keyOf(v)); if (s) v = String(s.value);
      if (!items.some(x => keyOf(x) === keyOf(v))) save(items.concat(v)); else inp.value = '';
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    box.append(h('div', { class: 'inline' }, inp, h('button', { type: 'button', class: 'btn small', onclick: add }, 'Add'), dl));
    const sugg = (o.suggest || []).filter(x => !items.some(i => keyOf(i) === keyOf(typeof x === 'object' ? x.value : x))).slice(0, 14);
    if (sugg.length) box.append(h('div', { class: 'sugg' }, h('span', { class: 'muted' }, o.suggestLabel || 'From Planning Center:'),
      sugg.map(x => h('button', { type: 'button', onclick: () => save(items.concat(String(typeof x === 'object' ? x.value : x))) }, '+ ' + (typeof x === 'object' ? x.label : x)))));
    return box;
  }
  const tagsUi = {};

  // Editable rows: cols = [{ key, label, type: text|number|select, options, width, suggest }]
  function rows(list, cols, onChange, o = {}) {
    const tpl = cols.map(c => c.width || '1fr').join(' ') + ' auto';
    const box = h('div', { class: 'rows' });
    if (list.length && !o.cards) box.append(h('div', { class: 'rows-head', style: `grid-template-columns:${tpl}` }, cols.map(c => h('span', null, c.label)), h('span')));
    list.forEach((r, i) => {
      const cells = cols.map(c => {
        if (c.type === 'checks') {
          const val = Array.isArray(r[c.key]) ? r[c.key] : [];
          return h('span', { class: 'chips' }, c.options.map(([v, l]) => h('button', { type: 'button', class: 'chip' + (val.includes(v) ? ' on' : ''), 'aria-pressed': val.includes(v) ? 'true' : 'false',
            onclick: () => {
              const now = (Array.isArray(r[c.key]) ? r[c.key] : []).filter(x => x !== v);
              if (!val.includes(v)) now.push(v);
              r[c.key] = c.options.map(o => o[0]).filter(x => now.includes(x));
              onChange(list, true);
            } }, (val.includes(v) ? '✓ ' : '') + l)));
        }
        // 'pick': one name from a list the dashboard found (ProPresenter timers, stage layouts...); 'multi': tick any
        // number (none = all). A saved name that isn't found any more stays, marked. With nothing found (e.g.
        // ProPresenter off), they fall back to a text box so it can still be typed.
        if (c.type === 'pick' || c.type === 'multi') {
          const found = [...new Set((typeof c.options === 'function' ? c.options(r) : c.options || []).map(String).filter(Boolean))];
          const lower = found.map(x => x.toLowerCase());
          if (c.type === 'pick') {
            const cur = String(r[c.key] ?? '').trim();
            if (!found.length) return h('input', { type: 'text', value: cur, placeholder: c.offline || c.placeholder || '', 'aria-label': c.label,
              oninput: e => { r[c.key] = e.target.value; onChange(list, false); } });
            const items = [['', c.blank || '—'], ...found.map(x => [x, x])];
            if (cur && !lower.includes(cur.toLowerCase())) items.push([cur, cur + ' (not found)']);
            return h('select', { 'aria-label': c.label, onchange: e => { r[c.key] = e.target.value; onChange(list, true); } },
              items.map(([v, l]) => h('option', { value: v, selected: v.toLowerCase() === cur.toLowerCase() ? true : null }, l)));
          }
          const cur = String(r[c.key] ?? '').split(',').map(x => x.trim()).filter(Boolean);
          if (!found.length && !cur.length) return h('input', { type: 'text', value: '', placeholder: c.offline || 'All', 'aria-label': c.label,
            oninput: e => { r[c.key] = e.target.value; onChange(list, false); } });
          const all = [...found, ...cur.filter(x => !lower.includes(x.toLowerCase()))];
          const on = new Set(cur.map(x => x.toLowerCase()));
          const setTo = picked => { r[c.key] = all.filter(x => picked.has(x.toLowerCase())).join(', '); onChange(list, true); };
          // Chips: a picked name is filled in (with a ✓); "All" is lit when nothing is picked, and clears the picks
          return h('span', { class: 'chips' },
            h('button', { type: 'button', class: 'chip all' + (on.size ? '' : ' on'), 'aria-pressed': on.size ? 'false' : 'true', onclick: () => setTo(new Set()) }, 'All'),
            all.map(v => h('button', { type: 'button', class: 'chip' + (on.has(v.toLowerCase()) ? ' on' : '') + (lower.includes(v.toLowerCase()) ? '' : ' missing'),
              'aria-pressed': on.has(v.toLowerCase()) ? 'true' : 'false', title: lower.includes(v.toLowerCase()) ? '' : 'Not found any more',
              onclick: () => { const n = new Set(on); if (n.has(v.toLowerCase())) n.delete(v.toLowerCase()); else n.add(v.toLowerCase()); setTo(n); } },
              (on.has(v.toLowerCase()) ? '✓ ' : '') + v + (lower.includes(v.toLowerCase()) ? '' : ' (not found)'))));
        }
        if (c.type === 'select') return h('select', { disabled: c.enabled && !c.enabled(r) ? true : null, onchange: e => { r[c.key] = c.options[e.target.selectedIndex][0]; onChange(list, true); } },
          c.options.map(([v, l]) => h('option', { selected: String(v) === String(r[c.key]) ? true : null }, l)));
        const disabled = c.enabled && !c.enabled(r);
        const [id, dl] = c.suggest ? datalist(c.suggest) : [null, null];
        const inp = h('input', { type: c.type === 'number' ? 'number' : 'text', value: disabled ? '' : (r[c.key] ?? ''), placeholder: disabled ? '—' : (c.placeholder || ''),
          disabled: disabled || null, list: id, step: 'any', 'aria-label': c.label,
          oninput: e => { r[c.key] = c.type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value; onChange(list, false); } });
        return dl ? h('span', null, inp, dl) : inp;
      });
      const acts = h('span', { class: 'acts' },
        o.extra ? o.extra(r) : null,
        i > 0 ? h('button', { type: 'button', class: 'icon', title: 'Move up', onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; onChange(list, true); } }, '↑') : null,
        !o.canRemove || o.canRemove(r) ? h('button', { type: 'button', class: 'icon del', title: 'Remove', onclick: () => { list.splice(i, 1); onChange(list, true); } }, '✕') : null);
      // o.cards: each row is a card of labeled fields that wrap (for lists with many columns); fields that
      // don't apply to this row (enabled() is false) are left out instead of greyed
      if (o.cards) {
        const fields = cols.map((c, k) => (c.enabled && !c.enabled(r) ? null
          : h('div', { class: 'rcard-f' + (c.span ? ' span' + c.span : '') }, h('span', { class: 'rcard-l' }, c.label), cells[k]))).filter(Boolean);   // (a div: a label around the checkboxes' own labels would tick the first one)
        box.append(h('div', { class: 'rcard' }, h('div', { class: 'rcard-fields' }, fields), acts));
        return;
      }
      box.append(h('div', { class: 'rows-row', style: `grid-template-columns:${tpl}` }, cells, acts));
    });
    if (!o.max || list.length < o.max) box.append(h('div', null, h('button', { type: 'button', class: 'btn small', onclick: () => { list.push(clone(o.newRow || {})); onChange(list, true); } }, o.addLabel || '+ Add')));
    else box.append(h('div', { class: 'help' }, `That's the maximum of ${o.max}.`));
    return box;
  }

  // ------------------------------------------------------------ sections
  const BOX_COLS = [
    { key: 'type', label: 'Reading', type: 'select', width: '1.3fr', options: [['fast', 'Fast'], ['slow', 'Slow'], ['leq', 'Leq (avg)'], ['max', 'Max'], ['peak', 'Peak'], ['dose', 'Exposure since (day)']] },
    { key: 'weighting', label: 'Weighting', type: 'select', width: '0.8fr', options: [['A', 'A'], ['C', 'C'], ['Z', 'Z (flat)']] },
    { key: 'minutes', label: 'Over the last (1–60 minutes)', type: 'number', width: '0.7fr', enabled: r => r.type === 'leq' || r.type === 'max' },
    { key: 'since', label: 'Since (time of day)', width: '0.7fr', placeholder: '06:30', enabled: r => r.type === 'dose' },
    { key: 'hours', label: 'For (hours)', type: 'number', width: '0.6fr', enabled: r => r.type === 'dose' },
    { key: 'standard', label: 'Dose standard', type: 'select', width: '1fr', options: [['niosh', 'NIOSH (85 dB, 3 dB)'], ['osha', 'OSHA (90 dB, 5 dB)'], ['none', 'No dose']], enabled: r => r.type === 'dose' },
    { key: 'limit', label: 'Limit (dB)', type: 'number', width: '0.8fr' },
    { key: 'label', label: 'Name (optional)', width: '1.2fr', placeholder: 'e.g. Mains' },
  ];
  // Audio inputs: spl.inputs, or (older files) the single spl.device / channel / calibration
  function ensureInputs() {
    const ins = get('spl.inputs');
    if (!Array.isArray(ins) || !ins.length)
      setPath('spl.inputs', [{ id: 'main', name: 'Main', device: get('spl.device') || '', channel: get('spl.channel') || 1, calibration: get('spl.calibration') || 0 }]);
    return get('spl.inputs');
  }
  function boxCols() {
    const ins = ensureInputs();
    return ins.length > 1 ? [{ key: 'input', label: 'Input', type: 'select', width: '1fr', options: ins.map(x => [x.id, x.name || x.id]) }, ...BOX_COLS] : BOX_COLS;
  }
  const cleanBoxes = list => list.map(b => {
    const o = { type: b.type || 'fast', weighting: b.weighting || 'A' };
    if (o.type === 'leq' || o.type === 'max') o.minutes = Number(b.minutes) || 15;
    if (o.type === 'dose') { o.since = String(b.since || '06:30').trim(); o.hours = Number(b.hours) || 8; o.standard = b.standard || 'niosh'; }
    if (b.limit != null && b.limit !== '') o.limit = Number(b.limit);
    if (b.label) o.label = b.label;
    const ins = ensureInputs();
    if (ins.length > 1) o.input = ins.some(x => x.id === b.input) ? b.input : ins[0].id;
    return o;
  });
  const svcTypeChoices = () => (opts.serviceTypes || []).map(s => ({ value: s.id, label: `${s.name} (${s.id})` }));
  const adv = () => $('advToggle').checked;

  // field(): label + help + control; advanced fields only show with "Show advanced settings"
  function field(f) {
    if (f.advanced && !adv()) return null;
    if (f.showIf && !f.showIf()) return null;
    if (f.path) FIELD_LABELS[f.path.replace(/^views\.[^.]+\./, 'views.*.')] = FIELD_LABELS[f.path] = f.label;
    const fp = f.path && cp(f.path);
    const err = f.path && errors.find(e => e.path === fp || e.path.startsWith(fp + '.') || e.path === f.path || e.path.startsWith(f.path + '.'));
    return h('div', { class: 'row' + (f.advanced ? ' adv-only' : '') + (f.wide ? ' wide' : '') },
      h('div', { class: 'lbl' }, f.label, f.help ? h('div', { class: 'help' }, f.help) : null),
      h('div', { class: 'ctl' }, f.render(), err ? h('div', { class: 'field-err' }, err.message) : null));
  }
  const card = (title, help, ...fields) => h('div', { class: 'card' }, h('h3', null, title), help ? h('div', { class: 'card-help' }, help) : null, fields.filter(Boolean).map(field));
  const F = (path, label, help, render, more = {}) => ({ path, label, help, render, ...more });

  const SECTIONS = [
    { id: 'general', title: 'General', intro: 'Basic settings for the whole dashboard.', render: () => [
      card('Dashboard',  null,
        F('title', 'Dashboard name', 'Shown at the top of every page, e.g. "Grace Church - Worship Dashboard".', () => textInput('title')),
        F('logo', 'Logo', 'Shown to the left of the dashboard name on every page. PNG (a transparent background looks best), JPEG, WebP or SVG. Big pictures are made smaller when you choose them.', () => logoField()),
        F('logo.size', 'Logo size', null, () => seg([['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], get('logo.size') || 'medium', v => { set('logo.size', v); render(); }), { showIf: () => !!get('logo.data') }),
        F('showServiceCountdown', 'Built-in service countdown', 'The "Service · 9:00" clock worked out from the Planning Center service time. Turn off to hide it on every page.', () => toggle('showServiceCountdown')),
        F('serviceLength', 'A service lasts about', 'The service clock counts down to each service time, then up while it’s on. A service with an end time in Planning Center ends then; without one, after this long. With Services Live, End of Service ends it right away.', () => textInput('serviceLength', { type: 'number', min: 10, max: 360, unit: 'minutes' }), { showIf: () => get('showServiceCountdown') !== false }),
        F('serviceLead', 'Count down to the next service at least', 'Before the next service starts, the clock switches from counting up the current service to counting down to the next one at least this early.', () => textInput('serviceLead', { type: 'number', min: 0, max: 120, unit: 'minutes before' }), { showIf: () => get('showServiceCountdown') !== false }),
        F('port', 'Web port', 'TVs open http://<this computer>:<port>. If you change it, change every TV’s address too.', () => textInput('port', { type: 'number', min: 1, max: 65535 }), { advanced: true })),
      card('Service analytics', 'Recorded automatically while Planning Center Services Live runs: how long each item ran against its planned length, and the SPL meter’s average, loudest and peak levels during each item and the whole service.',
        F(null, 'Analytics page', null, () => h('div', { class: 'inline' }, h('span', { class: 'page-head' }, h('span', { class: 'addr' }, `http://<this computer>:${get('port')}/analytics`)),
          h('a', { class: 'btn small', href: '/analytics', target: '_blank', rel: 'noopener' }, 'Open ↗')))),
    ] },
    { id: 'campuses', title: 'Campuses', intro: 'For churches with more than one campus. Each campus has its own ProPresenter, plans, mics, Shure, comms transcript, audio and SPL settings; chat, alerts and page layouts are shared.', render: renderCampuses },
    { id: 'propresenter', title: 'ProPresenter', intro: 'Countdown clocks and the stage message come from ProPresenter’s network API. In ProPresenter: Settings → Network → Enable Network.', render: () => [
      card('Connection', null,
        F('propresenter.host', 'Computer address', 'Use 127.0.0.1 if ProPresenter runs on this computer, otherwise its IP address.', () => textInput('propresenter.host', { placeholder: '127.0.0.1' })),
        F('propresenter.port', 'Port', 'The port shown in ProPresenter’s Network settings.', () => textInput('propresenter.port', { type: 'number', min: 1, max: 65535 })),
        F(null, 'Check it', null, () => testButton('propresenter', () => ({ host: get('propresenter.host'), port: get('propresenter.port') }))),
        F('propresenter.pollMs', 'Check every', 'How often to read the timers.', () => textInput('propresenter.pollMs', { type: 'number', min: 100, max: 10000, unit: 'ms' }), { advanced: true })),
      card('Timers', 'These apply to every page. Each page can narrow the list further under Pages.',
        F('propresenter.timers', 'Timers to show', 'Pick which ProPresenter timers appear and in what order. You can give each one a different name on the dashboard.', () => {
          const raw = get('propresenter.timers') || [];
          const list = raw.map(t => typeof t === 'object' ? { name: t.name || '', label: t.label || '' } : { name: t, label: '' });
          const box = h('div', { class: 'ctl' });
          const some = tagsUi['ppTimers'] === 'some' || list.length > 0;
          box.append(seg([['all', 'All timers'], ['some', 'Only these']], some ? 'some' : 'all', v => { tagsUi['ppTimers'] = v; if (v === 'all') set('propresenter.timers', []); render(); }));
          if (some) box.append(rows(list, [
            { key: 'name', label: 'ProPresenter timer', suggest: devOpts().timers, placeholder: 'Timer name' },
            { key: 'label', label: 'Show it as (optional)', placeholder: 'Same name' }],
            (l, rerender) => { set('propresenter.timers', l.map(r => r.label ? { name: r.name, label: r.label } : r.name)); if (rerender) render(); },
            { addLabel: '+ Add timer', newRow: { name: '', label: '' } }));
          return box;
        }),
        F('propresenter.warnSeconds', 'Turn amber in the last', 'Countdowns change color when this close to zero.', () => textInput('propresenter.warnSeconds', { type: 'number', min: 0, max: 3600, unit: 'seconds' })),
        F('propresenter.hideStopped', 'Hide stopped timers', null, () => toggle('propresenter.hideStopped')),
        F('propresenter.showVideoCountdown', 'Video Remaining clock', 'Time left on the video that’s playing.', () => toggle('propresenter.showVideoCountdown')),
        F('propresenter.showStageMessage', 'Stage message banner', 'Show ProPresenter’s stage message across the top.', () => toggle('propresenter.showStageMessage'))),
      card('Controls', 'Pages can have a Controls button that opens controls for ProPresenter (timers, stage message, stage layouts, slides, macros, looks and clearing layers) and Planning Center Services Live (previous / next item, take control). Turn it on per page under Pages. Every screen asks for this PIN once before the controls work; with no PIN, the controls are off everywhere.',
        F('controls.pin', 'Controls PIN', 'At least 4 characters. Share it only with people who should run ProPresenter and Services Live from a dashboard page. Changing it locks every screen until the new PIN is entered.', () => secret('controls.pin')),
        F('controls.stagePresets', 'Stage message presets', 'One-tap stage messages in the Controls’ Stage message box, e.g. “Wrap up”, “2 minutes”, “Stretch”. The one showing is highlighted.', () => {
          const list = (get('controls.stagePresets') || []).map(t => ({ text: String(t) }));
          return rows(list, [{ key: 'text', label: 'Message', placeholder: 'e.g. Wrap up' }],
            (l, rr) => { set('controls.stagePresets', l.map(r => r.text)); if (rr) render(); }, { addLabel: '+ Add preset', newRow: { text: '' } });
        })),
    ] },
    { id: 'pco', title: 'Planning Center', intro: 'Order of service, teams, notes and service times come from Planning Center Services.', render: () => [
      card('Sign-in', 'Create a Personal Access Token at api.planningcenteronline.com/oauth/applications.',
        F('pco.appId', 'Application ID', null, () => textInput('pco.appId')),
        F('pco.secret', 'Secret', null, () => secret('pco.secret')),
        F(null, 'Check it', null, () => testButton('pco', () => ({ appId: get('pco.appId'), secret: get('pco.secret') })))),
      card('Which plan to show', 'The dashboard shows whichever plan has the next service, across all the service types and plans below.',
        F('pco.serviceTypeId', 'Main service type', null, () => select('pco.serviceTypeId', [['', '(none)'], ...(opts.serviceTypes || []).map(s => [s.id, `${s.name} (${s.id})`])])),
        F('pco.serviceTypeIds', 'Also watch these service types', 'Their upcoming plans are included too.', () => tags('pco.serviceTypeIds', { suggest: svcTypeChoices(), suggestLabel: 'Your service types:', placeholder: 'Service type name or ID' })),
        F('pco.planIds', 'Also include these plans', 'Specific plans by ID, e.g. a special event. The ID is the number at the end of the plan’s address in Planning Center.', () => tags('pco.planIds', { placeholder: 'Plan ID, e.g. 81234567' })),
        F('pco.holdHours', 'Keep showing a plan for', 'After its last service time, before moving to the next plan.', () => textInput('pco.holdHours', { type: 'number', min: 0, max: 48, unit: 'hours' })),
        F('pco.manualPlanHours', 'A plan picked by hand shows for', 'Click the plan name in a page’s header to show a different plan on that screen only. After this long that screen goes back to the scheduled plan.', () => textInput('pco.manualPlanHours', { type: 'number', min: 0.25, max: 48, step: 0.25, unit: 'hours' })),
        F('pco.planPollMinutes', 'Re-check plan dates every', null, () => textInput('pco.planPollMinutes', { type: 'number', min: 1, max: 1440, unit: 'minutes' }), { advanced: true }),
        F('pco.refreshSeconds', 'Refresh the plan every', null, () => textInput('pco.refreshSeconds', { type: 'number', min: 10, max: 3600, unit: 'seconds' }), { advanced: true }),
        F('pco.liveRefreshSeconds', 'Check Services Live every', null, () => textInput('pco.liveRefreshSeconds', { type: 'number', min: 2, max: 600, unit: 'seconds' }), { advanced: true })),
      card('Teams', null,
        F('pco.hideDeclined', 'Hide people who declined', null, () => toggle('pco.hideDeclined'))),
    ] },
    { id: 'mics', title: 'Mic assignments', intro: 'Where the dashboard finds who has which microphone.', render: () => [
      card('Source', null,
        F('mics.source', 'Read mic assignments from', null, () => select('mics.source', [['note', 'A plan note (one mic per line, like "HH 1: Hannah")'], ['team', 'A team whose positions are the mics'], ['positions', 'Positions with mic-like names, on any team'], ['none', 'Nowhere (hide the mic panel)']])),
        F('mics.noteCategory', 'Plan note category', 'The plan note category that holds the mic list.', () => textInput('mics.noteCategory', { suggest: opts.planNoteCategories }), { showIf: () => get('mics.source') === 'note' }),
        F('mics.team', 'Team', 'Each position on this team is a mic, e.g. "HH 1".', () => textInput('mics.team', { suggest: opts.teams }), { showIf: () => get('mics.source') === 'team' }),
        F('mics.hideMicTeamFromScheduled', 'Hide that team from team lists', 'So the same names don’t appear twice.', () => toggle('mics.hideMicTeamFromScheduled'), { showIf: () => get('mics.source') === 'team' }),
        F('mics.positionPattern', 'Words that mean "mic"', 'Positions whose names contain any of these words, separated by |.', () => textInput('mics.positionPattern'), { showIf: () => get('mics.source') === 'positions' })),
    ] },
    { id: 'shure', title: 'Wireless mics', intro: 'Battery and signal from Shure (QLXD, SLXD) and Sennheiser (EW-DX) receivers on the network, next to each mic in the mic assignments. Name each receiver channel like its mic label (e.g. "HH 1").', render: () => [
      card('Shure receivers', 'QLXD4, SLXD4 and SLXD4D.',
        F('shure.receivers', 'Receivers', 'The IP address of each receiver. Use Test to check one.', () => rxRows('shure.receivers', 'shure', '192.168.1.50')),
        F('shure.showUnassigned', 'Show unassigned receivers', 'List receiver channels that aren’t in this week’s mic assignments under "Other wireless".', () => toggle('shure.showUnassigned')),
        F('shure.lowBatteryBars', 'Low battery warning at', 'The row gets a red outline at or below this many bars.', () => textInput('shure.lowBatteryBars', { type: 'number', min: 0, max: 5, unit: 'bars' })),
        F('shure.pollSeconds', 'Check every', null, () => textInput('shure.pollSeconds', { type: 'number', min: 1, max: 600, unit: 'seconds' }), { advanced: true }),
        F('shure.port', 'Control port', 'Shure’s default is 2202.', () => textInput('shure.port', { type: 'number', min: 1, max: 65535 }), { advanced: true })),
      card('Sennheiser receivers', 'EW-DX EM 2, EM 2 Dante and EM 4 Dante. In Sennheiser Control Cockpit or WSM, open each receiver’s Access settings, turn on 3rd party access → Secure (SSCv2) and set a 3rd-party password (the user is always “api”). Use the same password on every receiver.',
        F('sennheiser.password', '3rd-party password', 'The password set for 3rd-party access (not the device password). Saved with the other secrets; never shown again.', () => secret('sennheiser.password')),
        F('shure.sennheiser', 'Receivers', 'The IP address of each receiver. Use Test to check one.', () => rxRows('shure.sennheiser', 'sennheiser', '192.168.1.60')),
        F('shure.sennheiserPollSeconds', 'Check every', null, () => textInput('shure.sennheiserPollSeconds', { type: 'number', min: 1, max: 60, unit: 'seconds' }), { advanced: true })),
      card('Matching', 'Only needed when a receiver channel name can’t match the mic label.',
        F('shure.map', 'Match mic labels to channels', null, () => {
          const m = get('shure.map') || {};
          const list = tagsUi.shureMapRows || (tagsUi.shureMapRows = Object.entries(m).map(([label, target]) => ({ label, target })));
          return rows(list, [{ key: 'label', label: 'Mic label', placeholder: 'Pastor Headset' },
                             { key: 'target', label: 'Receiver channel', placeholder: '192.168.1.51:1', suggest: (devOpts().shureChannels || []).map(c => ({ value: c.id, label: c.name })) }],
            (l, rr) => { const o = {}; l.forEach(r => { if (r.label) o[r.label] = r.target || ''; }); set('shure.map', o); if (rr) render(); },
            { addLabel: '+ Add match', newRow: { label: '', target: '' } });
        })),
    ] },
    { id: 'prodcom', title: 'Comms transcript', intro: 'A live transcript of your comms channels, from ProdCom or from the dashboard’s own transcription (Apple’s on-device speech engine on this Mac).', render: () => {
      const src = get('comms.enabled') ? 'builtin' : get('prodcom.enabled') ? 'prodcom' : 'off';
      const pick = v => { set('prodcom.enabled', v === 'prodcom'); set('comms.enabled', v === 'builtin'); render(); };
      const remote = remoteCampus();
      return [
      card('Source', null,
        F(null, 'Transcript from', 'ProdCom: an app you run separately. Built-in: the dashboard listens to your comms channels itself (a Mac with macOS 14 or newer; macOS 26 recommended).', () => seg([['off', 'Off'], ['prodcom', 'ProdCom'], ['builtin', 'Built-in']], src, pick))),
      src === 'prodcom' ? card('ProdCom', 'In ProdCom: Settings → Application API → Enable.',
        F('prodcom.host', 'Computer address', 'The Mac or iPad running ProdCom. 127.0.0.1 if it’s this computer.', () => textInput('prodcom.host')),
        F('prodcom.port', 'Port', 'ProdCom’s default is 24480.', () => textInput('prodcom.port', { type: 'number', min: 1, max: 65535 })),
        F('prodcom.apiKey', 'API key', 'Only if "Require Authentication" is on in ProdCom.', () => secret('prodcom.apiKey')),
        F(null, 'Check it', null, () => testButton('prodcom', () => ({ host: get('prodcom.host'), port: get('prodcom.port'), apiKey: get('prodcom.apiKey') })))) : null,
      src === 'builtin' ? card('Speech engine', 'Apple’s speech engine runs on this Mac, offline. The first time, the dashboard builds a small helper for it (needs the Xcode command line tools) and the Mac asks to allow Speech Recognition.',
        F('comms.language', 'Language', 'e.g. en-US, en-GB, es-US, es-MX, pt-BR, fr-FR.', () => textInput('comms.language', { placeholder: 'en-US', suggest: ['en-US', 'en-GB', 'en-AU', 'es-US', 'es-MX', 'es-ES', 'pt-BR', 'fr-FR', 'de-DE', 'ko-KR', 'zh-CN', 'ja-JP'] })),
        F(null, 'Check it', remote ? `Runs on ${remote.name}’s Mac.` : null, () => testButton('comms', () => ({ language: get('comms.language') }))),
        F(null, 'Build the engine', 'Only needed after an update, or if the check says it isn’t built. Takes up to a minute.', () => testButton('comms-build', () => ({ language: get('comms.language') }), 'Build now'))) : null,
      src === 'builtin' ? card('Channels', 'One per comms channel: the audio device and which of its channels carries it (e.g. a Dante Virtual Soundcard channel), or an intercom channel (each line then says who was talking). Each channel is transcribed separately.',
        F('comms.channels', 'Channels', null, commsChannelsEditor, { wide: true }),
        F(null, 'Levels now', 'Noise gate: noise, hum and pops below this level aren’t sent to the speech engine, so a quiet channel stops showing “…” as if someone were talking. Watch the level here while nobody talks and while someone does, and set the gate in between (e.g. noise at -70 and speech at -35: try -55). Blank = off. Applies after Save & apply.', commsLevelsBox)) : null,
      src === 'builtin' ? card('Keywords', 'Highlight words on the TVs, or hide them (shown as ****). Whole words: “sound” isn’t found in “sounds”; add * for more, e.g. “sound*” (sounds, soundcheck) or “*check” (soundcheck, mic check). Capital letters don’t matter. For alerts that flash the screen, use Alerts.',
        F('comms.keywords', 'Keywords', null, () => {
          const list = clone(get('comms.keywords') || []);
          return rows(list, [
            { key: 'text', label: 'Word or phrase', width: '1.4fr', placeholder: 'e.g. haze' },
            { key: 'mode', label: 'Show it', type: 'select', width: '1fr', options: [['highlight', 'Highlighted'], ['hide', 'Hidden (****)']] },
            { key: 'color', label: 'Color', type: 'select', width: '0.9fr', options: COMMS_COLORS },
            { key: 'channel', label: 'Channel', width: '1fr', placeholder: 'All', suggest: commsChannelNames() },
          ], (l, rr) => { set('comms.keywords', l); if (rr) render(); }, { addLabel: '+ Add keyword', newRow: { text: '', mode: 'highlight', color: '#FFD60A', channel: '' } });
        }, { wide: true })) : null,
      src === 'builtin' ? card('Word replacements', 'Whenever the engine hears the first, the transcript shows the second instead: names it gets wrong, or words to soften. Whole words only; capitals don’t matter. The engine is also told to expect the replacement words.',
        F('comms.replacements', 'Replacements', null, () => {
          const list = clone(get('comms.replacements') || []);
          return rows(list, [
            { key: 'from', label: 'When it hears', width: '1.3fr', placeholder: 'e.g. pastor john' },
            { key: 'to', label: 'Show instead', width: '1.3fr', placeholder: 'e.g. Pastor Jon' },
            { key: 'channel', label: 'Channel', width: '1fr', placeholder: 'All', suggest: commsChannelNames() },
          ], (l, rr) => { set('comms.replacements', l); if (rr) render(); }, { addLabel: '+ Add replacement', newRow: { from: '', to: '', channel: '' } });
        }, { wide: true }),
        F('comms.vocabulary', 'Names to expect', 'Other names and words the engine should listen for, e.g. your campuses, songs or people.', () => tags('comms.vocabulary', { placeholder: 'e.g. Main Campus' }))) : null,
      src !== 'off' ? card('Transcript', 'Which pages show the transcript is set under Pages.',
        F('prodcom.channels', 'Channels sent to the TVs', 'Channels left out never reach any TV. Use this for private channels.', () => tags('prodcom.channels', { mode: 'allIfEmpty', allLabel: 'All channels', suggest: src === 'builtin' ? commsChannelNames() : devOpts().prodcomChannels, suggestLabel: 'Channels:' })),
        F('prodcom.dashboardLines', 'Lines in the bottom strip', null, () => textInput('prodcom.dashboardLines', { type: 'number', min: 1, max: 30, unit: 'lines' })),
        F('prodcom.productionLines', 'Lines in the big panel', null, () => textInput('prodcom.productionLines', { type: 'number', min: 1, max: 500, unit: 'lines' })),
        src === 'builtin' && !remote ? F(null, 'This computer’s transcript', 'Save it as a text file with times, or clear it from every screen.', () => h('div', { class: 'inline' },
          h('a', { class: 'btn small', href: '/api/admin/comms-export' }, 'Export'),
          h('button', { type: 'button', class: 'btn small danger', onclick: async () => { if (confirm('Clear the transcript from every screen?')) { await api('comms-clear', {}); alert('Cleared.'); } } }, 'Clear'))) : null) : null,
      ];
    } },
    { id: 'audio', get title() { return campusMode() ? 'Audio between campuses' : 'Audio'; },
      get intro() { return campusMode() ? 'Share audio between campuses over the campus link: e.g. the main campus’s Director comms to Campus A and Campus B, and their talkback back to the main campus. Each campus chooses what to send, and what to play out of which audio output.'
        : 'Connect audio inputs and outputs to the intercom: e.g. bridge a hardware intercom (its partyline in, the intercom channel back out to it), add a talkback mic, or feed program audio into a channel.'; },
      render: renderAudio },
    { id: 'spl', title: 'SPL meter', intro: 'Sound level from an audio input on this computer (line-in, USB interface or Dante Virtual Soundcard). Needs ffmpeg installed.', render: () => [
      card('Audio inputs', 'Up to 4 measurement mics. Each box below picks which input it reads.',
        F('spl.enabled', 'Use the SPL meter', null, () => toggle('spl.enabled')),
        F('spl.inputs', 'Inputs', (devOpts().audioDevices || []).length ? 'Calibration: 0 means not calibrated yet (readings show as dBFS). Use "Calibrate now" below.'
            : 'No audio devices found. Is ffmpeg installed? You can still type a device.', inputsEditor, { showIf: () => get('spl.enabled') }),
        F('spl.ffmpegPath', 'ffmpeg location', 'Only if ffmpeg isn’t found automatically.', () => textInput('spl.ffmpegPath', { placeholder: 'ffmpeg' }), { advanced: true }),
        F(null, 'Check ffmpeg', null, () => testButton('ffmpeg', () => ({ ffmpegPath: get('spl.ffmpegPath') })), { showIf: () => get('spl.enabled') })),
      card('Calibration', 'Makes the numbers match a real SPL meter. Set each input’s gain first and don’t change it afterwards.',
        F(null, 'Calibrate now', 'Play pink noise (or use a 94 dB calibrator) at the mic, type what your reference meter reads, and click Set.', calibrator),
        F('spl.warnMargin', 'Turn amber this close to a limit', null, () => textInput('spl.warnMargin', { type: 'number', min: 0, max: 30, unit: 'dB' }))),
      card('Boxes', 'Up to 6 level boxes. Pages use these unless they have their own (see Pages).',
        F('spl.boxes', 'Level boxes', null, () => {
          const list = clone(get('spl.boxes') || []);
          return rows(list, boxCols(), (l, rr) => { set('spl.boxes', cleanBoxes(l)); if (rr) render(); },
            { cards: true, max: 6, addLabel: '+ Add box', newRow: { type: 'slow', weighting: 'A', limit: 95 } });
        }, { wide: true })),
    ] },
    { id: 'band', title: 'Band director', intro: 'A page (/band) for balancing the band director and musician talkback mics with the RESI band director feed, on a Yamaha TF mixer (TF1, TF3, TF5 or TF-RACK) that merges them into one channel for the SQ. The page moves the TF’s input faders and mutes (the trims); the SQ’s band director channel stays the master. It uses the Controls PIN.', render: renderBand },
    { id: 'alerts', title: 'Alerts', intro: 'Flash a colored border and a banner on the pages that show an alert. An alert is set off by keywords (in the notes or description of the item that is NOW or NEXT in Services Live, a chat message, or the comms transcript), by a ProPresenter timer reaching a time, or by a cue button the producer presses in the Controls (like a theatre cue light; the pages answer with Acknowledge).', render: () => [
      card('Alerts', 'Each page chooses which alerts it shows (under Pages). Note and description alerts appear while a Services Live session is running; chat and transcript alerts appear any time.',
        F('keywordAlerts', 'Alerts', 'Name: shown in the banner. Trigger: Keywords (below), Timer (a ProPresenter timer reaching the time in At: a countdown at or below it, an elapsed timer at or past it; up until the timer is stopped or reset), Cue (a button in the producer’s Controls → Cues that shows it and clears it; two-step cues show STANDBY, then GO, each in its own color; pages answer with Acknowledge, shown to the producer as a ✓), or Chat (an urgent chat message, or the Alert button beside Send, on the channels you list; blank = all; up as long as chat alerts stay up). Keywords: separate with commas; whole words, ignoring capital letters (“sound” isn’t found in “sounds”); add * for more: “sound*” starts with sound, “*check” ends with check. Look in: item notes and descriptions are checked on the NOW / NEXT item (When); chat messages and finished transcript lines set the alert off as they arrive. Note categories / channels: blank = all; a chat message or transcript line matches when its channel is listed. Stage message / layout (optional): while the alert is on, ProPresenter’s stage display shows this message and/or switches to this stage layout (on one stage screen, or all); both go back when the alert ends. In the message, {alert} is the alert’s name, {item} the item that set it off, {text} the chat or transcript line.', () => {
          const SRC = [['notes', 'Notes'], ['description', 'Description'], ['chat', 'Chat'], ['prodcom', 'Transcript']];
          const list = tagsUi.alertRows || (tagsUi.alertRows = (get('keywordAlerts') || []).map(a => ({
            name: a.name || '', trigger: a.trigger || 'keyword', cueMode: a.cueMode || 'go', standbyColor: a.standbyColor || 'orange', goColor: a.goColor || 'green', timer: a.timer || '', timerAt: a.timerAt == null ? '' : String(a.timerAt), keywords: (a.keywords || []).join(', '),
            sources: SRC.map(x => x[0]).filter(x => (a.sources && a.sources.length ? a.sources : ['notes']).includes(x)),
            when: a.when || 'both', color: a.color || 'red', categories: (a.categories || []).join(', '),
            channels: [...new Set([...(a.channels || []), ...(a.chatChannels || [])])].join(', '), from: a.from || 'here',
            stageMessage: a.stageMessage || '', stageLayout: a.stageLayout || '', stageScreen: a.stageScreen || '' })));
          const hubName = campusMode() ? ((work.campuses.find(c => c.id === work.thisCampus) || {}).name || 'Main campus') : '';
          const feed = r => r.trigger === 'chat' || ((!r.trigger || r.trigger === 'keyword') && (r.sources.includes('chat') || r.sources.includes('prodcom')));
          const split = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
          return rows(list, [
            { key: 'name', label: 'Name', width: '1fr', placeholder: 'e.g. Baptism' },
            { key: 'trigger', label: 'Trigger', type: 'select', width: '0.9fr', options: [['keyword', 'Keywords'], ['timer', 'Timer'], ['cue', 'Cue (button)'], ['chat', 'Chat (urgent message)']] },
            { key: 'cueMode', label: 'Fire', type: 'select', width: '1.2fr', options: [['go', 'One step (tap on, tap off)'], ['standby', 'Two steps (standby, then GO)']], enabled: r => r.trigger === 'cue' },
            { key: 'timer', label: 'Timer', type: 'pick', width: '1fr', blank: '— pick a timer —', options: () => opts.timers || [], offline: 'Timer name (ProPresenter isn’t connected)', enabled: r => r.trigger === 'timer' },
            { key: 'timerAt', label: 'At (m:ss)', width: '0.6fr', placeholder: '2:00', enabled: r => r.trigger === 'timer' },
            { key: 'keywords', label: 'Keywords (whole words; sound* = starts with)', width: '1.4fr', placeholder: 'baptism, baptiz*', enabled: r => !r.trigger || r.trigger === 'keyword' },
            { key: 'sources', label: 'Look in', type: 'checks', width: '1.5fr', span: 2, options: SRC, enabled: r => !r.trigger || r.trigger === 'keyword' },
            { key: 'when', label: 'When (notes / description)', type: 'select', width: '1fr', options: [['both', 'Now or next'], ['now', 'Now only'], ['next', 'Next only']], enabled: r => !r.trigger || r.trigger === 'keyword' },
            { key: 'color', label: 'Color', type: 'select', width: '0.8fr', options: [['red', 'Red'], ['amber', 'Amber'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['green', 'Green'], ['blue', 'Blue'], ['purple', 'Purple'], ['white', 'White']], enabled: r => !(r.trigger === 'cue' && r.cueMode === 'standby') },
            { key: 'standbyColor', label: 'Standby color', type: 'select', width: '0.8fr', options: [['red', 'Red'], ['amber', 'Amber'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['green', 'Green'], ['blue', 'Blue'], ['purple', 'Purple'], ['white', 'White']], enabled: r => r.trigger === 'cue' && r.cueMode === 'standby' },
            { key: 'goColor', label: 'GO color', type: 'select', width: '0.8fr', options: [['red', 'Red'], ['amber', 'Amber'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['green', 'Green'], ['blue', 'Blue'], ['purple', 'Purple'], ['white', 'White']], enabled: r => r.trigger === 'cue' && r.cueMode === 'standby' },
            { key: 'categories', label: 'Note categories', type: 'multi', span: 2, width: '1fr', options: () => opts.itemNoteCategories || [], offline: 'All (Planning Center isn’t connected: type names, separated by commas)', enabled: r => (!r.trigger || r.trigger === 'keyword') && r.sources.includes('notes') },
            { key: 'channels', label: 'Chat / transcript channels', type: 'multi', span: 2, width: '1fr', enabled: feed,
              options: r => [...(r.trigger === 'chat' || (r.sources || []).includes('chat') ? (get('chat.channels') || []).map(c => c && c.name) : []),
                             ...(r.trigger !== 'chat' && (r.sources || []).includes('prodcom') ? [...(opts.prodcomChannels || []), ...(get('comms.channels') || []).map(c => c && c.name)] : [])].filter(Boolean),
              offline: 'All (type names, separated by commas)' },
            ...(campusMode() ? [{ key: 'from', label: 'Campus (notes, description, transcript)', type: 'select', width: '1.1fr',
              options: [['here', 'Each campus’s own'], ['main', `${hubName}’s (delayed at the others)`], ['both', 'Both']] }] : []),
            { key: 'stageMessage', label: 'Stage message (optional)', width: '1.3fr', placeholder: 'e.g. {alert}: {item}' },
            { key: 'stageLayout', label: 'Stage layout (optional)', type: 'pick', width: '1fr', blank: 'No change', options: () => opts.stageLayouts || [], offline: 'Layout name (ProPresenter isn’t connected)' },
            { key: 'stageScreen', label: 'Stage screen', type: 'pick', width: '0.9fr', blank: 'All stage screens', options: () => opts.stageScreens || [], offline: 'All (or type a screen name)', enabled: r => !!String(r.stageLayout || '').trim() },
          ], (l, rr) => {
            set('keywordAlerts', l.map(r => ({ name: r.name, ...(r.trigger && r.trigger !== 'keyword' ? { trigger: r.trigger } : {}), ...(r.trigger === 'timer' ? { timer: String(r.timer || '').trim(), timerAt: String(r.timerAt || '0').trim() } : {}), ...(r.trigger === 'cue' && r.cueMode === 'standby' ? { cueMode: 'standby', standbyColor: r.standbyColor || 'orange', goColor: r.goColor || 'green' } : {}), keywords: split(r.keywords), sources: r.sources.length ? r.sources : ['notes'], when: r.when, color: r.color,
                                              categories: split(r.categories), channels: split(r.channels), ...(r.from && r.from !== 'here' ? { from: r.from } : {}),
                                              ...(String(r.stageMessage || '').trim() ? { stageMessage: String(r.stageMessage).trim() } : {}),
                                              ...(String(r.stageLayout || '').trim() ? { stageLayout: String(r.stageLayout).trim(), stageScreen: String(r.stageScreen || '').trim() } : {}) })));
            if (rr) render();
          }, { cards: true, addLabel: '+ Add alert', newRow: { name: '', trigger: 'keyword', cueMode: 'go', standbyColor: 'orange', goColor: 'green', timer: '', timerAt: '', keywords: '', sources: ['notes'], when: 'both', color: 'red', categories: '', channels: '', from: 'here', stageMessage: '', stageLayout: '', stageScreen: '' } });
        }, { wide: true }),
        F('keywordChatSeconds', 'Chat & transcript alerts stay up for', 'How long an alert set off by a chat message or transcript line shows.', () => textInput('keywordChatSeconds', { type: 'number', min: 5, max: 3600, unit: 'seconds' })),
        F('keywordItemSeconds', 'Item note alerts stay up for', 'How long an alert set off by the NOW or NEXT item’s notes or description shows, from when that item comes up. 0 = for as long as the item is NOW / NEXT. Any alert can also be cleared with its Dismiss button.', () => textInput('keywordItemSeconds', { type: 'number', min: 0, max: 3600, unit: 'seconds' })),
        F('keywordTimerSeconds', 'Timer alerts stay up for', 'How long an alert set off by a ProPresenter timer shows, from when the timer reaches its time. 0 = until the timer is stopped or reset. Any alert can also be cleared with its Dismiss button.', () => textInput('keywordTimerSeconds', { type: 'number', min: 0, max: 3600, unit: 'seconds' })),
        F('cueOnSeconds', 'A one-step cue shows for', 'After this long a one-step cue clears by itself. 0 = until the producer taps it off.', () => textInput('cueOnSeconds', { type: 'number', min: 0, max: 3600, unit: 'seconds' })),
        F('cueGoSeconds', 'A two-step cue’s GO shows for', 'After this long the GO clears by itself (the producer can also clear it sooner).', () => textInput('cueGoSeconds', { type: 'number', min: 1, max: 600, unit: 'seconds' })),
        F('keywordFlashSeconds', 'Flash for', '0 = keep flashing while the alert is up. Otherwise flash this long, then show a steady border.', () => textInput('keywordFlashSeconds', { type: 'number', min: 0, max: 3600, unit: 'seconds' }))),
    ] },
    { id: 'intercom', title: 'Intercom', intro: 'Talk and listen on comms channels from dashboard pages and phones (/comms). Stations decide who can talk or only listen on each channel. Speech quality, like a phone call.', render: renderIntercom },
    { id: 'chat', title: 'Chat', intro: 'People send messages from /chat on a phone, tablet or laptop. The TVs show them. Each page chooses which channels it shows (under Pages).', render: () => [
      card('Chat', null,
        F('chat.enabled', 'Use chat', null, () => toggle('chat.enabled')),
        F(null, 'Chat page', 'Share this address with your team. It works best added to a phone’s home screen.', () =>
          h('div', { class: 'inline' }, h('span', { class: 'page-head' }, h('span', { class: 'addr' }, `http://<this computer>:${get('port')}/chat`)),
            h('a', { class: 'btn small', href: '/chat', target: '_blank', rel: 'noopener' }, 'Open chat ↗')), { showIf: () => get('chat.enabled') }),
        F('chat.pin', 'Chat PIN', 'People enter this once on /chat before they can post. Recommended: without it, anyone on the church wifi can post to the screens.',
          () => h('div', { class: 'ctl' }, textInput('chat.pin', { placeholder: 'No PIN' }),
            !get('chat.pin') ? h('div', { class: 'empty-hint' }, 'No PIN set: anyone on the network can post.') : null), { showIf: () => get('chat.enabled') }),
        F('chat.alertSeconds', 'Urgent messages flash the chat box for', 'An urgent message, or the red Alert button beside Send, flashes the chat box (with who sent it) on the pages that show that channel, until this time is up or someone clicks the box. For a full alert (banner and border) on any page, add an alert with the trigger “Chat” under Alerts.', () => textInput('chat.alertSeconds', { type: 'number', min: 3, max: 600, unit: 'seconds' }), { showIf: () => get('chat.enabled') }),
        F('chat.keepHours', 'Clear messages after', null, () => textInput('chat.keepHours', { type: 'number', min: 1, max: 168, unit: 'hours' }), { showIf: () => get('chat.enabled') }),
        F(null, 'Clear chat now', 'Removes every message from every screen.', () => {
          const b = h('button', { type: 'button', class: 'btn small danger', onclick: async () => {
            if (!confirm('Delete all chat messages now?')) return;
            await api('chat-clear', {}); b.textContent = 'Cleared ✓';
          } }, 'Clear all messages');
          return b;
        }, { showIf: () => get('chat.enabled') })),
      card('Channels', 'Like rooms: e.g. All Crew, Audio, Video, Lighting, Stage.',
        F('chat.channels', 'Channels', null, () => {
          const list = tagsUi.chatRows || (tagsUi.chatRows = (get('chat.channels') || []).map(c => ({ name: c.name || '', color: c.color || 'blue', shared: c.allCampuses ? ['all'] : [] })));
          return rows(list, [
            { key: 'name', label: 'Channel name', width: '1.5fr', placeholder: 'e.g. Audio' },
            { key: 'color', label: 'Color', type: 'select', width: '1fr', options: [['blue', 'Blue'], ['green', 'Green'], ['purple', 'Purple'], ['amber', 'Amber'], ['red', 'Red'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['teal', 'Teal'], ['pink', 'Pink'], ['white', 'White']] },
            ...(campusMode() ? [{ key: 'shared', label: 'Campuses', type: 'checks', width: '1fr', options: [['all', 'All campuses']] }] : []),
          ], (l, rr) => { set('chat.channels', l.map(r => ({ name: r.name, color: r.color, ...((r.shared || []).includes('all') ? { allCampuses: true } : {}) }))); if (rr) render(); },
            { addLabel: '+ Add channel', newRow: { name: '', color: 'blue' } });
        }),
        F('chat.positions', 'Positions', 'The positions people pick from on /chat (they can also type their own).', () => tags('chat.positions', { ordered: true, suggest: opts.positions, suggestLabel: 'From your Planning Center plan:', placeholder: 'e.g. Producer' }))),
    ] },
    { id: 'pages', title: 'Pages', intro: 'Each TV opens one page. Choose what each page shows.', render: renderPages },
    { id: 'security', title: 'Password & backups', intro: 'Every save keeps a copy of the previous settings. Restore one if something goes wrong.', render: renderSecurity },
  ];
  // Logo: read the picture in the browser, shrink big ones (keeping transparency), keep it in the settings
  function logoField() {
    const cur = get('logo.data') || '';
    const msg = h('div', { class: 'test-out hidden' });
    const say = (t, bad) => { msg.textContent = t; msg.className = 'test-out ' + (bad ? 'bad' : 'ok'); };
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,.png,.jpg,.jpeg,.gif,.webp,.svg', class: 'hidden', onchange: e => {
      const f = e.target.files && e.target.files[0]; e.target.value = '';
      if (!f) return;
      if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(f.type)) return say('Choose a PNG, JPEG, GIF, WebP or SVG picture.', true);
      const rd = new FileReader();
      rd.onerror = () => say('Couldn’t read that file.', true);
      rd.onload = () => {
        const url = rd.result;
        if (f.type === 'image/svg+xml') {
          if (url.length > 900e3) return say('That SVG is too big (keep it under about 600 KB).', true);
          set('logo.data', url); return render();
        }
        const img = new Image();
        img.onerror = () => say('That file isn’t a picture this browser can read.', true);
        img.onload = () => {
          // Big enough for a 4K screen's header, small enough to keep the settings quick
          const k = Math.min(1, 400 / img.naturalHeight, 1600 / img.naturalWidth);
          let out = url;
          if (k < 1 || url.length > 900e3) {
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
            const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
            out = c.toDataURL('image/png');
            if (out.length > 900e3) out = c.toDataURL('image/webp', 0.9);
          }
          if (out.length > 900e3) return say('That picture is too big even after shrinking it. Try a smaller PNG.', true);
          set('logo.data', out); if (!get('logo.size')) set('logo.size', 'medium'); render();
        };
        img.src = url;
      };
      rd.readAsDataURL(f);
    } });
    return h('div', { class: 'logo-field' },
      cur ? h('div', { class: 'logo-preview' }, h('img', { src: cur, alt: 'Logo' })) : h('div', { class: 'muted' }, 'No logo yet.'),
      h('div', { class: 'inline' },
        h('button', { type: 'button', class: 'btn small', onclick: () => input.click() }, cur ? 'Change…' : 'Choose a picture…'),
        cur ? h('button', { type: 'button', class: 'btn small', onclick: () => { set('logo.data', ''); render(); } }, 'Remove') : null),
      input, msg);
  }

  // Shure receivers: whether each one answers, checked when the section is shown (and by its Test button)
  const shureStat = {};
  // Receivers (Shure and Sennheiser): whether each one answers, checked when the section is shown and by Test.
  // key = "shure|10.0.0.5" or "sennheiser|10.0.0.6"
  function paintShure(host, only) {
    const c = shureStat[host];
    (only ? [only] : document.querySelectorAll('.rx-stat')).forEach(el => {
      if (el.getAttribute('data-host') !== host) return;
      el.className = 'rx-stat ' + (!c ? '' : c.state);
      el.textContent = !c ? '' : c.state === 'checking' ? 'Checking…' : c.state === 'ok' ? '● Reachable' + (c.model ? ' · ' + c.model : '') : '● Not reachable';
      el.title = c && c.msg || '';
    });
  }
  function checkShure(key, show) {
    const [kind, host] = key.indexOf('|') > 0 ? key.split('|') : ['shure', key];
    if (!host) return;
    if (shureStat[key] && shureStat[key].state === 'checking') return;
    shureStat[key] = { state: 'checking', at: Date.now() }; paintShure(key);
    const hard = new Promise(res => setTimeout(() => res({ ok: false, message: 'The dashboard didn’t answer within 9 seconds' }), 9000));
    const config = kind === 'sennheiser' ? { host, password: get('sennheiser.password') || '' } : { host, port: get('shure.port') };
    Promise.race([api('test', { what: kind, config }), hard]).catch(e => ({ ok: false, message: e.message }))
      .then(t => { shureStat[key] = { state: t.ok ? 'ok' : 'bad', model: t.model || '', msg: t.message, at: Date.now() }; paintShure(key); if (show) alert(t.message); });
  }
  // A receiver list with a status and Test button on each row
  function rxRows(path, kind, placeholder) {
    const list = (get(path) || []).map(r => ({ host: typeof r === 'string' ? r : (r && r.host) || '' }));
    return rows(list, [{ key: 'host', label: 'Receiver IP address', placeholder }],
      (l, rr) => { set(path, l.map(r => ({ host: r.host }))); if (rr) render(); },
      { addLabel: '+ Add receiver', newRow: { host: '' }, extra: r => {
        const key = kind + '|' + String(r.host || '').trim();
        const st = h('span', { class: 'rx-stat', 'data-host': key });
        const b = h('button', { type: 'button', class: 'icon', title: 'Test this receiver', onclick: () => checkShure(kind + '|' + String(r.host || '').trim(), true) }, 'Test');
        if (String(r.host || '').trim()) { const c = shureStat[key]; if (!(c && Date.now() - c.at < 60e3)) checkShure(key); paintShure(key, st); }
        return h('span', { class: 'rx-extra' }, st, b); } });
  }

  // For error messages: setting path -> its label (filled as fields are shown)
  const FIELD_LABELS = { port: 'Web port', 'propresenter.port': 'ProPresenter port', 'pco.holdHours': 'Keep showing a plan for',
    'shure.receivers': 'Receivers', 'spl.boxes': 'Level boxes', 'spl.inputs': 'Audio inputs', 'prodcom.port': 'ProdCom port' };

  // ------------------------------------------------------------ intercom
  function renderIntercom() {
    const chans = clone(get('intercom.channels') || []).map(x => ({ ...x, campuses: x.shared ? ['all'] : [] })), groups = clone(get('intercom.groups') || []), stations = clone(get('intercom.stations') || []);
    const names = chans.map(c => c && c.name).filter(Boolean);
    const COLORS = [['#4EA1FF', 'Blue'], ['#34D17A', 'Green'], ['#C77DFF', 'Purple'], ['#FF8A1F', 'Orange'], ['#FF4D4F', 'Red'], ['#FFD60A', 'Yellow'], ['#2DD4BF', 'Teal'], ['#FF6FB5', 'Pink']];
    const setStations = () => set('intercom.stations', stations);
    // Stations: a row per station, a column per channel (Off / Listen / Talk), and the groups it may use
    const grid = h('div', { class: 'ic-grid' });
    const drawGrid = () => {
      grid.replaceChildren(h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Station'), names.map(n => h('th', null, n)), h('th', null, 'Groups'), h('th', { title: 'Offered on the /comms phone page. Turn off for stations only pages use, e.g. a green room screen.' }, 'Phone page'), h('th'))),
        h('tbody', null, stations.map((st, i) => {
          const perm = n => ((st.channels || []).find(p => p && String(p.channel).toLowerCase() === n.toLowerCase()) || {}).mode || 'off';
          return h('tr', null,
            h('td', null, h('input', { type: 'text', value: st.name || '', placeholder: 'e.g. Producer', oninput: e => { st.name = e.target.value; setStations(); } })),
            names.map(n => h('td', null, h('select', { onchange: e => {
              st.channels = (st.channels || []).filter(p => p && String(p.channel).toLowerCase() !== n.toLowerCase());
              if (e.target.value !== 'off') st.channels.push({ channel: n, mode: e.target.value });
              setStations();
            } }, [['off', '—'], ['listen', 'Listen'], ['talk', 'Talk']].map(([v, l]) => h('option', { value: v, selected: perm(n) === v ? true : null }, l))))),
            h('td', null, h('span', { class: 'checks' }, groups.filter(g => g && g.name).map(g => h('label', null,
              h('input', { type: 'checkbox', checked: (st.groups || []).includes(g.name), onchange: e => {
                st.groups = (st.groups || []).filter(x => x !== g.name); if (e.target.checked) st.groups.push(g.name); setStations(); } }), ' ' + g.name)))),
            h('td', null, h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: !st.hidden, onchange: e => { if (e.target.checked) delete st.hidden; else st.hidden = true; setStations(); } }), h('span', { class: 'track' }))),
            h('td', null, h('button', { type: 'button', class: 'icon del', title: 'Remove', onclick: () => { stations.splice(i, 1); setStations(); render(); } }, '✕')));
        }))),
        h('div', null, h('button', { type: 'button', class: 'btn small', onclick: () => { stations.push({ name: '', channels: names.map(n => ({ channel: n, mode: 'listen' })), groups: [] }); setStations(); render(); } }, '+ Add station')));
    };
    drawGrid();
    const certOut = h('div', { class: 'test-out hidden' });
    return [
      card('Intercom', null,
        F('intercom.enabled', 'Use the intercom', null, () => toggle('intercom.enabled')),
        F('intercom.pin', 'Intercom PIN', 'Asked once on each phone or screen before it can join. Leave blank for none (anyone on your network could then listen and talk).', () => secret('intercom.pin')),
        F(null, 'Phone page', 'Phones and laptops open this, pick their station and type their name. Use headphones or a headset so the mic doesn’t pick up what you hear.', () =>
          h('div', { class: 'inline' }, h('span', { class: 'page-head' }, h('span', { class: 'addr' }, `http://<this computer>:${get('port')}/comms`)),
            h('a', { class: 'btn small', href: '/comms', target: '_blank', rel: 'noopener' }, 'Open ↗')), { showIf: () => get('intercom.enabled') })),
      card('Channels', campusMode() ? '“All campuses” channels are shared with the other campuses over the campus link: everyone on that channel at every campus hears each other.' : null,
        F('intercom.channels', 'Channels', null, () => rows(chans, [
          { key: 'name', label: 'Channel', width: '1.4fr', placeholder: 'e.g. Stage' },
          { key: 'color', label: 'Color', type: 'select', width: '1fr', options: COLORS },
          ...(campusMode() ? [{ key: 'campuses', label: 'Campuses', type: 'checks', width: '1fr', options: [['all', 'All campuses']] }] : []),
        ], (l, rr) => { set('intercom.channels', l.map(x => ({ name: x.name, color: x.color, ...((x.campuses || []).includes('all') ? { shared: true } : {}) }))); if (rr) render(); },
          { addLabel: '+ Add channel', newRow: { name: '', color: COLORS[chans.length % COLORS.length][0] } }), { wide: true })),
      card('Groups', 'A group talks on several channels at once, e.g. “All” for the producer. A station only talks on the group’s channels it may talk on.',
        F('intercom.groups', 'Groups', null, () => rows(groups, [
          { key: 'name', label: 'Group', width: '1fr', placeholder: 'e.g. All' },
          { key: 'channels', label: 'Channels', type: 'checks', width: '3fr', options: names.map(n => [n, n]) },
        ], (l, rr) => { set('intercom.groups', l); if (rr) render(); }, { addLabel: '+ Add group', newRow: { name: '', channels: [] } }), { wide: true })),
      card('Stations', 'Each dashboard page or phone joins as a station. For each channel: — (not on it), Listen, or Talk (talk and listen). Pages pick their station under Pages. Phone page: whether the station is offered on /comms (turn off for page-only stations like a green room screen).',
        F('intercom.stations', 'Stations', null, () => grid, { wide: true })),
      card('Secure address (for phone microphones)', 'Phones and other computers can only use their microphone on a secure (https) address; on the normal address they can listen but not talk. This dashboard computer itself can always talk at http://localhost.',
        F('https.enabled', 'Also serve a secure address', null, () => toggle('https.enabled')),
        F('https.port', 'Secure port', null, () => textInput('https.port', { type: 'number', min: 1, max: 65535 }), { showIf: () => get('https.enabled') }),
        F(null, 'Certificate', 'Create one on this computer (phones show a warning the first time; tap “Show details” → “visit this website”). Or, with Tailscale, run “tailscale cert” and put its files below for an address phones on Tailscale trust with no warning.', () => h('div', { class: 'ctl' },
          h('div', null, h('button', { type: 'button', class: 'btn small', onclick: async e => {
            e.target.disabled = true; certOut.className = 'test-out'; certOut.textContent = 'Creating…';
            try { const r = await api('make-cert', {}); certOut.className = 'test-out ' + (r.ok ? 'ok' : 'bad'); certOut.textContent = (r.ok ? '✓ ' : '✗ ') + r.message; }
            catch (er) { certOut.className = 'test-out bad'; certOut.textContent = '✗ ' + er.message; }
            e.target.disabled = false;
          } }, 'Create a certificate')), certOut), { showIf: () => get('https.enabled') }),
        F('https.cert', 'Certificate file', 'Leave blank for the one created above.', () => textInput('https.cert', { placeholder: 'certs/cert.pem' }), { showIf: () => get('https.enabled') && document.getElementById('advToggle').checked }),
        F('https.key', 'Key file', null, () => textInput('https.key', { placeholder: 'certs/key.pem' }), { showIf: () => get('https.enabled') && document.getElementById('advToggle').checked })),
    ];
  }

  // ------------------------------------------------------------ audio between campuses
  // Every campus's sends, as sources: { id: "<campus>.<send>", campus, campusId, name }
  function campusSends() {
    if (!campusMode()) return ((get('audio.sends') || []).filter(x => x && String(x.name || '').trim())
      .map(x => ({ id: `here.${slug(x.name)}`, campus: '', campusId: 'here', name: String(x.name).trim() })));
    return (work.campuses || []).flatMap(c => ((c.audio && c.audio.sends) || []).filter(x => x && String(x.name || '').trim())
      .map(x => ({ id: `${c.id || slug(c.name)}.${slug(x.name)}`, campus: c.name, campusId: c.id || slug(c.name), name: String(x.name).trim() })));
  }
  const editingCampusId = () => campusMode() && work.campuses[editCampus] ? work.campuses[editCampus].id || slug(work.campuses[editCampus].name) : 'here';
  const remoteOrHere = x => x.campusId === editingCampusId();
  const fmtDb = v => v == null ? '' : `${v} dBFS`;
  function audioStatusBox() {
    if (!campusMode()) {   // one campus: this computer's inputs and outputs
      const live = new Map((audioStatus.sources || []).map(x => [x.id, x]));
      return h('div', { 'data-audio-status': '', class: 'ctl' },
        campusSends().map(x => { const st = live.get(x.id); return h('div', null, h('span', { class: st && st.live ? 'test-out ok' : 'test-out bad' }, st && st.live ? '●' : '○'), ` ${x.name} `, h('span', { class: 'muted' }, st && st.live ? fmtDb(st.level) : 'no audio')); }),
        (audioStatus.outputs || []).map(o => h('div', null, h('span', { class: o.playing ? 'test-out ok' : 'test-out bad' }, o.playing ? '▶' : '■'), ` ${/^ic:/.test(o.source) ? 'Intercom: ' + o.source.slice(3) : o.source} → device ${o.device || 'default'}${o.error ? ` (${o.error})` : ''}`)));
    }
    const camp = work.campuses[editCampus] || {}, here = camp.id === work.thisCampus;
    const live = new Map((audioStatus.sources || []).map(x => [x.id, x]));
    const outs = here ? audioStatus.outputs || [] : (((linkStatus[camp.id] || {}).info || {}).audio || {}).outputs || [];
    const box = h('div', { 'data-audio-status': '', class: 'ctl' });
    const srcs = campusSends();
    box.append(h('div', { class: 'help' }, 'At the main campus:'));
    box.append(srcs.length ? h('div', null, srcs.map(x => {
      const st = live.get(x.id);
      return h('div', null, h('span', { class: st && st.live ? 'test-out ok' : 'test-out bad' }, st && st.live ? '●' : '○'), ` ${x.campus}: ${x.name} `,
        h('span', { class: 'muted' }, st && st.live ? fmtDb(st.level) : st && st.error ? `not arriving (${st.error})` : 'not arriving'));
    })) : h('div', { class: 'muted' }, 'No sends yet.'));
    if (((camp.audio && camp.audio.outputs) || []).length) {
      box.append(h('div', { class: 'help' }, `Playing at ${camp.name}:`));
      box.append(h('div', null, outs.length ? outs.map(o => h('div', null, h('span', { class: o.playing ? 'test-out ok' : 'test-out bad' }, o.playing ? '▶' : '■'),
        ` ${/^ic:/.test(o.source) ? 'Intercom: ' + o.source.slice(3) : (srcs.find(x => x.id === o.source) || { name: o.source }).name} → device ${o.device || 'default'}${o.error ? ` (${o.error})` : ''}`))
        : h('div', { class: 'muted' }, here ? 'Saved outputs start after Save & apply.' : `Waiting for ${camp.name}’s Mac to report.`)));
    }
    return box;
  }
  function renderAudio() {
    const single = !campusMode();
    const camp = single ? { name: '' } : work.campuses[editCampus] || {};
    const sends = clone(get('audio.sends') || []);
    const outputs = clone(get('audio.outputs') || []);
    const devs = devOpts().audioDevices || [], outs = devOpts().outputDevices || [];
    const inChoices = [['', 'System default'], ...devs.map(d => [d.value, d.label])];
    sends.forEach(x => { if (x.device && !inChoices.some(o => String(o[0]) === String(x.device))) inChoices.push([x.device, `${x.device} (current)`]); });
    const outChoices = [['', 'System default output'], ...outs.map(d => [d.value, d.label])];
    outputs.forEach(x => { if (x.device && !outChoices.some(o => String(o[0]) === String(x.device))) outChoices.push([x.device, `${x.device} (current)`]); });
    const others = campusSends().filter(x => !remoteOrHere(x));
    const icChans = get('intercom.enabled') ? (get('intercom.channels') || []).filter(x => x && x.name).map(x => x.name) : [];
    const srcChoices = [...(single ? [] : others.map(x => [x.id, `${x.campus}: ${x.name}`])), ...icChans.map(n => ['ic:' + n, `Intercom: ${n}`])];
    if (!srcChoices.length) srcChoices.push(['', single ? '(turn on the intercom and add channels first)' : '(no other campus sends anything yet)']);
    const toIc = clone(get('audio.toIntercom') || []);
    const allSends = campusSends().map(x => [x.id, single ? x.name : `${x.campus}: ${x.name}`]);
    return [
      card(single ? 'Audio inputs' : `Send from ${camp.name || 'this campus'}`, single ? 'Audio coming into this computer: an audio device and its input channel (e.g. a hardware intercom’s partyline on a Dante Virtual Soundcard channel, or a talkback mic).' : 'Audio this campus shares: an audio device and its input channel (e.g. a Dante Virtual Soundcard channel carrying a comms channel or a talkback mic).',
        F('audio.sends', single ? 'Inputs' : 'Sends', null, () => rows(sends, [
          { key: 'name', label: 'Name', width: '1.2fr', placeholder: 'e.g. Director' },
          devs.length ? { key: 'device', label: 'Audio device', type: 'select', width: '1.6fr', options: inChoices }
                      : { key: 'device', label: 'Audio device', width: '1.6fr', placeholder: 'System default' },
          { key: 'channel', label: 'Input channel', type: 'number', width: '0.6fr' },
        ], (l, rr) => { set('audio.sends', l); if (rr) render(); }, { addLabel: single ? '+ Add input' : '+ Add send', newRow: { name: '', device: '', channel: 1 } }), { wide: true })),
      card(single ? 'Play out' : `Play at ${camp.name || 'this campus'}`, (single ? 'Play an intercom channel' : 'Play another campus’s audio, or an intercom channel,') + ' out of an audio output here: into your comms system, a speaker or a headphone amp. “Both (1–2)” plays it on outputs 1 and 2; a number plays it only on that output of the device.',
        F('audio.outputs', 'Outputs', single ? 'An intercom channel played out leaves out audio fed in under “Into the intercom”, so a hardware intercom wired both ways doesn’t hear itself. Avoid other paths back in (e.g. a speaker near a mic that feeds the intercom), or people hear an echo.'
          : 'Careful with loops: if the main campus’s comms play into Campus A’s comms and Campus A’s comms are sent back into the main campus’s, people hear themselves with an echo. Send a talkback mic or a separate (4-wire) channel back, not the mix that has the other campus in it.', () => rows(outputs, [
          { key: 'source', label: 'Audio from', type: 'select', width: '1.5fr', options: srcChoices },
          outs.length ? { key: 'device', label: 'Audio output', type: 'select', width: '1.6fr', options: outChoices }
                      : { key: 'device', label: 'Audio output (number)', width: '1.6fr', placeholder: 'System default' },
          { key: 'channel', label: 'Output channel', type: 'select', width: '0.9fr', options: [[0, 'Both (1–2)'], ...Array.from({ length: 16 }, (_, i) => [i + 1, String(i + 1)])] },
          { key: 'volume', label: 'Volume (dB)', type: 'number', width: '0.6fr' },
        ], (l, rr) => { set('audio.outputs', l); if (rr) render(); }, { addLabel: '+ Add output', newRow: { source: (others[0] || {}).id || '', device: '', channel: 0, volume: 0 } }), { wide: true })),
      icChans.length ? card(single ? 'Into the intercom' : `Into the intercom at ${camp.name || 'this campus'}`, (single ? 'Feed an audio input' : 'Feed a send') + ' into an intercom channel: everyone on that channel hears it' + (single ? '' : ' (other campuses too, if the channel is shared)') + ', shown with ' + (single ? 'the input’s' : 'the send’s') + ' name. For example a hardware intercom’s partyline, a talkback mic or program audio. To bridge a hardware intercom both ways, also play the intercom channel out to it under “' + (single ? 'Play out' : 'Play at') + '”: what goes back out leaves out what came in from hardware, so it doesn’t hear itself.',
        F('audio.toIntercom', 'Feeds', null, () => rows(toIc, [
          { key: 'source', label: 'Audio from', type: 'select', width: '1.5fr', options: allSends.length ? allSends : [['', single ? '(add an input first)' : '(add a send first)']] },
          { key: 'channel', label: 'Into intercom channel', type: 'select', width: '1.2fr', options: icChans.map(n => [n, n]) },
          { key: 'volume', label: 'Volume (dB)', type: 'number', width: '0.6fr' },
        ], (l, rr) => { set('audio.toIntercom', l); if (rr) render(); }, { addLabel: '+ Add feed', newRow: { source: (allSends[0] || [''])[0], channel: icChans[0], volume: 0 } }), { wide: true })) : null,
      card('Status', single ? 'Changes start after Save & apply.' : 'Audio is only sent while both Macs are on and linked. Changes start after Save & apply.', F(null, 'Now', null, audioStatusBox)),
    ];
  }

  // Built-in transcription: channels
  const COMMS_COLORS = [['#4EA1FF', 'Blue'], ['#34D17A', 'Green'], ['#C77DFF', 'Purple'], ['#FF8A1F', 'Orange'], ['#FF4D4F', 'Red'], ['#FFD60A', 'Yellow'], ['#2DD4BF', 'Teal'], ['#FF6FB5', 'Pink'], ['#FFFFFF', 'White']];
  const commsChannelNames = () => (get('comms.channels') || []).map(c => c && c.name).filter(Boolean);
  // Each transcript channel's level now (and its gate), refreshed every second while this is on screen
  function commsLevelsBox() {
    const box = h('div', { class: 'ctl', 'data-comms-levels': '' }, h('span', { class: 'muted' }, 'Save & apply, then the levels show here.'));
    const tick = () => {
      if (!document.body.contains(box)) return clearInterval(t);
      if (document.hidden) return;
      api('comms-levels').then(j => {
        const l = j.levels || [];
        box.replaceChildren(...(l.length ? l.map(x => h('div', null,
          h('span', { class: 'test-out ' + (x.open === false ? 'bad' : 'ok') }, x.open == null ? '●' : x.open ? '▲' : '▽'), ` ${x.name}: `,
          h('b', null, x.level == null ? 'no audio' : `${x.level} dBFS`),
          h('span', { class: 'muted' }, x.gate == null ? ' · no gate' : ` · gate ${x.gate} dBFS, ${x.open ? 'open (sending)' : 'closed (quiet)'}`)))
          : [h('span', { class: 'muted' }, 'No channels running yet (Save & apply).')]));
      }).catch(() => {});
    };
    const t = setInterval(tick, 1000); setTimeout(tick, 50);
    return box;
  }
  function commsChannelsEditor() {
    const list = clone(get('comms.channels') || []);
    const devs = devOpts().audioDevices || [];
    const choices = [['', 'System default'], ...devs.map(d => [d.value, d.label]),
      ...campusSends().filter(x => !remoteOrHere(x)).map(x => ['net:' + x.id, `From ${x.campus}: ${x.name}`]),
      ...(get('intercom.channels') || []).filter(x => x && x.name).map(x => ['ic:' + x.name, `Intercom: ${x.name}`])];
    list.forEach(x => { if (x.device && !choices.some(o => String(o[0]) === String(x.device))) choices.push([x.device, `${x.device} (current)`]); });
    return rows(list, [
      { key: 'name', label: 'Channel name', width: '1.2fr', placeholder: 'e.g. Director' },
      { key: 'color', label: 'Color', type: 'select', width: '0.8fr', options: COMMS_COLORS },
      choices.length > 1 ? { key: 'device', label: 'Audio device', type: 'select', width: '1.6fr', options: choices }
                  : { key: 'device', label: 'Audio device', width: '1.6fr', placeholder: 'System default' },
      { key: 'channel', label: 'Input channel', type: 'number', width: '0.6fr' },
      { key: 'gate', label: 'Noise gate (dBFS)', type: 'number', width: '0.7fr', placeholder: 'Off' },
    ], (l, rr) => { set('comms.channels', l.map(x => ({ ...x, gate: x.gate === '' || x.gate == null || !Number.isFinite(Number(x.gate)) ? null : Number(x.gate) }))); if (rr) render(); },
      { addLabel: '+ Add channel', newRow: { name: '', color: COMMS_COLORS[list.length % COMMS_COLORS.length][0], device: '', channel: list.length + 1 },
        extra: r => h('button', { type: 'button', class: 'icon', title: 'Check this channel has sound', onclick: async e => {
          const b = e.currentTarget; b.textContent = '…';
          try { const t = await api('test', { what: 'audio', config: { device: r.device, channel: r.channel }, campus: remoteCampus() ? remoteCampus().id : null }); alert((t.ok ? '✓ ' : '✗ ') + t.message); }
          catch (er) { alert(er.message); }
          b.textContent = '🔊';
        } }, '🔊') });
  }

  function inputsEditor() {
    const ins = ensureInputs();
    const devs = devOpts().audioDevices || [];
    const devChoices = [['', 'System default'], ...devs.map(d => [d.value, d.label])];
    ins.forEach(x => { if (x.device && !devChoices.some(o => String(o[0]) === String(x.device))) devChoices.push([x.device, `${x.device} (current)`]); });
    const cols = [
      { key: 'name', label: 'Name', width: '1fr', placeholder: 'e.g. FOH' },
      devs.length ? { key: 'device', label: 'Audio device', type: 'select', width: '1.6fr', options: devChoices }
                  : { key: 'device', label: 'Audio device', width: '1.6fr', placeholder: 'System default' },
      { key: 'channel', label: 'Channel', type: 'number', width: '0.6fr' },
      { key: 'calibration', label: 'Calibration (dB)', type: 'number', width: '0.8fr' },
    ];
    const nextId = () => { for (let i = 2; ; i++) if (!ins.some(x => x.id === 'in' + i)) return 'in' + i; };
    return rows(ins, cols, (l, rr) => {
      // A removed input's boxes move to the first input
      const ids = l.map(x => x.id);
      const fix = list => (list || []).forEach(b => { if (b.input && !ids.includes(b.input)) b.input = ids[0]; });
      fix(get('spl.boxes')); Object.values(work.views || {}).forEach(v => fix(v.splBoxes));
      if (l.length <= 1) { (get('spl.boxes') || []).forEach(b => delete b.input); Object.values(work.views || {}).forEach(v => (v.splBoxes || []).forEach(b => delete b.input)); }
      set('spl.inputs', l.map(x => ({ id: x.id, name: x.name || '', device: x.device ?? '', channel: Number(x.channel) || 1, calibration: Number(x.calibration) || 0 })));
      if (rr) render();
    }, { max: 4, addLabel: '+ Add input', newRow: { id: nextId(), name: 'Input ' + (ins.length + 1), device: ins[0] ? ins[0].device : '', channel: (Number(ins[ins.length - 1] && ins[ins.length - 1].channel) || 1) + 1, calibration: 0 },
         canRemove: () => ins.length > 1,
         extra: r => {
           // Listen to this input's device for 3 seconds and report every channel's level
           const b = h('button', { type: 'button', class: 'icon', title: 'Listen to this device for 3 seconds', onclick: async () => {
             b.textContent = 'Listening…'; b.disabled = true;
             const t = await api('test', { what: 'audio', config: { device: r.device ?? '', channel: r.channel } }).catch(e => ({ ok: false, message: e.message }));
             b.textContent = 'Test'; b.disabled = false;
             const out = b.closest('.rows-row').nextElementSibling;
             const msg = out && out.classList.contains('test-out') ? out : b.closest('.rows-row').insertAdjacentElement('afterend', h('div', { class: 'test-out' }));
             msg.className = 'test-out ' + (t.ok ? 'ok' : 'bad'); msg.textContent = (t.ok ? '✓ ' : '✗ ') + t.message;
           } }, 'Test');
           return b;
         } });
  }
  function calibrator() {
    const box = h('div', { class: 'ctl' });
    const ins = ensureInputs();
    box.append(liveSpl({ raw: window.__splRaw, inputs: window.__splInputs }));
    const which = h('select', null, ins.map(x => h('option', { value: x.id }, x.name || x.id)));
    const w = h('select', null, h('option', { value: 'A' }, 'dBA (A-weighted)'), h('option', { value: 'C', selected: true }, 'dBC (C-weighted)'), h('option', { value: 'Z' }, 'dBZ (flat)'));
    const target = h('input', { type: 'number', step: '0.1', placeholder: 'e.g. 94.0' });
    const msg = h('div', { class: 'help' });
    box.append(h('div', { class: 'inline' }, ins.length > 1 ? [h('span', null, 'At'), which] : null, h('span', null, 'my meter reads'), target, w,
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        const live = (window.__splInputs || []).find(x => x.id === which.value);
        const rawSet = live ? live.raw : (which.value === ins[0].id ? window.__splRaw : null);
        const raw = rawSet && rawSet[w.value];
        if (raw == null) { msg.textContent = 'No live reading yet. Is the SPL meter running and getting audio?'; return; }
        if (target.value === '') { msg.textContent = 'Type what the reference meter reads first.'; return; }
        const cal = Math.round((Number(target.value) - raw) * 10) / 10;
        const inp = ins.find(x => x.id === which.value) || ins[0];
        inp.calibration = cal; set('spl.inputs', ins); render();
        setTimeout(() => { const m = document.querySelector('[data-cal-msg]'); if (m) m.textContent = `${inp.name || 'Input'} calibration set to ${cal} dB. Click Save & apply to use it.`; }, 0);
      } }, 'Set')));
    msg.setAttribute('data-cal-msg', '');
    box.append(msg);
    return box;
  }
  function liveSpl(d) {
    const list = d && d.inputs && d.inputs.length ? d.inputs : d && d.raw ? [{ name: '', raw: d.raw }] : [];
    const any = list.some(x => x.raw);
    return h('div', { class: 'live', 'data-live-spl': '' }, any
      ? [h('span', null, 'Live, uncalibrated:'), list.map(x => h('span', null, list.length > 1 ? x.name + ': ' : '',
          x.raw ? ['A ', h('b', null, x.raw.A ?? '--'), ' / C ', h('b', null, x.raw.C ?? '--'), ' dBFS'] : h('span', { class: 'err-inline' }, 'no audio' + (x.error ? ': ' + x.error : ''))))]
      : h('span', { class: 'muted' }, 'No live reading (the SPL meter isn’t running or isn’t getting audio).'));
  }

  // ------------------------------------------------------------ pages editor
  const viewPath = k => `views.${page}.${k}`;
  // Text size of one box on this page (views.<page>.textSize.<box>, in %; 100 = as designed)
  const TEXT_SIZES = [[75, '75%'], [90, '90%'], [100, '100%'], [115, '115%'], [130, '130%'], [150, '150%'], [175, '175%'], [200, '200%']];
  function textSizeField(v, box, label, showIf) {
    const cur = Number((v.textSize || {})[box]) || 100;
    return F(null, label || 'Text size', null, () => seg(TEXT_SIZES, TEXT_SIZES.some(x => x[0] === cur) ? cur : 100, val => {
      const t = { ...(v.textSize || {}) }; if (val === 100) delete t[box]; else t[box] = val;
      set(viewPath('textSize'), t); render(); }), showIf ? { showIf } : undefined);
  }
  const speedSeg = (v, k) => () => seg([['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast'], ['faster', 'Faster']], ['slow', 'fast', 'faster'].includes(v[k]) ? v[k] : 'normal', val => { set(viewPath(k), val); render(); });
  function renderPages() {
    const views = work.views || (work.views = {});
    const names = Object.keys(views);
    if (!views[page]) page = names[0] || 'worship';
    const nice = n => n === 'worship' ? 'Worship (main)' : (views[n].title || n.charAt(0).toUpperCase() + n.slice(1));
    const out = [];
    out.push(h('div', { class: 'pages' }, names.map(n => h('button', { type: 'button', class: n === page ? 'on' : null, onclick: () => { page = n; render(); } }, nice(n))),
      h('button', { type: 'button', class: 'add', onclick: addPage }, '+ Add page')));
    const v = views[page];
    const builtIn = data.builtInViews.includes(page);
    const addr = page === 'worship' ? '/' : '/' + page;
    out.push(h('div', { class: 'page-head' },
      h('span', null, 'Address:'), h('span', { class: 'addr' }, `http://<this computer>:${get('port')}${addr}`),
      h('span', { class: 'grow' }),
      h('a', { class: 'btn small', href: addr, target: '_blank', rel: 'noopener' }, 'Open page ↗'),
      builtIn ? h('button', { type: 'button', class: 'btn small', onclick: () => { if (confirm(`Reset the ${nice(page)} page to its default settings?`)) { views[page] = clone(data.viewDefaults[page]); markDirty(); render(); } } }, 'Reset to defaults')
              : h('button', { type: 'button', class: 'btn small danger', onclick: () => { if (confirm(`Delete the ${nice(page)} page?`)) { delete views[page]; page = 'worship'; markDirty(); render(); } } }, 'Delete page')));
    const tmode = v.transcript === 'panel' ? 'panel' : v.transcript === 'strip' || v.transcript === true ? 'strip' : 'off';
    out.push(
      card('Header & clocks', null,
        F(viewPath('title'), 'Page name', 'Shown after the dashboard name, e.g. "Sound".', () => textInput(viewPath('title'), { placeholder: page === 'worship' ? '(none)' : '' })),
        F(viewPath('timers'), 'ProPresenter timers', 'Which timers this page shows, in this order.', () => tags(viewPath('timers'), { mode: 'allIfEmpty', allLabel: 'All', ordered: true, suggest: opts.timers, suggestLabel: 'From ProPresenter:' })),
        F(viewPath('showServiceCountdown'), 'Service countdown', get('showServiceCountdown') === false ? 'Turned off for every page under General.' : null, () => toggle(viewPath('showServiceCountdown'))),
        F(viewPath('showVideoCountdown'), 'Video Remaining clock', null, () => toggle(viewPath('showVideoCountdown'))),
        F(viewPath('showStageMessage'), 'Stage message', null, () => toggle(viewPath('showStageMessage'))),
        F(viewPath('showPlanTimes'), 'Plan times (rehearsal, services)', null, () => toggle(viewPath('showPlanTimes'))),
        textSizeField(v, 'timers', 'Timers text size')),
      card('Order of service', null,
        F(viewPath('showOrder'), 'Show the order of service', null, () => toggle(viewPath('showOrder'))),
        F(viewPath('orderDetails'), 'Item details', 'What each item shows. BPM, meter, arrangement, sequence, author and CCLI come from the song’s arrangement in Planning Center (songs only); the sequence is the item’s own if it was changed for this service.', () => {
          const OPTS = [['description', 'Description'], ['key', 'Key'], ['length', 'Length'], ['bpm', 'BPM'], ['meter', 'Meter'], ['arrangement', 'Arrangement'], ['sequence', 'Sequence'], ['author', 'Author'], ['ccli', 'CCLI number']];
          const cur = Array.isArray(v.orderDetails) ? v.orderDetails : ['description', 'key', 'length'];
          return h('span', { class: 'checks' }, OPTS.map(([k, l]) => h('label', null, h('input', { type: 'checkbox', checked: cur.includes(k), onchange: e => {
            const next = OPTS.map(o => o[0]).filter(x => x === k ? e.target.checked : cur.includes(x));
            set(viewPath('orderDetails'), next); render();
          } }), ' ' + l)));
        }, { showIf: () => v.showOrder !== false }),
        F(viewPath('orderScroll'), 'Scrolling (when Services Live isn’t running)', 'While Live runs, the list always follows the live item. Otherwise, a list too long for the screen can scroll down and back, scroll continuously (the top comes around again after the last item), or stay put and be scrolled by hand with a mouse, trackpad or touch.',
          () => seg([['bounce', 'Down and back'], ['loop', 'Continuously'], ['manual', 'By hand']], v.orderScroll === 'loop' || v.orderScroll === 'manual' ? v.orderScroll : 'bounce', val => { set(viewPath('orderScroll'), val); render(); }), { showIf: () => v.showOrder !== false }),
        F(viewPath('orderScrollSpeed'), 'Scroll speed', 'Faster also shortens the pause at the top and bottom, so a long plan comes around sooner.',
          () => seg([['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast'], ['faster', 'Faster']], ['slow', 'fast', 'faster'].includes(v.orderScrollSpeed) ? v.orderScrollSpeed : 'normal', val => { set(viewPath('orderScrollSpeed'), val); render(); }),
          { showIf: () => v.showOrder !== false && v.orderScroll !== 'manual' }),
        textSizeField(v, 'order', null, () => v.showOrder !== false),
        F(viewPath('itemNotes'), 'Item notes', null, () => toggle(viewPath('itemNotes')), { showIf: () => v.showOrder !== false }),
        F(viewPath('itemNoteCategories'), 'Item note categories', 'Which kinds of item notes, in this order.', () => tags(viewPath('itemNoteCategories'), { mode: 'allIfEmpty', allLabel: 'All categories', ordered: true, suggest: opts.itemNoteCategories }), { showIf: () => v.showOrder !== false && v.itemNotes !== false })),
      card('Team', null,
        F(viewPath('showTeam'), 'Show the team panel', null, () => toggle(viewPath('showTeam'))),
        F(viewPath('teamScroll'), 'Scrolling', 'When the team doesn’t fit: scroll down and back, scroll continuously (the top comes around again), or by hand (mouse, trackpad or touch).', () => seg([['bounce', 'Down and back'], ['loop', 'Continuously'], ['manual', 'By hand']], v.teamScroll === 'loop' || v.teamScroll === 'manual' ? v.teamScroll : 'bounce', val => { set(viewPath('teamScroll'), val); render(); }), { showIf: () => v.showTeam !== false }),
        F(viewPath('teamScrollSpeed'), 'Scroll speed', null, speedSeg(v, 'teamScrollSpeed'), { showIf: () => v.showTeam !== false && v.teamScroll !== 'manual' }),
        textSizeField(v, 'team', null, () => v.showTeam !== false),
        F(viewPath('teams'), 'Teams', 'Which teams, in this order.', () => tags(viewPath('teams'), { mode: 'allIfEmpty', allLabel: 'All teams', ordered: true, suggest: opts.teams }), { showIf: () => v.showTeam !== false }),
        F(viewPath('teamTitle'), 'Panel heading', 'Leave blank for "Scheduled" (or "<Team> Team" when one team is chosen).', () => textInput(viewPath('teamTitle'), { placeholder: 'Scheduled' }), { showIf: () => v.showTeam !== false })),
      card('Plan notes', 'Shown above the team panel, only when the plan has a matching note.',
        F(viewPath('planNoteCategories'), 'Plan note categories', 'With "All", the Mic Assignments note is left out (it has its own panel).', () => tags(viewPath('planNoteCategories'), { mode: 'noneAllSome', noneLabel: 'None', allLabel: 'All', ordered: true, suggest: opts.planNoteCategories })),
        F(viewPath('notesScroll'), 'Scrolling', 'When the notes don’t fit: scroll down and back, scroll continuously, or by hand.', () => seg([['bounce', 'Down and back'], ['loop', 'Continuously'], ['manual', 'By hand']], v.notesScroll === 'loop' || v.notesScroll === 'manual' ? v.notesScroll : 'bounce', val => { set(viewPath('notesScroll'), val); render(); }), { showIf: () => (v.planNoteCategories || []).length > 0 }),
        F(viewPath('notesScrollSpeed'), 'Scroll speed', null, speedSeg(v, 'notesScrollSpeed'), { showIf: () => (v.planNoteCategories || []).length > 0 && v.notesScroll !== 'manual' }),
        textSizeField(v, 'notes', null, () => (v.planNoteCategories || []).length > 0),
        F(viewPath('planNotesTitle'), 'Panel heading', null, () => textInput(viewPath('planNotesTitle'), { placeholder: 'Plan Notes' }), { showIf: () => (v.planNoteCategories || []).length > 0 })),
      card('Chat', get('chat.enabled') ? null : 'Chat is turned off under Chat.',
        F(viewPath('chat'), 'Chat', null, () => seg([[false, 'Off'], ['panel', 'Side panel'], ['strip', 'Strip along the bottom']],
          v.chat === 'panel' || v.chat === 'strip' ? v.chat : false, val => { set(viewPath('chat'), val); render(); })),
        F(viewPath('chatChannels'), 'Channels', null, () => tags(viewPath('chatChannels'), { mode: 'noneAllSome', noneLabel: 'None', allLabel: 'All', suggest: (get('chat.channels') || []).map(c => c.name).filter(Boolean), suggestLabel: 'Your channels:' }), { showIf: () => !!v.chat }),
        F(viewPath('chatCompose'), 'Send from this page', 'Adds a message box under the chat. Turn on only for pages on a computer with a keyboard (e.g. the producer\u2019s screen).', () => toggle(viewPath('chatCompose')), { showIf: () => !!v.chat }),
        F(viewPath('chatLines'), 'Lines in the strip', null, () => textInput(viewPath('chatLines'), { type: 'number', min: 1, max: 10, unit: 'lines', placeholder: '3' }), { showIf: () => v.chat === 'strip' }),
        textSizeField(v, 'chat', null, () => !!v.chat)),
      campusMode() ? card('Main campus strip', `Only on the other campuses’ TVs: ${(work.campuses.find(c => c.id === work.thisCampus) || {}).name || 'the main campus'}’s clocks, NOW / NEXT and comms transcript, shown after each campus’s delay (set under Campuses).`,
        F(viewPath('mainFeed'), 'Show the main campus strip', null, () => toggle(viewPath('mainFeed'))),
        F(viewPath('mainTimers'), 'Main campus timers', 'From the main campus’s ProPresenter.', () => tags(viewPath('mainTimers'), { mode: 'noneAllSome', noneLabel: 'None', allLabel: 'All', ordered: true, suggest: opts.timers, suggestLabel: 'From ProPresenter:' }), { showIf: () => !!v.mainFeed }),
        F(viewPath('mainNowNext'), 'NOW / NEXT', 'The main campus’s current and next item in Services Live.', () => toggle(viewPath('mainNowNext')), { showIf: () => !!v.mainFeed }),
        F(viewPath('mainDelayControls'), 'Delay buttons', 'Adds −30s / −5s / +5s / +30s buttons to the strip so the producer can line the main campus’s clocks up with the video they’re playing. Needs a mouse on that screen. The change applies to the whole campus and stays until reset.', () => toggle(viewPath('mainDelayControls')), { showIf: () => !!v.mainFeed }),
        F(viewPath('mainProdcomChannels'), 'Transcript', 'The latest line from these transcript channels at the main campus (e.g. the director).', () => tags(viewPath('mainProdcomChannels'), { mode: 'noneAllSome', noneLabel: 'None', allLabel: 'All', suggest: opts.prodcomChannels, suggestLabel: 'From ProdCom:' }), { showIf: () => !!v.mainFeed })) : null,
      card('Layout', 'Automatic: the columns this page has always had. Custom: choose the columns left to right (← → to reorder), the panels in each one top to bottom (↑ ↓ to change the stacking order) and how wide each is. Add a row to put more columns underneath, e.g. Comms and Controls along the bottom. Comms and Controls put in a column are always open there instead of being buttons. Clocks, the main campus strip, the SPL meter and any transcript or chat strip along the bottom keep their own settings.',
        F(viewPath('pageSize'), 'Page size', 'Everything on this page, larger or smaller. The page already fits the screen (its width, or its height in a short window); use this if a TV is too far away or too close. On a screen with a keyboard, ⌘− / ⌘+ (Ctrl on Windows) on the page changes that screen only, and ⌘0 puts it back.',
          () => seg([[80, '80%'], [90, '90%'], [100, '100%'], [110, '110%'], [125, '125%'], [150, '150%']], Number(v.pageSize) || 100, val => { set(viewPath('pageSize'), val); render(); })),
        F(viewPath('mobile'), 'Mobile friendly', 'On a phone or any screen narrower than 900 pixels, show this page as one column that scrolls up and down (clocks two across, then each panel at its full length, in the layout’s order). TVs and computers are unchanged. Add ?mobile=1 to the address to try it on any screen.', () => toggle(viewPath('mobile'))),
        F(viewPath('layout'), 'Columns', null, () => {
          const cur = Array.isArray(v.layout) ? v.layout : [];
          const custom = cur.length > 0 || tagsUi['layout:' + page] === 'custom';
          const box = h('div', { class: 'ctl' }, seg([['auto', 'Automatic'], ['custom', 'Custom columns']], custom ? 'custom' : 'auto', val => {
            tagsUi['layout:' + page] = val;
            if (val === 'auto') set(viewPath('layout'), []);
            else if (!cur.length) {
              // start from what the page shows now
              const cols = [];
              if (v.transcript === 'panel') cols.push({ panels: ['transcript'], width: 1.7 });
              if (v.showOrder !== false) cols.push({ panels: ['order'], width: 1.4 });
              if (v.showTeam !== false || (v.planNoteCategories || []).length) cols.push({ panels: ['notes', 'team'], width: 1 });
              if (v.chat === 'panel') cols.push({ panels: ['chat'], width: 0.95 });
              if (v.showMics) cols.push({ panels: ['mics'], width: 0.9 });
              set(viewPath('layout'), cols.length ? cols : [{ panels: ['order'], width: 1 }]);
            }
            render();
          }));
          if (!custom) return box;
          const PANEL_OPTS = [['order', 'Order of service'], ['notes', 'Plan notes'], ['team', 'Team'], ['mics', 'Mics'], ['transcript', 'Transcript'], ['chat', 'Chat'], ['comms', 'Comms'], ['controls', 'Controls'], ['cues', 'Cues']];
          const nameOf = p => (PANEL_OPTS.find(o => o[0] === p) || [p, p])[1];
          const list = clone(cur).map(c => ({ panels: (c.panels || []).slice(), width: c.width, row: Math.max(1, Math.min(3, parseInt(c.row, 10) || 1)) }));
          const heights = [0, 1, 2].map(i => Number((v.layoutRows || [])[i]) || 1);
          const save = rr => { set(viewPath('layout'), list.map(c => ({ panels: c.panels, width: c.width, row: c.row }))); if (rr) render(); };
          const used = new Set(list.flatMap(c => c.panels));
          const rowKey = 'layrows:' + page;
          const nRows = Math.min(3, Math.max(1, tagsUi[rowKey] || 1, ...list.map(c => c.row)));
          const inRow = r => list.map((c, i) => [c, i]).filter(([c]) => c.row === r);
          // Swap a column with the next / previous one in the same row
          const shift = (r, k, d) => { const cols = inRow(r), a = cols[k], b = cols[k + d]; if (!a || !b) return; [list[a[1]], list[b[1]]] = [list[b[1]], list[a[1]]]; save(true); };
          const move = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; };
          const colBox = (c, k, r, count) => h('div', { class: 'lay-col' },
            h('div', { class: 'lay-col-head' }, h('b', null, `Column ${k + 1}`),
              h('span', { class: 'lay-acts' },
                k > 0 ? h('button', { type: 'button', class: 'icon', title: 'Move this column left', onclick: () => shift(r, k, -1) }, '←') : null,
                k < count - 1 ? h('button', { type: 'button', class: 'icon', title: 'Move this column right', onclick: () => shift(r, k, 1) }, '→') : null,
                h('button', { type: 'button', class: 'icon del', title: 'Remove this column', onclick: () => { list.splice(list.indexOf(c), 1); save(true); } }, '✕'))),
            h('div', { class: 'lay-panels' }, c.panels.length ? c.panels.map((p, pi) => h('div', { class: 'lay-panel' },
              h('span', null, nameOf(p)),
              h('span', { class: 'lay-acts' },
                pi > 0 ? h('button', { type: 'button', class: 'icon', title: 'Move up', onclick: () => { move(c.panels, pi, -1); save(true); } }, '↑') : null,
                pi < c.panels.length - 1 ? h('button', { type: 'button', class: 'icon', title: 'Move down', onclick: () => { move(c.panels, pi, 1); save(true); } }, '↓') : null,
                h('button', { type: 'button', class: 'icon del', title: 'Remove', onclick: () => { c.panels.splice(pi, 1); save(true); } }, '✕'))))
              : h('div', { class: 'empty-hint' }, 'Empty: add a panel.')),
            (() => {
              const left = PANEL_OPTS.filter(o => !used.has(o[0]));
              return left.length ? h('select', { class: 'lay-add', onchange: e => { if (e.target.value) { c.panels.push(e.target.value); save(true); } } },
                h('option', { value: '' }, '+ Add a panel…'), left.map(o => h('option', { value: o[0] }, o[1]))) : null;
            })(),
            h('label', { class: 'lay-width' }, 'Width ', h('input', { type: 'number', min: 0.2, max: 6, step: 0.1, value: c.width == null ? 1 : c.width,
              oninput: e => { c.width = e.target.value === '' ? 1 : Number(e.target.value); save(false); } })),
            nRows > 1 ? h('label', { class: 'lay-width' }, 'Row ', h('select', { onchange: e => { c.row = Number(e.target.value); save(true); } },
              Array.from({ length: nRows }, (_, i) => h('option', { value: i + 1, selected: c.row === i + 1 }, String(i + 1))))) : null);
          // One box per row, top to bottom; in each, its columns left to right
          for (let r = 1; r <= nRows; r++) {
            const cols = inRow(r);
            box.append(h('div', { class: 'lay-rowbox' },
              h('div', { class: 'lay-row-head' }, h('b', null, nRows > 1 ? `Row ${r}` : 'Columns'),
                nRows > 1 ? h('label', { class: 'lay-width' }, 'Height ', h('input', { type: 'number', min: 0.2, max: 6, step: 0.1, value: heights[r - 1],
                  oninput: e => { heights[r - 1] = e.target.value === '' ? 1 : Number(e.target.value); set(viewPath('layoutRows'), heights.slice()); } })) : null,
                nRows > 1 ? h('button', { type: 'button', class: 'icon del', title: 'Remove this row and its columns', onclick: () => {
                  if (cols.length && !confirm(`Remove row ${r} and its ${cols.length} column${cols.length === 1 ? '' : 's'}?`)) return;
                  for (let i = list.length - 1; i >= 0; i--) { if (list[i].row === r) list.splice(i, 1); else if (list[i].row > r) list[i].row--; }
                  heights.splice(r - 1, 1); heights.push(1); set(viewPath('layoutRows'), heights.slice());
                  tagsUi[rowKey] = nRows - 1; save(true);
                } }, '✕') : null),
              h('div', { class: 'lay-cols' }, cols.length ? cols.map(([c], k) => colBox(c, k, r, cols.length)) : h('div', { class: 'empty-hint' }, 'No columns in this row yet.')),
              list.length < 9 ? h('div', null, h('button', { type: 'button', class: 'btn small', onclick: () => { list.push({ panels: [], width: 1, row: r }); save(true); } }, '+ Add column')) : null));
          }
          if (nRows < 3) box.append(h('div', null, h('button', { type: 'button', class: 'btn small', onclick: () => { tagsUi[rowKey] = nRows + 1; list.push({ panels: [], width: 1, row: nRows + 1 }); save(true); } }, '+ Add row')));
          const hints = [];
          const has = p => used.has(p);
          if (has('comms') && !v.commsStation) hints.push('Comms needs an intercom station (below).');
          if (has('controls') && !v.controls) hints.push('Controls needs the Controls button turned on (below).');
          if (has('cues') && !v.cues) hints.push('Cues needs the Cues button turned on (below, under Controls).');
          if (has('transcript') && !get('prodcom.enabled') && !get('comms.enabled')) hints.push('The transcript is turned off under Comms transcript.');
          if (has('chat') && !get('chat.enabled')) hints.push('Chat is turned off under Chat.');
          if (hints.length) box.append(h('div', { class: 'empty-hint' }, hints.join(' ')));
          box.append(h('div', { class: 'help' }, 'Width and height are relative: a column with 2 is twice as wide as one with 1, and a row with 2 twice as tall. Panels that have nothing to show (e.g. no plan notes) step aside for the others. On a screen too narrow for a row’s columns, that row scrolls left and right.'));
          return box;
        }, { wide: true })),
      card('Emergency alerts', 'Weather warnings, CAP feeds and alerting systems (e.g. Emergent E3) set up in the signage tool, shown on this page during services too. Strip: every alert in a colored strip along the top. Strip and full screen: the alerts the signage tool fills its screens with (warnings happening now, its “always” list, SRP actions) fill this page; the rest go in the strip. On a screen with a mouse, “Show the page” moves a full-screen alert to the strip on that screen. The signage tool’s Test buttons show here too.',
        F(viewPath('emergencyAlerts'), 'Emergency alerts on this page', String(get('signageUrl') || '').trim() ? null : 'Needs the signage tool: set its address under Off-hours signage below.',
          () => seg([['off', 'Off'], ['strip', 'Strip along the top'], ['full', 'Strip and full screen']], ['strip', 'full'].includes(v.emergencyAlerts) ? v.emergencyAlerts : 'off', val => { set(viewPath('emergencyAlerts'), val); render(); }))),
      card('Off-hours signage', 'During the week this page can become an information screen: slides, videos, web pages (e.g. Google Slides), announcements, calendar events and emergency alerts, with the next service and rehearsal times along the bottom. That comes from the signage tool, a separate program (the signage-tool folder) on this computer or another one; its content and schedule are edited there.',
        F('signageUrl', 'Signage tool address (all pages)', 'Where the TVs reach the signage tool, e.g. http://192.168.1.10:8090. Use an address the TVs can open, not localhost. Empty = no off-hours signage.', () => textInput('signageUrl', { placeholder: 'http://192.168.1.10:8090' })),
        F(viewPath('signage'), 'Show signage off-hours', 'When nothing in the scheduled plan (call, rehearsal or service) is within the hours below, and Services Live isn’t running, this page shows the signage instead. It comes back by itself as a plan time gets close.', () => toggle(viewPath('signage'))),
        F(viewPath('signageHours'), 'When nothing is scheduled within', null, () => textInput(viewPath('signageHours'), { type: 'number', min: 1, max: 168, unit: 'hours' }), { showIf: () => !!v.signage }),
        F(viewPath('signagePlaylist'), 'Signage playlist', 'Which of the signage tool’s playlists this page shows (its short name, as in the playlist’s link: …/signage?p=lobby). Empty = every slide.', () => textInput(viewPath('signagePlaylist'), { placeholder: 'e.g. lobby' }), { showIf: () => !!v.signage }),
        F(null, 'Content', null, () => { const u = String(get('signageUrl') || '').trim().replace(/\/+$/, ''); return u ? h('div', { class: 'inline' }, h('a', { class: 'btn small', href: u + '/signage/admin', target: '_blank', rel: 'noopener' }, 'Edit signage content ↗'),
          h('a', { class: 'btn small', href: u + '/signage', target: '_blank', rel: 'noopener' }, 'Open the player ↗')) : h('span', { class: 'muted' }, 'Install the signage tool (see the README), then enter its address above.'); })),
      card('Comms', get('intercom.enabled') ? 'This page’s intercom: a Comms button that opens it as a station (best on a screen with a mouse or touch and a headset), or listening in the background with nothing on screen.' : 'Turn on the intercom under Intercom first.',
        F(viewPath('commsStation'), 'Intercom station', null, () => select(viewPath('commsStation'), [['', 'None'], ...((get('intercom.stations') || []).filter(x => x && x.name).map(x => [x.name, x.name]))])),
        F(viewPath('commsMode'), 'How', 'Listen in the background: the page joins by itself, listen only, with nothing on screen, e.g. the green room. Browsers play sound only after one click or tap on the page, so it shows “Click anywhere to turn on comms audio” until then (or set the TV’s browser to allow sound; see the README).',
          () => h('div', { class: 'ctl' }, seg([['button', 'Comms button'], ['background', 'Listen in the background']], v.commsMode === 'background' ? 'background' : 'button', val => { set(viewPath('commsMode'), val); render(); }),
            v.commsStation ? null : h('div', { class: 'empty-hint' }, 'Pick the intercom station above for this to take effect.'))),
        F(viewPath('commsVolume'), 'Volume', null, () => textInput(viewPath('commsVolume'), { type: 'number', min: 0, max: 200, unit: '%' }), { showIf: () => v.commsMode === 'background' })),
      card('Controls', data.secretsSet['controls.pin'] || get('controls.pin') ? 'A Controls button on this page opens the controls. Best on a screen with a mouse or touch, like the producer’s computer or an iPad.' : 'Set a Controls PIN under ProPresenter first.',
        F(viewPath('controls'), 'Controls button', null, () => toggle(viewPath('controls'))),
        F(viewPath('bandButton'), 'Band button', 'Opens the band director page (Settings → Band director) in a window of its own. It asks for the Controls PIN like the other controls.', () => toggle(viewPath('bandButton')), { showIf: () => !!get('bandDirector.enabled') || !!v.bandButton }),
        F(viewPath('cues'), 'Cues button', 'The producer’s cue lights (alerts with the trigger “Cue”), as tiles: tap to show, tap again to clear (two-step cues: STANDBY, then GO). A Cues button opens them; put Cues in a layout column to keep them on screen, or use Pop out for a window of their own. Uses the Controls PIN.', () => toggle(viewPath('cues'))),
        F(viewPath('controlGroups'), 'Controls shown', null, () => tags(viewPath('controlGroups'), { mode: 'allIfEmpty', allLabel: 'All', ordered: false,
          suggest: [['live', 'Services Live'], ['timers', 'Timers'], ['stage', 'Stage message'], ['layouts', 'Stage layouts'], ['slides', 'Slides'], ['messages', 'Messages'], ['groups', 'Groups'], ['media', 'Video & media'], ['audio', 'Audio'], ['macros', 'Macros'], ['looks', 'Looks'], ['props', 'Props'], ['clear', 'Clear']].map(([value, label]) => ({ value, label })), suggestLabel: 'Choose:' }), { showIf: () => !!v.controls }),
        F(viewPath('controlLiveNotes'), 'Item notes in Services Live', 'Show each item’s Planning Center notes under it in the Services Live controls.', () => toggle(viewPath('controlLiveNotes')), { showIf: () => !!v.controls }),
        F(viewPath('controlLiveNoteCategories'), 'Note categories', null, () => tags(viewPath('controlLiveNoteCategories'), { mode: 'allIfEmpty', allLabel: 'All categories', ordered: false, suggest: opts.itemNoteCategories }), { showIf: () => !!v.controls && !!v.controlLiveNotes }),
        F(viewPath('controlMacros'), 'Macros shown', 'Leave on All, or pick the macros this page’s team needs.', () => tags(viewPath('controlMacros'), { mode: 'allIfEmpty', allLabel: 'All', suggest: opts.macros, suggestLabel: 'From ProPresenter:' }), { showIf: () => !!v.controls })),
      card('Alerts', (get('keywordAlerts') || []).length ? null : 'No alerts yet. Add them under Settings → Alerts.',
        F(viewPath('alerts'), 'Alerts on this page', null, () => tags(viewPath('alerts'), { mode: 'noneAllSome', noneLabel: 'None', allLabel: 'All', suggest: (get('keywordAlerts') || []).map(a => a.name).filter(Boolean), suggestLabel: 'Your alerts:' })),
        F(viewPath('planPickAll'), 'Plan override on every screen', 'Off: picking a different plan (click the plan name in the header) changes only that screen. On: it can also show a plan on every screen that hasn’t picked its own, until a set time. Either way, Services Live, the Controls and the service analytics stay on the scheduled plan. The Producer page has this on.', () => toggle(viewPath('planPickAll'))),
        F(viewPath('alertDismissAll'), 'Dismiss clears it on every page', 'Off: the Dismiss button under an alert clears it only on screens showing this page; other pages keep it until it ends on its own. On: it clears the alert on every page, and on ProPresenter’s stage display if the alert put something there (the Producer page has this on).', () => toggle(viewPath('alertDismissAll')))),
      card('Mics', null,
        F(viewPath('showMics'), 'Mic assignments panel', everyCampus('mics.source').every(x => x === 'none') ? 'Mic assignments are turned off under Mic assignments.' : 'With Shure battery and signal, if set up.', () => toggle(viewPath('showMics'))),
        textSizeField(v, 'mics', null, () => v.showMics !== false)),
      card('SPL meter', everyCampus('spl.enabled').some(Boolean) ? null : 'The SPL meter is turned off under SPL meter.',
        F(viewPath('spl'), 'Show the SPL meter', null, () => toggle(viewPath('spl'))),
        F(viewPath('splBoxes'), 'Boxes', null, () => {
          const own = Array.isArray(v.splBoxes) && v.splBoxes.length > 0;
          const box = h('div', { class: 'ctl' }, seg([[false, 'Same as SPL meter settings'], [true, 'This page’s own boxes']], own, val => {
            set(viewPath('splBoxes'), val ? clone(get('spl.boxes') || []) : null); render(); }));
          if (own) {
            const list = clone(v.splBoxes);
            box.append(rows(list, boxCols(), (l, rr) => { set(viewPath('splBoxes'), l.length ? cleanBoxes(l) : null); if (rr) render(); },
              { cards: true, max: 6, addLabel: '+ Add box', newRow: { type: 'slow', weighting: 'A', limit: 95 } }));
          }
          return box;
        }, { showIf: () => v.spl, wide: true })),
      card('Comms transcript', [...everyCampus('prodcom.enabled'), ...everyCampus('comms.enabled')].some(Boolean) ? null : 'The transcript is turned off under Comms transcript.',
        F(viewPath('transcript'), 'Transcript', null, () => seg([['off', 'Off'], ['strip', 'Strip along the bottom'], ['panel', 'Big panel']], tmode, val => {
          set(viewPath('transcript'), val === 'off' ? false : val); render(); })),
        F(viewPath('transcriptChannels'), 'Channels', null, () => tags(viewPath('transcriptChannels'), { mode: 'allIfEmpty', allLabel: 'All channels', suggest: opts.prodcomChannels, suggestLabel: 'Channels:' }), { showIf: () => tmode !== 'off' }),
        F(viewPath('transcriptLines'), 'Lines', 'Leave blank to use the setting under Comms transcript.', () => textInput(viewPath('transcriptLines'), { type: 'number', min: 1, max: 500, unit: 'lines' }), { showIf: () => tmode !== 'off' }),
        textSizeField(v, 'transcript', null, () => tmode !== 'off')),
    );
    return out;
  }
  function addPage() {
    const name = (prompt('Name for the new page (letters, numbers and dashes, e.g. "kids").\nIt will be at /<name>.') || '').trim().toLowerCase();
    if (!name) return;
    if (!/^[a-z0-9-]+$/.test(name)) return alert('Use only lowercase letters, numbers and dashes.');
    if (['settings', 'api', 'events', 'production', 'chat'].includes(name)) return alert(`"${name}" is reserved. Pick another name.`);
    if (work.views[name]) return alert('A page with that name already exists.');
    work.views[name] = { ...clone(data.viewBase), title: name.charAt(0).toUpperCase() + name.slice(1) };
    page = name; markDirty(); render();
  }

  // ------------------------------------------------------------ campuses
  function renderCampuses() {
    if (!campusMode()) {
      const name = h('input', { type: 'text', value: 'Main Campus', placeholder: 'e.g. Main Campus' });
      return [h('div', { class: 'card' }, h('h3', null, 'Single campus'),
        h('div', { class: 'card-help' }, 'Right now the dashboard is one campus and everything works as before. Setting up campuses moves your current ProPresenter, plan, mic, Shure, comms transcript and SPL settings to the first campus (this computer). You can then add the others; until their settings are filled in, nothing changes here.'),
        h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Name of this campus', h('div', { class: 'help' }, 'The campus this computer is at.')),
          h('div', { class: 'ctl' }, h('div', { class: 'inline' }, name, h('button', { type: 'button', class: 'btn small primary', onclick: () => {
            const n = name.value.trim(); if (!n) return name.focus();
            const first = { id: slug(n), name: n };
            for (const sec of CAMPUS_SECS) { first[sec] = clone(work[sec] || {}); work[sec] = clone(data.deviceDefaults[sec]); }
            first.pco = {};
            for (const k of CAMPUS_PCO) { first.pco[k] = clone(work.pco[k]); work.pco[k] = clone(data.deviceDefaults.pco[k]); }
            work.campuses = [first]; work.thisCampus = first.id; editCampus = 0;
            data.secretsSet['campuses.' + first.id + '.prodcom.apiKey'] = !!data.secretsSet['prodcom.apiKey'];
            markDirty(); render();
          } }, 'Set up campuses'))))),
        joinCard()];
    }
    const list = work.campuses;
    return [
      h('div', { class: 'card' }, h('h3', null, 'Campuses'),
        h('div', { class: 'card-help' }, 'Fill in each campus’s settings by picking it at the top of ProPresenter, Planning Center, Mic assignments, Shure wireless, Comms transcript, Audio between campuses and SPL meter.'),
        field(F('campuses', 'Campuses', null, () => rows(list, [
          { key: 'name', label: 'Campus name', width: '1.4fr', placeholder: 'e.g. Campus A' },
          { key: 'id', label: 'Short id (set automatically; best left alone once in use)', width: '1fr', placeholder: 'automatic' },
        ], (l, rr) => { work.campuses = l; markDirty(); if (rr) render(); },
          { addLabel: '+ Add campus', newRow: { id: '', name: '' }, canRemove: r => r.id !== work.thisCampus || list.length === 1 })))),
      h('div', { class: 'card' }, h('h3', null, 'This computer'),
        field(F('thisCampus', 'This computer is at', 'Which campus’s equipment this computer talks to and shows. The other campuses’ Macs link to this one (below) and get their settings from here.',
          () => select('thisCampus', list.filter(c => c.name).map(c => [c.id || slug(c.name), c.name]))))),
      linkCard(),
    ];
  }

  // ------------------------------------------------------------ password + backups
  function renderSecurity() {
    const cur = h('input', { type: 'password', autocomplete: 'current-password' });
    const nw = h('input', { type: 'password', autocomplete: 'new-password' });
    const nw2 = h('input', { type: 'password', autocomplete: 'new-password' });
    const msg = h('div', { class: 'help' });
    const pwCard = h('div', { class: 'card' }, h('h3', null, 'Change the settings password'),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Current password'), h('div', { class: 'ctl' }, cur)),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'New password'), h('div', { class: 'ctl' }, nw)),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'New password again'), h('div', { class: 'ctl' }, nw2, msg,
        h('div', null, h('button', { type: 'button', class: 'btn small', onclick: async () => {
          if (nw.value !== nw2.value) { msg.textContent = "The new passwords don't match."; return; }
          const r = await fetch('/api/admin/password', { method: 'POST', headers: H, body: JSON.stringify({ current: cur.value, next: nw.value }) });
          const j = await r.json(); msg.textContent = r.ok ? 'Password changed.' : (j.error || 'Could not change it');
          if (r.ok) cur.value = nw.value = nw2.value = '';
        } }, 'Change password')))),
      h('div', { class: 'help' }, 'Forgot it? Remove the "admin" section from config.json and open this page again to create a new one.'));
    const list = h('div', null, h('div', { class: 'muted' }, 'Loading…'));
    api('backups').then(r => {
      list.replaceChildren(...(r.backups.length ? r.backups.map(b => h('div', { class: 'backup-row' },
        h('span', null, new Date(b.at).toLocaleString()),
        h('button', { type: 'button', class: 'btn small', onclick: async () => {
          if (!confirm(`Restore the settings from ${new Date(b.at).toLocaleString()}? Your current settings are backed up first.`)) return;
          await api('restore', { name: b.name });
          overlay('Restored. The dashboard is restarting&hellip;'); await waitForRestart(); overlay(null); await load();
        } }, 'Restore'))) : [h('div', { class: 'muted' }, 'No backups yet. One is made every time you save.')]));
    }).catch(e => list.replaceChildren(h('div', { class: 'err' }, e.message)));
    return [pwCard, h('div', { class: 'card' }, h('h3', null, 'Backups'), h('div', { class: 'card-help' }, 'The 30 most recent saves are kept, newest first.'), list)];
  }

  // ------------------------------------------------------------ band director (Yamaha TF)
  const bandSlug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  function renderBand() {
    const sources = clone(get('bandDirector.sources') || []), presets = clone(get('bandDirector.presets') || []);
    const named = sources.filter(x => x && String(x.name || '').trim());
    // a source keeps its id when renamed, so presets keep its levels
    const srcId = x => x.id || bandSlug(x.name);
    const pinSet = !!(data.secretsSet['controls.pin'] || get('controls.pin'));
    const here = !remoteCampus();
    const setPresets = () => set('bandDirector.presets', presets);
    const lvlRow = (p, x) => {
      const id = srcId(x), lv = (p.levels = p.levels || {})[id] || {};
      const lvl = h('input', { type: 'number', step: '0.5', min: -60, max: 10, value: typeof lv.level === 'number' ? lv.level : '', placeholder: lv.level === null ? '−∞' : 'leave',
        oninput: e => { const o = (p.levels[id] = p.levels[id] || {}); if (e.target.value === '') delete o.level; else o.level = Number(e.target.value); setPresets(); } });
      const on = h('select', { onchange: e => { const o = (p.levels[id] = p.levels[id] || {}); const v = e.target.value; if (v === '') delete o.on; else o.on = v === 'on'; setPresets(); } },
        [['', 'Leave'], ['on', 'On'], ['off', 'Muted']].map(([v, l]) => h('option', { value: v, selected: (lv.on === undefined ? '' : lv.on ? 'on' : 'off') === v ? true : null }, l)));
      return h('div', { class: 'rows-row', style: 'grid-template-columns:1.4fr 1fr 1fr' }, h('span', null, x.name + (x.channel ? ` (TF ${x.channel})` : ' (no input yet)')), h('span', { class: 'inline' }, lvl, h('span', { class: 'unit' }, 'dB')), on);
    };
    const copyNow = async (p, out) => {
      out.textContent = 'Reading the TF…';
      try {
        const r = await api('band-current');
        let n = 0;
        for (const x of r.sources || []) {
          if (x.level === undefined && x.on === undefined) continue;
          const o = (p.levels = p.levels || {})[x.id] = {};
          if (x.level !== undefined) o.level = x.level == null ? null : Math.round(x.level * 10) / 10;
          if (x.on !== undefined) o.on = !!x.on;
          n++;
        }
        setPresets(); render();
        if (!n) alert('The TF isn’t connected (or no source has a TF input yet). Save first, then try again.');
      } catch (e) { out.textContent = e.message; }
    };
    return [
      card('Page', 'Open it on a phone, tablet or computer: http://<this computer>:' + get('port') + '/band. Every change on it asks for the Controls PIN once per device.' + (pinSet ? '' : ' Set a Controls PIN first (Settings → ProPresenter → Controls).'),
        F('bandDirector.enabled', 'Band director page', null, () => toggle('bandDirector.enabled')),
        F(null, 'Open it', null, () => h('a', { class: 'btn small', href: '/band', target: '_blank', rel: 'noopener' }, 'Open the band page ↗'), { showIf: () => !!get('bandDirector.enabled') })),
      card('Yamaha TF', 'The TF and this computer must be on the same network. The TF answers on port 49280 (Yamaha’s remote control protocol). Only the inputs listed under Sources are ever changed.',
        F('bandDirector.tf.host', 'TF address', 'The mixer’s IP address (on the TF: SETUP → NETWORK).', () => textInput('bandDirector.tf.host', { placeholder: '192.168.1.80' })),
        F('bandDirector.tf.port', 'Port', 'Yamaha’s default is 49280.', () => textInput('bandDirector.tf.port', { type: 'number', min: 1, max: 65535 }), { advanced: true }),
        F(null, 'Check it', 'Connects, asks the mixer its model and the names of the inputs below. Doesn’t change anything.', () => testButton('tf', () => ({ host: get('bandDirector.tf.host'), port: get('bandDirector.tf.port'), inputs: named.map(x => x.channel).filter(Boolean) }))),
        F(null, 'Status', null, () => bandStatus(), { showIf: () => here && !!get('bandDirector.enabled') && !!String(get('bandDirector.tf.host') || '').trim() })),
      card('Sources', 'One row per TF input: each band director or musician talkback mic, and the RESI band director feed. The TF input can be left blank until you know it; a source without one is shown but can’t be moved. The page can move each fader only this many dB either side of its level in the preset recalled last (its home level before any preset).',
        F('bandDirector.sources', 'Sources', null, () => rows(sources, [
          { key: 'name', label: 'Name', placeholder: 'e.g. Keys BD', width: '1.4fr' },
          { key: 'channel', label: 'TF input (1-40)', type: 'number', width: '0.8fr', placeholder: 'later' },
          { key: 'role', label: 'Type', type: 'select', width: '1fr', options: [['local', 'Local mic'], ['resi', 'RESI feed']] },
          { key: 'trim', label: 'Range ± dB', type: 'number', width: '0.7fr', placeholder: '10' },
          { key: 'home', label: 'Home level dB', type: 'number', width: '0.8fr', placeholder: '0' }],
          (l, rr) => { set('bandDirector.sources', l); if (rr) render(); },
          { addLabel: '+ Add source', newRow: { name: '', channel: null, role: 'local', trim: 10, home: 0 } }))),
      card('Presets', 'One-tap balances on the page, e.g. “Local only”, “Merge”, “RESI only”. Each stores a level and on/mute for every source (Leave = don’t change it). Saved per campus. Pick service types to show a preset only when the plan is one of them.' + (here ? ' “Copy the TF now” fills a preset from the mixer as it is (save the sources first).' : ''),
        F('bandDirector.presets', 'Presets', null, () => h('div', null,
          presets.map((p, i) => {
            const out = h('span', { class: 'help' });
            const st = Array.isArray(p.serviceTypes) ? p.serviceTypes : [];
            return h('div', { class: 'rcard band-preset' },
              h('div', { class: 'inline' }, h('input', { type: 'text', value: p.name || '', placeholder: 'e.g. Merge', 'aria-label': 'Preset name', oninput: e => { p.name = e.target.value; setPresets(); } }),
                here ? h('button', { type: 'button', class: 'btn small', onclick: () => copyNow(p, out) }, 'Copy the TF now') : null,
                i > 0 ? h('button', { type: 'button', class: 'icon', title: 'Move up', onclick: () => { [presets[i - 1], presets[i]] = [presets[i], presets[i - 1]]; setPresets(); render(); } }, '↑') : null,
                h('button', { type: 'button', class: 'icon del', title: 'Remove', onclick: () => { presets.splice(i, 1); setPresets(); render(); } }, '✕'), out),
              (opts.serviceTypes || []).length ? h('div', { class: 'chips' }, h('span', { class: 'help' }, 'Service types: '),
                h('button', { type: 'button', class: 'chip all' + (st.length ? '' : ' on'), onclick: () => { p.serviceTypes = []; setPresets(); render(); } }, 'All'),
                (opts.serviceTypes || []).map(t => h('button', { type: 'button', class: 'chip' + (st.includes(String(t.id)) ? ' on' : ''), onclick: () => {
                  const n = st.filter(x => x !== String(t.id)); if (!st.includes(String(t.id))) n.push(String(t.id)); p.serviceTypes = n; setPresets(); render(); } }, (st.includes(String(t.id)) ? '✓ ' : '') + t.name))) : null,
              named.length ? h('div', { class: 'rows' }, h('div', { class: 'rows-head', style: 'grid-template-columns:1.4fr 1fr 1fr' }, h('span', null, 'Source'), h('span', null, 'Level (blank = leave)'), h('span', null, 'On / mute')), named.map(x => lvlRow(p, x)))
                : h('div', { class: 'help' }, 'Add sources above first.'));
          }),
          h('button', { type: 'button', class: 'btn small', onclick: () => { presets.push({ name: '', serviceTypes: [], levels: {} }); setPresets(); render(); } }, '+ Add preset')))),
    ];
  }
  // This computer's TF connection, as the band page sees it
  function bandStatus() {
    const el = h('span', { class: 'rx-stat' }, 'Checking…');
    fetch('/api/band', { cache: 'no-store' }).then(r => r.json()).then(s => {
      if (!s.configured) { el.textContent = 'Saved settings have no TF address or no source with an input yet.'; return; }
      el.className = 'rx-stat ' + (s.connected ? 'ok' : 'bad');
      el.textContent = s.connected ? `● Connected${s.model ? ' · ' + s.model : ''} (${s.host})` : `● Not connected${s.error ? ': ' + s.error : ''}`;
    }).catch(e => { el.textContent = e.message; });
    return el;
  }

  // ------------------------------------------------------------ campus link
  // The main campus (hub) keeps every campus's settings; the other campuses' Macs join it with a join code.
  let linkStatus = {}, audioStatus = { sources: [], outputs: [] };
  const isAgent = () => !!(data && data.link && data.link.role === 'campus');
  const AGENT_SECTIONS = [
    { id: 'link', title: 'Campus link', intro: 'This Mac gets its settings from the main campus.', render: renderAgent },
  ];
  const sections = () => isAgent() ? [...AGENT_SECTIONS, SECTIONS.find(x => x.id === 'security')] : SECTIONS.filter(x => x.id !== 'audio' || campusMode() || get('intercom.enabled'));
  const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleString(); };
  const isLinked = c => !!(data.secretsSet[`campuses.${c.id}.link`] || (c.link && c.link.newKey));
  const fmtDelay = s => s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  function linkLine(c) {
    if (c.link && c.link.newKey) return `New join code below. Save, then paste it into Settings on ${c.name}'s Mac.`;
    if (!isLinked(c) || (c.link && c.link.revoke)) return `${c.name || c.id}'s Mac isn't linked yet. Its settings are kept here and used once it joins (Campuses → Make join code). Lists and connection tests need its Mac connected.`;
    const st = linkStatus[c.id];
    if (!st || !st.online) return `${c.name}: not connected${st && st.lastSeen ? ` (last heard ${ago(st.lastSeen)})` : ''}. It keeps running on the last settings it got.`;
    const i = st.info || {}, mark = v => v == null ? null : v ? '✓' : '✗';
    return [`${c.name}: connected`, i.tvs != null ? `${i.tvs} screen${i.tvs === 1 ? '' : 's'} open` : null,
      mark(i.propresenter) && `ProPresenter ${mark(i.propresenter)}`, i.plan ? `Plan: ${i.plan}` : i.planError ? `Planning Center ✗ ${i.planError}` : null,
      mark(i.prodcom) && `Transcript ${mark(i.prodcom)}`, mark(i.spl) && `SPL ${mark(i.spl)}`,
      i.delaySeconds != null ? `${fmtDelay(i.delaySeconds)} behind${i.following ? ', following' : ''}` : null].filter(Boolean).join(' · ');
  }
  function refreshLinkStatus() {
    if (!work || document.hidden) return;
    const want = isAgent() ? section === 'link' : section === 'audio' || (campusMode() && (section === 'campuses' || DEVICE_SECTIONS.includes(section)));
    if (!want) return;
    api('link-status').then(j => {
      linkStatus = j.campuses || {};
      audioStatus = j.audio || audioStatus;
      const as = document.querySelector('[data-audio-status]');
      if (as) as.replaceWith(audioStatusBox());
      if (j.agent) data.link.agent = j.agent;
      document.querySelectorAll('[data-link-line]').forEach(el => {
        const c = (work.campuses || []).find(x => x.id === el.dataset.linkLine);
        if (c) el.textContent = linkLine(c);
      });
      const fs = document.querySelector('[data-follow-state]');
      if (fs && j.agent) fs.textContent = followState(j.agent);
      const a = document.querySelector('[data-agent-status]');
      if (a) a.replaceWith(agentStatus());
    }).catch(() => {});
  }
  setInterval(refreshLinkStatus, 5000);
  const b64url = str => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function newKey() { const a = new Uint8Array(24); crypto.getRandomValues(a); return b64url(String.fromCharCode(...a)).slice(0, 32); }
  function joinCode(c) {
    let addr = String(get('link.address') || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (addr && !/:\d+$/.test(addr)) addr += ':' + (get('port') || 8080);
    return 'dash-join:' + b64url(JSON.stringify({ h: 'http://' + addr, c: c.id || slug(c.name), n: c.name, k: c.link.newKey }));
  }
  function linkCard() {
    const others = (work.campuses || []).filter(c => c.name && (c.id || slug(c.name)) !== work.thisCampus);
    if (!work.link || typeof work.link !== 'object') work.link = {};
    if (!get('link.address') && !/^(localhost|127\.|\[::1\])/.test(location.hostname)) work.link.address = location.host;
    return h('div', { class: 'card' }, h('h3', null, 'Linking the other campuses'),
      h('div', { class: 'card-help' }, 'Each campus’s Mac joins this one with a join code. It gets its settings from here, reports back how it’s doing, and keeps running on the last settings if the link drops. Both computers need Tailscale on (or to be on the same network).'),
      field(F('link.address', 'This computer’s address', 'How the other campuses reach this Mac: its Tailscale name or 100.x.x.x address (Tailscale app → this Mac), e.g. main-campus-mac or 100.101.102.103. Add :port if the web port isn’t 8080.',
        () => textInput('link.address', { placeholder: 'e.g. main-campus-mac' }))),
      others.length ? others.map(c => {
        const id = c.id || slug(c.name), fresh = c.link && c.link.newKey;
        const linked = !!data.secretsSet[`campuses.${id}.link`] && !(c.link && c.link.revoke);
        const make = () => {
          if (!String(get('link.address') || '').trim()) { alert('Fill in this computer’s address first.'); return; }
          if ((linked || fresh) && !confirm(`Make a new join code for ${c.name}? Its current code stops working once you save, and ${c.name}'s Mac has to join again.`)) return;
          c.link = { newKey: newKey() }; markDirty(); render();
        };
        let code = null;
        if (fresh) {
          const box = h('input', { type: 'text', readonly: true, value: joinCode({ ...c, id }), onclick: e => e.target.select() });
          code = h('div', { class: 'ctl' }, h('div', { class: 'inline' }, box,
            h('button', { type: 'button', class: 'btn small', onclick: async () => { box.select(); try { await navigator.clipboard.writeText(box.value); } catch { document.execCommand('copy'); } } }, 'Copy')),
            h('div', { class: 'help' }, `Copy it now and click Save & apply: the code is only shown until you leave this page. Then on ${c.name}'s Mac open Settings → Campuses → Join a main campus and paste it.`));
        }
        const fl = c.follow || {};
        const setF = (k, val) => { c.follow = { ...(c.follow || {}), [k]: val }; markDirty(); };
        const hubName = (work.campuses.find(x => x.id === work.thisCampus) || {}).name || 'the main campus';
        const followCtl = h('div', { class: 'inline' },
          h('span', null, 'Order of service:'),
          h('select', { onchange: e => setF('order', e.target.value) },
            h('option', { value: 'own', selected: fl.order !== 'main' ? true : null }, `${c.name} runs its own (its service type, its own Services Live)`),
            h('option', { value: 'main', selected: fl.order === 'main' ? true : null }, `Follow ${hubName}’s Live, delayed`)),
          h('span', null, 'Delay'),
          h('input', { type: 'number', min: 0, max: 15, step: 0.5, style: 'max-width:6rem', value: fl.delaySeconds == null ? 5 : Math.round(fl.delaySeconds / 6) / 10,
            oninput: e => setF('delaySeconds', e.target.value === '' ? null : Math.round(Number(e.target.value) * 60)) }),
          h('span', { class: 'unit' }, 'min'));
        return h('div', { class: 'row' }, h('div', { class: 'lbl' }, c.name, h('div', { class: 'help', 'data-link-line': id }, linkLine({ ...c, id }))),
          h('div', { class: 'ctl' }, followCtl,
            h('div', { class: 'help' }, `The delay applies to ${hubName}’s clocks, NOW / NEXT and transcript on ${c.name}’s TVs. With “runs its own”, ${c.name} keeps working even when it can’t reach ${hubName}; with “Follow”, it falls back to its own plan if the link drops. ${c.name} can also switch this for the day on its own Settings page.`),
            h('div', { class: 'inline' },
            h('button', { type: 'button', class: 'btn small' + (linked ? '' : ' primary'), onclick: make }, linked ? 'Make a new join code' : 'Make join code'),
            linked || fresh ? h('button', { type: 'button', class: 'btn small danger', onclick: () => {
              if (!confirm(`Unlink ${c.name}? Its Mac keeps its last settings but stops getting changes until it joins again.`)) return;
              c.link = { revoke: true }; markDirty(); render(); } }, 'Unlink') : null), code));
      }) : h('div', { class: 'muted' }, 'Add the other campuses above first.'));
  }
  function joinCard() {
    const code = h('input', { type: 'text', placeholder: 'dash-join:…' });
    const msg = h('div', { class: 'help' });
    return h('div', { class: 'card' }, h('h3', null, 'Join a main campus'),
      h('div', { class: 'card-help' }, 'For a campus whose settings are kept at the main campus (e.g. Campus A or Campus B joining the main campus). On the main campus’s Settings → Campuses, click “Make join code” for this campus and paste the code here. This Mac then gets its settings from there; its own settings stay saved and come back if it ever leaves.'),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Join code'),
        h('div', { class: 'ctl' }, h('div', { class: 'inline' }, code, h('button', { type: 'button', class: 'btn small primary', onclick: async () => {
          msg.className = 'help'; msg.textContent = 'Contacting the main campus…';
          try {
            const r = await api('link-join', { code: code.value });
            if (r.error) throw new Error(r.error);
            overlay(`Joined as ${r.name}. The dashboard is restarting&hellip;`); await waitForRestart(); overlay(null); await load();
          } catch (e) { msg.className = 'err-inline'; msg.textContent = e.message; }
        } }, 'Join')), msg)));
  }
  function agentStatus() {
    const a = data.link.agent || {};
    return h('div', { 'data-agent-status': '' }, a.connecting ? h('span', { class: 'test-out' }, 'Connecting to the main campus…') : a.connected ? h('span', { class: 'test-out ok' }, `✓ Connected${a.lastOk ? ` (checked ${ago(a.lastOk)})` : ''}`)
      : h('span', { class: 'test-out bad' }, `✗ Not connected${a.error ? ': ' + a.error : ''}`),
      h('div', { class: 'help' }, a.cachedAt ? `Running on the settings received ${new Date(a.cachedAt).toLocaleString()}.` : 'No settings received yet.'));
  }
  function followState(a) {
    const f = a.follow || {}, hub = f.hubName || 'the main campus';
    return f.following ? `Now: following ${hub}’s order of service (${Math.round((f.delaySeconds || 0) / 6) / 10} min behind).`
      : f.order === 'main' ? `Now: using ${a.campusName}’s own plan until ${hub}’s feed comes back.` : `Now: running on ${a.campusName}’s own plan and Services Live.`;
  }
  function followCard() {
    const a = data.link.agent || {}, f = a.follow || {}, hub = f.hubName || 'the main campus';
    const msg = h('div', { class: 'help' });
    const state = followState(a);
    return h('div', { class: 'card' }, h('h3', null, 'Order of service today'),
      h('div', { class: 'card-help' }, `Choose whether this campus’s TVs follow ${hub}’s order of service and Services Live (delayed), or run on this campus’s own service type and Services Live. This only changes this campus, takes effect straight away, and stays until you change it back.`),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Order of service'),
        h('div', { class: 'ctl' }, seg([['', `${hub}’s setting (${f.orderFromHub === 'main' ? 'follow' : 'own'})`], ['own', 'Run on our own'], ['main', `Follow ${hub}`]], f.override || '', async val => {
          try { const r = await api('link-order', { order: val }); data.link.agent = r.agent; render(); }
          catch (e) { msg.className = 'err-inline'; msg.textContent = e.message; }
        }), h('div', { class: 'help', 'data-follow-state': '' }, state), msg)),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Delay', h('div', { class: 'help' }, `How far behind ${hub} this campus’s TVs show its clocks, NOW / NEXT and transcript.`)),
        h('div', { class: 'ctl' }, h('div', { class: 'inline' },
          h('b', null, fmtDelay(f.delaySeconds || 0)),
          ...[[-30, '−30s'], [-5, '−5s'], [5, '+5s'], [30, '+30s']].map(([d, l]) => h('button', { type: 'button', class: 'btn small', onclick: () => nudge({ delta: d }) }, l)),
          f.delaySeconds !== f.hubDelaySeconds ? h('button', { type: 'button', class: 'btn small', onclick: () => nudge({ reset: true }) }, `Reset to ${hub}’s setting (${fmtDelay(f.hubDelaySeconds || 0)})`) : null))));
  }
  async function nudge(body) {
    const j = await api('link-delay', body); if (j.agent) data.link.agent = j.agent; render();
  }
  function renderAgent() {
    const a = data.link.agent || {};
    return [h('div', { class: 'card' }, h('h3', null, `This Mac is the ${a.campusName || a.campus} campus`),
      h('div', { class: 'card-help' }, 'Its settings are made on the main campus’s Settings page and arrive here automatically. If the link drops, it keeps running on the last settings it got.'),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Main campus'),
        h('div', { class: 'ctl' }, h('div', null, h('a', { class: 'btn small primary', href: a.hub + '/settings', target: '_blank', rel: 'noopener' }, 'Open the main campus’s Settings')),
          h('span', { class: 'help' }, a.hub))),
      h('div', { class: 'row' }, h('div', { class: 'lbl' }, 'Link'), h('div', { class: 'ctl' }, agentStatus()))),
    followCard(),
    h('div', { class: 'card' }, h('h3', null, 'Leave the campus link'),
      h('div', { class: 'card-help' }, 'This Mac goes back to its own settings (the ones it had before joining).'),
      h('div', null, h('button', { type: 'button', class: 'btn small danger', onclick: async () => {
        if (!confirm('Leave the campus link? This Mac stops getting settings from the main campus.')) return;
        await api('link-leave', {}); overlay('Left the campus link. The dashboard is restarting&hellip;'); await waitForRestart(); overlay(null); await load();
      } }, 'Leave')))];
  }

  // ------------------------------------------------------------ render
  function sectionHasErrors(id) {
    const pre = { campuses: ['campuses', 'thisCampus'], chat: ['chat.'], alerts: ['keywordAlerts', 'keywordFlashSeconds', 'keywordChatSeconds', 'keywordItemSeconds', 'keywordTimerSeconds', 'cueGoSeconds', 'cueOnSeconds'], general: ['title', 'logo', 'port', 'showServiceCountdown', 'serviceLength', 'serviceLead'], propresenter: ['propresenter.'], pco: ['pco.'], mics: ['mics.'],
                  shure: ['shure.'], prodcom: ['prodcom.', 'comms.'], audio: ['audio.'], intercom: ['intercom', 'https.'], spl: ['spl.'], pages: ['views.', 'signageUrl'] }[id] || [];
    return errors.some(e => pre.some(p => e.path === p || e.path.startsWith(p)));
  }
  function renderNav() {
    $('nav').replaceChildren(...sections().map(s => h('button', { type: 'button', class: s.id === section ? 'on' : null,
      onclick: () => { section = s.id; render(); window.scrollTo(0, 0); } }, s.title, sectionHasErrors(s.id) ? h('span', { class: 'dot', title: 'Needs attention' }) : null)));
  }
  function render() {
    if (!work) return;
    const s = sections().find(x => x.id === section) || sections()[0];
    section = s.id;
    const kids = [h('h2', null, s.title), h('p', { class: 'intro' }, s.intro)];
    if (data.demo) kids.push(h('div', { class: 'card muted' }, 'Demo mode: settings are saved, but the dashboard keeps showing sample data.'));
    if (campusMode() && DEVICE_SECTIONS.includes(section)) {
      if (editCampus >= work.campuses.length) editCampus = 0;
      kids.push(h('div', { class: 'card campus-pick' }, h('span', { class: 'lbl' }, 'Settings for campus:'),
        seg(work.campuses.map((c, i) => [i, (c.name || c.id) + (c.id === work.thisCampus ? ' (this computer)' : '')]), editCampus, i => {
          editCampus = i; delete tagsUi.shureMapRows; window.__splRaw = window.__splInputs = null; render(); }),
        section === 'pco' ? h('div', { class: 'help' }, 'The sign-in is shared by every campus; which plans to show is set per campus.') : null,
        remoteCampus() ? h('div', { class: 'help' }, linkLine(remoteCampus())) : null));
    }
    const scroll = window.scrollY;
    $('main').replaceChildren(...kids, ...s.render().filter(Boolean));
    window.scrollTo(0, scroll);
    renderNav();
  }

  // ------------------------------------------------------------ start
  fetch('/api/admin/status', { cache: 'no-store' }).then(r => r.json()).then(s => {
    if (!s.hasPassword) showGate(false);
    else if (!s.loggedIn) showGate(true);
    else load().catch(e => { overlay('Could not load the settings: ' + e.message); });
  }).catch(() => overlay('Can’t reach the dashboard server.'));
})();

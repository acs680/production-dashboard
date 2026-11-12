/* ProPresenter controls drawer, on pages with "controls" turned on (Settings → Pages).
   Every action needs the Controls PIN; the screen remembers it once it's right.
   Gets its data from app.js through "dash:*" events. Plain older JavaScript, like app.js. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = null, view = null, pp = null, ppRecv = 0, ctl = null, open = false, pco = null, live = null;
  var GROUPS = [['live', 'Services Live'], ['timers', 'Timers'], ['stage', 'Stage message'], ['layouts', 'Stage layouts'], ['slides', 'Slides'], ['macros', 'Macros'], ['looks', 'Looks'], ['props', 'Props'], ['clear', 'Clear']];
  var LAYERS = [['slide', 'Slide'], ['media', 'Media'], ['video_input', 'Video input'], ['props', 'Props'], ['messages', 'Messages'], ['announcements', 'Announcements'], ['audio', 'Audio']];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function key(x) { return String(x == null ? '' : x).trim().toLowerCase(); }
  function lsGet(k) { try { return localStorage.getItem('ctl.' + k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { if (v) localStorage.setItem('ctl.' + k, v); else localStorage.removeItem('ctl.' + k); } catch (e) { /* private mode */ } }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmt(sec) {
    if (sec == null) return '--:--';
    var neg = sec < 0, s = Math.abs(sec), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
    return (neg ? '-' : '') + (h ? h + ':' + pad(m) : m) + ':' + pad(r);
  }
  function enabled() { return !!(cfg && cfg.controlsEnabled && view && view.controls); }
  // Docked: the page's layout has a Controls column, so the controls live there (no button, always open)
  function docked() { return enabled() && typeof window.__dashInLayout === 'function' && window.__dashInLayout('controls'); }
  function wants(g) { var l = (view && view.controlGroups) || []; return !l.length || l.indexOf('*') >= 0 || l.map(key).indexOf(g) >= 0; }

  // ------------------------------------------------------------ talking to the dashboard
  function send(body, done) {
    body.pin = lsGet('pin');
    body.page = (view && view.title) || location.pathname;
    var x = new XMLHttpRequest();
    x.open('POST', '/api/control');
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Dashboard-Control', '1');
    x.onload = function () {
      var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 401 && j.needPin) { lsSet('pin', ''); render(); toast(j.error || 'Enter the Controls PIN', true); }
      else if (x.status !== 200) toast(j.error || ('Error ' + x.status), true);
      else toast(j.message || 'Done', false);
      if (done) done(x.status, j);
    };
    x.onerror = function () { toast('Can’t reach the dashboard server', true); };
    x.send(JSON.stringify(body));
  }
  var toastT = null;
  function toast(msg, bad) {
    var t = $('ctlToast');
    t.textContent = (bad ? '✗ ' : '✓ ') + msg;
    t.className = 'ctl-toast ' + (bad ? 'bad' : 'ok');
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.className = 'ctl-toast hidden'; }, bad ? 5000 : 2200);
  }

  // ------------------------------------------------------------ the drawer
  var sigs = {};
  function section(id, title) {
    return '<section class="ctl-sec" id="ctlSec-' + id + '"><h3>' + esc(title) + '</h3><div class="ctl-sec-body" id="ctlBody-' + id + '"></div></section>';
  }
  function render() {
    toggle($('ctlOpen'), 'hidden', !enabled() || docked());
    if (!enabled()) { setOpen(false); return; }
    if (docked()) { open = true; if ($('ctlToast').parentNode !== $('ctlPanel')) $('ctlPanel').appendChild($('ctlToast')); }
    var body = docked() ? $('ctlPanelBody') : $('ctlBody');
    (docked() ? $('ctlBody') : $('ctlPanelBody')).innerHTML = '';
    sigs = {};
    if (!lsGet('pin')) {
      body.innerHTML = '<form id="ctlPinForm" class="ctl-pin"><p>Enter the Controls PIN to use the ProPresenter controls on this screen.</p>' +
        '<input id="ctlPin" type="password" inputmode="numeric" autocomplete="off" placeholder="Controls PIN"><button type="submit">Unlock</button></form>';
      $('ctlPinForm').onsubmit = function (e) {
        e.preventDefault();
        var v = $('ctlPin').value;
        if (!v) return;
        lsSet('pin', v);
        send({ action: 'check' }, function (st) { if (st === 200) render(); });
      };
      return;
    }
    var html = '';
    for (var i = 0; i < GROUPS.length; i++) if (wants(GROUPS[i][0])) html += section(GROUPS[i][0], GROUPS[i][1]);
    html += '<div class="ctl-foot"><button type="button" id="ctlLock" class="ctl-link">Lock this screen</button></div>';
    body.innerHTML = html;
    $('ctlLock').onclick = function () { lsSet('pin', ''); render(); };
    if (wants('stage')) {
      $('ctlBody-stage').innerHTML = '<div class="ctl-now" id="ctlStageNow"></div><textarea id="ctlStageText" rows="2" maxlength="500" placeholder="Message for the stage display"></textarea>' +
        '<div class="ctl-row"><button type="button" class="primary" id="ctlStageShow">Show</button><button type="button" id="ctlStageClear">Clear</button></div>';
      $('ctlStageShow').onclick = function () { var t = $('ctlStageText').value; if (t.replace(/\s/g, '')) send({ action: 'stage', text: t }); };
      $('ctlStageClear').onclick = function () { send({ action: 'stage', text: '' }); };
    }
    if (wants('clear')) {
      $('ctlBody-clear').innerHTML = '<div class="ctl-grid">' + LAYERS.map(function (l) { return '<button type="button" data-layer="' + l[0] + '">' + esc(l[1]) + '</button>'; }).join('') +
        '<button type="button" class="danger" data-layer="all">Clear all</button></div>';
      $('ctlBody-clear').onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var l = b.getAttribute('data-layer');
        if (l === 'all' && !confirm('Clear every layer in ProPresenter?')) return;
        send({ action: 'clear', layer: l });
      };
    }
    update();
  }
  function updateStage() { var n = $('ctlStageNow'), m = pp && pp.stageMessage; if (n) n.innerHTML = m ? 'Showing: <b>' + esc(m) + '</b>' : '<span class="muted">No stage message showing</span>'; }
  // Each group draws on its own: a problem in one shows in its box and never blanks the others
  var PARTS = [['live', updateLive], ['timers', updateTimers], ['stage', updateStage], ['layouts', updateLayouts],
               ['slides', updateSlides], ['macros', updateMacros], ['looks', updateLooks], ['props', updateProps]];
  function update() {
    if (!open || !enabled() || !lsGet('pin')) return;
    for (var i = 0; i < PARTS.length; i++) {
      if (!wants(PARTS[i][0])) continue;
      try { PARTS[i][1](); }
      catch (err) {
        var box = $('ctlBody-' + PARTS[i][0]), msg = 'This part of the controls hit a problem: ' + (err && err.message || err);
        if (window.console) console.error('Controls (' + PARTS[i][0] + '):', err);
        if (box && sigs[PARTS[i][0]] !== 'error:' + msg) { sigs[PARTS[i][0]] = 'error:' + msg; box.innerHTML = '<div class="ctl-err">' + esc(msg) + '</div>'; }
      }
    }
  }

  // ---- Planning Center Services Live: who controls it, previous / next, and the items to step to
  function updateLive() {
    var box = $('ctlBody-live'); if (!box) return;
    var its = (pco && pco.items) || [], cur = live && live.currentItemId, ok = pco && pco.ok && !pco.followMain;
    // Item notes under each item, if this page asks for them (Settings → Pages → Controls)
    var showNotes = !!(view && view.controlLiveNotes), cats = ((view && view.controlLiveNoteCategories) || []).map(key);
    var notesOf = function (i) {
      if (!showNotes || !i.notes) return [];
      return i.notes.filter(function (n) { return n && n.content && (!cats.length || cats.indexOf('*') >= 0 || cats.indexOf(key(n.category)) >= 0); });
    };
    var sig = (ok ? 'ok' : (pco && pco.followMain ? 'follow' : 'no')) + '#' + its.map(function (i) { return i.id + i.type + JSON.stringify(notesOf(i)); }).join('|');
    if (sig !== sigs.live) {
      sigs.live = sig;
      box.innerHTML = !ok ? '<div class="muted">' + (pco && pco.followMain ? 'This campus follows the main campus’s Live, so it can’t be controlled here. Switch to its own plan (Settings → Campus link) to control Live.'
          : esc((pco && pco.error) || 'Planning Center isn’t connected')) + '</div>'
        : '<div class="ctl-now" id="ctlLiveWho"></div>' +
          '<div class="ctl-row"><button type="button" class="big" data-live="live-previous">◀ Previous item</button><button type="button" class="big primary" data-live="live-next">Next item ▶</button></div>' +
          '<div class="ctl-items">' + its.map(function (i) {
            return i.type === 'header' ? '<div class="ctl-item-h">' + esc(i.title) + '</div>'
              : '<button type="button" class="ctl-item" data-item="' + esc(i.id) + '"><span class="ctl-item-t">' + esc(i.title) + '</span>' +
                notesOf(i).map(function (n) { return '<span class="ctl-item-note"><b>' + esc(n.category) + '</b> ' + esc(n.content).replace(/\n/g, '<br>') + '</span>'; }).join('') + '</button>';
          }).join('') + '</div>';
      box.onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var act = b.getAttribute('data-live');
        if (act === 'take') {
          if (live && live.controller && !live.mine && !confirm(live.controller.name + ' is controlling Live. Take control from them?')) return;
          return send({ action: 'live-control', take: true });
        }
        if (act === 'release') return send({ action: 'live-control', take: false });
        if (act) return send({ action: act });
        if (b.getAttribute('data-item')) send({ action: 'live-jump', itemId: b.getAttribute('data-item') });
      };
    }
    if (!ok) return;
    var who = $('ctlLiveWho');
    var c = live && live.controller, html = c ? (live.mine ? 'Controlled from the dashboard (as <b>' + esc(live.me || c.name) + '</b>)' : 'Controlled by <b>' + esc(c.name) + '</b>')
      : 'Nobody is controlling Live';
    html += ' <button type="button" class="ctl-small" data-live="' + (live && live.mine ? 'release' : 'take') + '">' + (live && live.mine ? 'Release control' : 'Take control') + '</button>';
    if (who && who.getAttribute('data-sig') !== html) { who.setAttribute('data-sig', html); who.innerHTML = html; }
    var btns = box.querySelectorAll('.ctl-item'), nextSet = false, seen = false;
    for (var i = 0; i < btns.length; i++) {
      var id = btns[i].getAttribute('data-item'), cls = 'ctl-item';
      if (id === String(cur)) { cls += ' on'; seen = true; }
      else if (seen && !nextSet) { cls += ' next'; nextSet = true; }
      if (btns[i].className !== cls) btns[i].className = cls;
    }
  }

  // ---- timers: every ProPresenter timer, with live values
  function timerList() { return (pp && (pp.allTimers || pp.timers)) || []; }
  function timerNow(t) {
    if (t.seconds == null) return null;
    if (t.state !== 'running' && t.state !== 'overrunning') return t.seconds;
    var e = Math.floor((Date.now() - ppRecv) / 1000);
    return t.type === 'elapsed' ? t.seconds + e : t.seconds - e;
  }
  function updateTimers() {
    var box = $('ctlBody-timers'); if (!box) return;
    var list = timerList();
    var sig = list.map(function (t) { return t.id + t.type; }).join('|') + (pp && pp.connected ? '' : '!');
    if (sig !== sigs.timers) {
      sigs.timers = sig;
      box.innerHTML = !pp || !pp.connected ? '<div class="muted">ProPresenter isn’t connected.</div>' : !list.length ? '<div class="muted">No timers in ProPresenter.</div>' :
        list.map(function (t) {
          return '<div class="ctl-timer" data-id="' + esc(t.id) + '"><div class="ctl-timer-top"><span class="ctl-timer-name">' + esc(t.name) + '</span><span class="ctl-timer-val">--:--</span></div>' +
            '<div class="ctl-row">' +
            '<button type="button" data-op="start" title="Start">▶ Start</button><button type="button" data-op="stop" title="Stop">❚❚ Stop</button><button type="button" data-op="reset" title="Reset">↺ Reset</button>' +
            '<button type="button" data-add="-60">−1m</button><button type="button" data-add="60">+1m</button>' +
            (t.type === 'countdown' ? '<input class="ctl-set" placeholder="mm:ss" aria-label="New length"><button type="button" data-set="1">Set</button>' : '') +
            '</div></div>';
        }).join('');
      box.onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var row = b.closest('.ctl-timer'), id = row.getAttribute('data-id');
        if (b.getAttribute('data-op')) send({ action: 'timer', id: id, op: b.getAttribute('data-op') });
        else if (b.getAttribute('data-add')) send({ action: 'timer-add', id: id, seconds: Number(b.getAttribute('data-add')) });
        else if (b.getAttribute('data-set')) {
          var v = row.querySelector('.ctl-set').value.trim(), parts = v.split(':').map(Number), s = 0;
          for (var i = 0; i < parts.length; i++) s = s * 60 + (parts[i] || 0);
          if (!v || isNaN(s)) return toast('Type a length like 25:00', true);
          if (parts.length === 1) s *= 60;            // "25" means 25 minutes
          send({ action: 'timer-set', id: id, seconds: s });
        }
      };
    }
    var rows = box.querySelectorAll('.ctl-timer');
    for (var i = 0; i < rows.length && i < list.length; i++) {
      var t = list[i], v = rows[i].querySelector('.ctl-timer-val');
      v.textContent = fmt(timerNow(t));
      rows[i].className = 'ctl-timer ' + (t.state || '');
    }
  }

  // ---- slides: previous / next, and the current presentation's slides
  function updateSlides() {
    var box = $('ctlBody-slides'); if (!box) return;
    var p = ctl && ctl.presentation, idx = ctl ? ctl.slideIndex : null;
    var sig = (p ? p.id + ':' + p.slides.length : '-') + (ctl && ctl.ok ? '' : '!');
    if (sig !== sigs.slides) {
      sigs.slides = sig;
      box.innerHTML = '<div class="ctl-row"><button type="button" class="big" data-dir="previous">◀ Previous</button><button type="button" class="big primary" data-dir="next">Next ▶</button></div>' +
        '<div class="ctl-pres" id="ctlPresName"></div>' +
        (p ? '<div class="ctl-slides">' + p.slides.map(function (s) {
          return '<button type="button" class="ctl-slide" data-index="' + s.index + '"' + (s.color ? ' style="border-color:' + s.color + '"' : '') + '>' +
            '<img loading="lazy" alt="" src="/api/control/thumb?p=' + encodeURIComponent(p.id) + '&i=' + s.index + '" onerror="this.style.display=\'none\'">' +
            '<span class="ctl-slide-n">' + (s.index + 1) + (s.group ? ' · ' + esc(s.group) : '') + '</span>' +
            '<span class="ctl-slide-t">' + esc(s.label || s.text) + '</span></button>';
        }).join('') + '</div>' : '');
      box.onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return;
        if (b.getAttribute('data-dir')) send({ action: 'slide', dir: b.getAttribute('data-dir') });
        else send({ action: 'slide', index: Number(b.getAttribute('data-index')) });
      };
    }
    var name = $('ctlPresName');
    if (name) name.innerHTML = !ctl || !ctl.ok ? '<span class="muted">' + esc((ctl && ctl.error) || 'ProPresenter isn’t connected') + '</span>'
      : p ? '<b>' + esc(p.name) + '</b> · slide ' + (idx == null ? '–' : idx + 1) + ' of ' + p.slides.length : '<span class="muted">No presentation is showing</span>';
    var all = box.querySelectorAll('.ctl-slide');
    for (var i = 0; i < all.length; i++) all[i].className = 'ctl-slide' + (Number(all[i].getAttribute('data-index')) === idx ? ' on' : '');
  }

  // ---- macros and looks
  function updateMacros() {
    var box = $('ctlBody-macros'); if (!box) return;
    var want = ((view && view.controlMacros) || []).map(key), all = !want.length || want.indexOf('*') >= 0;
    var list = ((ctl && ctl.macros) || []).filter(function (m) { return all || want.indexOf(key(m.name)) >= 0; });
    var sig = list.map(function (m) { return m.id + m.name + m.color; }).join('|');
    if (sig === sigs.macros) return;
    sigs.macros = sig;
    box.innerHTML = list.length ? '<div class="ctl-grid">' + list.map(function (m) {
      return '<button type="button" data-id="' + esc(m.id) + '"' + (m.color ? ' style="border-left:0.5rem solid ' + m.color + '"' : '') + '>' + esc(m.name) + '</button>';
    }).join('') + '</div>' : '<div class="muted">No macros' + (all ? ' in ProPresenter.' : ' match this page’s list.') + '</div>';
    box.onclick = function (e) { var b = e.target.closest('button'); if (b) send({ action: 'macro', id: b.getAttribute('data-id') }); };
  }
  // ---- stage layouts: for each stage screen, its layouts (the one showing is highlighted)
  function updateLayouts() {
    var box = $('ctlBody-layouts'); if (!box) return;
    var layouts = (ctl && ctl.stageLayouts) || [], screens = (ctl && ctl.stageScreens) || [];
    var sig = layouts.map(function (l) { return l.id + l.name; }).join('|') + '#' + screens.map(function (s) { return s.id + s.name + '=' + s.layout; }).join('|');
    if (sig === sigs.layouts) return;
    sigs.layouts = sig;
    if (!layouts.length || !screens.length) { box.innerHTML = '<div class="muted">' + (layouts.length ? 'No stage screens are set up in ProPresenter.' : 'No stage layouts in ProPresenter.') + '</div>'; return; }
    var row = function (id, name, cur) {
      return '<div class="ctl-screen"><div class="ctl-screen-name">' + esc(name) + '</div><div class="ctl-grid">' + layouts.map(function (l) {
        return '<button type="button" data-screen="' + esc(id) + '" data-layout="' + esc(l.id) + '"' + (cur === l.id ? ' class="on"' : '') + '>' + esc(l.name) + '</button>';
      }).join('') + '</div></div>';
    };
    box.innerHTML = screens.map(function (s) { return row(s.id, s.name, s.layout); }).join('') + (screens.length > 1 ? row('all', 'All stage screens', null) : '');
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      send({ action: 'stage-layout', id: b.getAttribute('data-screen') === 'all' ? '' : b.getAttribute('data-screen'), screen: b.getAttribute('data-screen'), layout: b.getAttribute('data-layout') });
    };
  }
  function updateLooks() {
    var box = $('ctlBody-looks'); if (!box) return;
    var list = (ctl && ctl.looks) || [];
    var sig = list.map(function (m) { return m.id + m.name; }).join('|') + '#' + (ctl && ctl.currentLook);
    if (sig === sigs.looks) return;
    sigs.looks = sig;
    box.innerHTML = list.length ? '<div class="ctl-grid">' + list.map(function (m) {
      return '<button type="button" data-id="' + esc(m.id) + '"' + (ctl.currentLook === m.id ? ' class="on"' : '') + '>' + esc(m.name) + '</button>';
    }).join('') + '</div>' : '<div class="muted">No looks in ProPresenter.</div>';
    box.onclick = function (e) { var b = e.target.closest('button'); if (b) send({ action: 'look', id: b.getAttribute('data-id') }); };
  }

  // Props: tap to show, tap again (lit while it's showing) to take it off
  function updateProps() {
    var box = $('ctlBody-props'); if (!box) return;
    var list = (ctl && ctl.props) || [];
    var sig = list.map(function (m) { return m.id + m.name + (m.on ? '+' : ''); }).join('|');
    if (sig === sigs.props) return;
    sigs.props = sig;
    box.innerHTML = list.length ? '<div class="ctl-grid">' + list.map(function (m) {
      return '<button type="button" data-id="' + esc(m.id) + '"' + (m.on ? ' class="on"' : '') + ' title="' + (m.on ? 'Showing: tap to take it off' : 'Tap to show') + '">' + esc(m.name) + '</button>';
    }).join('') + '</div><div class="ctl-row"><button type="button" data-clear-props>Clear all props</button></div>' : '<div class="muted">No props in ProPresenter.</div>';
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-clear-props')) return send({ action: 'props-clear' });
      send({ action: 'prop', id: b.getAttribute('data-id'), on: !b.classList.contains('on') });
    };
  }

  function toggle(el, cls, on) { if (el) el.classList[on ? 'add' : 'remove'](cls); }
  function setOpen(v) {
    open = v;
    toggle($('ctlDrawer'), 'hidden', !v);
    toggle(document.body, 'ctl-drawer-open', v);
    if (v) render();
  }
  // Pop out: the same page with ?popout=controls, showing only the controls, in a window of its own
  var POPPED = /[?&]popout=controls(&|$)/.test(location.search);
  function popOut() {
    var q = location.search.replace(/^\?/, '').split('&').filter(function (p) { return p && !/^(popout|mobile)=/.test(p); });
    q.push('popout=controls');
    var w = window.open(location.pathname + '?' + q.join('&'), 'dashControls' + location.pathname.replace(/\W/g, '_'), 'popup=yes,width=560,height=900');
    if (!w) { toast('The browser blocked the new window. Allow pop-ups for this page and try again.', true); return; }
    try { w.focus(); } catch (e) { /* fine */ }
    if (!docked()) setOpen(false);
  }
  var pops = document.querySelectorAll('[data-popout]');
  for (var pi = 0; pi < pops.length; pi++) { if (POPPED) pops[pi].className += ' hidden'; else pops[pi].onclick = popOut; }
  $('ctlOpen').onclick = function () { setOpen(!open); };
  $('ctlClose').onclick = function () { setOpen(false); };

  document.addEventListener('dash:config', function (e) { cfg = e.detail.cfg; view = e.detail.view; render(); });
  document.addEventListener('dash:pp', function (e) { pp = e.detail; ppRecv = Date.now(); });
  document.addEventListener('dash:ppctl', function (e) { ctl = e.detail; update(); });
  document.addEventListener('dash:pco', function (e) { pco = e.detail; update(); });
  document.addEventListener('dash:live', function (e) { live = e.detail; update(); });
  // Whatever app.js already sent before this script started
  var last = window.__dashLast || {};
  if (last['dash:pp']) { pp = last['dash:pp']; ppRecv = Date.now(); }
  if (last['dash:ppctl']) ctl = last['dash:ppctl'];
  if (last['dash:pco']) pco = last['dash:pco'];
  if (last['dash:live']) live = last['dash:live'];
  if (last['dash:config']) { cfg = last['dash:config'].cfg; view = last['dash:config'].view; render(); }
  setInterval(update, 500);
})();

/* Cues: the producer's cue lights (alerts with the trigger "Cue"), on pages with "Cues" turned on (Settings →
   Pages). A Cues button opens them in a drawer; a layout can dock them as a panel; ?popout=cues gives them a
   window of their own. Each cue is a tile: tap to show it (two-step cues: STANDBY, then GO), tap again to clear.
   The tile fills with the cue's color while it's on, and counts the pages that acknowledged it.
   Firing uses the Controls PIN (shared with the Controls). Plain older JavaScript, like app.js. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = null, view = null, alertSt = null, open = false;
  var COLORS = { red: '#ff4d4f', amber: '#ffb020', orange: '#ff8a1f', yellow: '#ffd60a', green: '#34d17a', blue: '#4ea1ff', purple: '#c77dff', white: '#ffffff' };
  function color(c) { c = String(c || '').toLowerCase(); return COLORS[c] || (/^#[0-9a-f]{3,8}$/.test(c) ? c : COLORS.red); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function key(x) { return String(x == null ? '' : x).trim().toLowerCase(); }
  function pin() { try { return localStorage.getItem('ctl.pin') || ''; } catch (e) { return ''; } }
  function setPin(v) { try { if (v) localStorage.setItem('ctl.pin', v); else localStorage.removeItem('ctl.pin'); } catch (e) { /* private mode */ } }
  var POPPED = /[?&]popout=cues(&|$)/.test(location.search);

  function enabled() { return !!(cfg && cfg.controlsEnabled && view && view.cues); }
  function docked() { return enabled() && typeof window.__dashInLayout === 'function' && window.__dashInLayout('cues'); }
  function body() { return docked() ? $('cuePanelBody') : $('cueBody'); }
  function cues() { return ((cfg && cfg.keywordAlerts) || []).filter(function (a) { return a.trigger === 'cue'; }); }
  // the pages that show this cue (their "Alerts on this page" includes it)
  function pagesOf(name) {
    var out = [], vs = (cfg && cfg.views) || {};
    for (var n in vs) {
      var w = ((vs[n] && vs[n].alerts) || ['*']).map(key);
      if (w.indexOf('*') >= 0 || w.indexOf(key(name)) >= 0) out.push({ id: n, title: vs[n].title || (n === 'worship' ? 'Main dashboard' : n) });
    }
    return out;
  }

  var toastT = null;
  function toast(msg, bad) {
    var t = $('cueToast'); if (!t) return;
    t.textContent = (bad ? '✗ ' : '✓ ') + msg;
    t.className = 'ctl-toast ' + (bad ? 'bad' : 'ok');
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.className = 'ctl-toast hidden'; }, bad ? 5000 : 1800);
  }
  function send(b, done) {
    b.pin = pin(); b.page = (view && view.title) || location.pathname;
    var x = new XMLHttpRequest();
    x.open('POST', '/api/control'); x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('X-Dashboard-Control', '1');
    x.onload = function () {
      var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 401 && j.needPin) { setPin(''); render(); toast(j.error || 'Enter the Controls PIN', true); }
      else if (x.status !== 200) toast(j.error || ('Error ' + x.status), true);
      else toast(j.message || 'Done', false);
      if (done) done(x.status, j);
    };
    x.onerror = function () { toast('Can’t reach the dashboard server', true); };
    x.send(JSON.stringify(b));
  }

  var sig = '';
  function render() {
    var on = enabled();
    toggle($('cueOpen'), 'hidden', !on || docked() || POPPED);
    if (!on) { setOpen(false); return; }
    if (docked()) { open = true; if ($('cueToast').parentNode !== $('cuePanel')) $('cuePanel').appendChild($('cueToast')); }
    var b = body(); if (!b) return;
    (docked() ? $('cueBody') : $('cuePanelBody')).innerHTML = '';
    sig = '';
    if (!pin()) {
      b.innerHTML = '<form class="ctl-pin" id="cuePinForm"><p>Enter the Controls PIN to run cues on this screen.</p>' +
        '<input id="cuePin" type="password" inputmode="numeric" autocomplete="off" placeholder="Controls PIN"><button type="submit">Unlock</button></form>';
      $('cuePinForm').onsubmit = function (e) {
        e.preventDefault();
        var v = $('cuePin').value; if (!v) return;
        setPin(v);
        send({ action: 'check' }, function (st) { if (st === 200) render(); });
      };
      return;
    }
    b.innerHTML = '<div class="cue-tiles" id="cueTiles"></div><div class="ctl-foot"><button type="button" class="ctl-link" id="cueLock">Lock this screen</button></div>';
    $('cueLock').onclick = function () { setPin(''); render(); };
    $('cueTiles').onclick = function (e) { var t = e.target.closest('[data-cue]'); if (t) send({ action: 'cue', name: t.getAttribute('data-cue') }); };
    update();
  }
  // Each tap moves a cue on a step; the server says where each one is (alertState.active / .dismissed)
  function update() {
    var box = $('cueTiles'); if (!box || !enabled() || !open) return;
    var list = cues(), act = (alertSt && alertSt.active) || [], dis = (alertSt && alertSt.dismissed) || {};
    var shape = list.map(function (c) { return c.name; }).join('|');
    if (shape !== sig) {
      sig = shape;
      box.innerHTML = list.length ? list.map(function (c) {
        return '<button type="button" class="cue-tile" data-cue="' + esc(c.name) + '"><span class="cue-name">' + esc(c.name) + '</span>' +
          '<span class="cue-foot"><span class="cue-state"></span><span class="cue-acks"></span></span></button>';
      }).join('') : '<div class="muted">No cues yet. Add an alert with the trigger “Cue” under Settings → Alerts.</div>';
    }
    var tiles = box.querySelectorAll('.cue-tile');
    for (var i = 0; i < tiles.length; i++) {
      var name = tiles[i].getAttribute('data-cue'), c = list.filter(function (x) { return x.name === name; })[0] || {};
      var cur = act.filter(function (x) { return x.kind === 'cue' && x.name === name; })[0], ph = cur && cur.phase;
      var two = c.cueMode === 'standby';
      var col = color((ph === 'go' && c.goColor) || (two && ph !== 'go' && c.standbyColor) || c.color);
      tiles[i].className = 'cue-tile' + (cur ? ' on' : '') + (ph ? ' ' + ph : '');
      tiles[i].style.setProperty('--cue', col);
      tiles[i].querySelector('.cue-state').textContent = !cur ? (two ? 'tap for STANDBY' : 'tap to show')
        : ph === 'standby' ? 'STANDBY · tap for GO' : ph === 'go' ? 'GO · tap to clear' : 'ON · tap to clear';
      // acknowledgements: "2/3 ✓", with the pages in the tooltip
      var pages = pagesOf(name), d = cur ? dis[name + '|' + cur.key] : null, acked = (d && d.pages) || [];
      var ok = pages.filter(function (p) { return d && (d.all || acked.indexOf(p.id) >= 0); });
      var a = tiles[i].querySelector('.cue-acks');
      a.textContent = cur && pages.length ? ok.length + '/' + pages.length + ' ✓' : '';
      tiles[i].title = pages.length ? 'Shows on: ' + pages.map(function (p) { return (ok.indexOf(p) >= 0 ? '✓ ' : '') + p.title; }).join(', ') : 'No page shows this cue (Settings → Pages → Alerts on this page)';
    }
  }

  function toggle(el, cls, on) { if (el) el.classList[on ? 'add' : 'remove'](cls); }
  function setOpen(v) {
    open = v;
    toggle($('cueDrawer'), 'hidden', !v || docked());
    if (v) render();
  }
  $('cueOpen').onclick = function () { setOpen(!open); };
  $('cueClose').onclick = function () { setOpen(false); };
  // Pop out: the same page with ?popout=cues, only the cues, in a window of their own
  var pops = document.querySelectorAll('[data-popout-cues]');
  for (var pi = 0; pi < pops.length; pi++) {
    if (POPPED) pops[pi].className += ' hidden';
    else pops[pi].onclick = function () {
      var q = location.search.replace(/^\?/, '').split('&').filter(function (p) { return p && !/^(popout|mobile)=/.test(p); });
      q.push('popout=cues');
      var w = window.open(location.pathname + '?' + q.join('&'), 'dashCues' + location.pathname.replace(/\W/g, '_'), 'popup=yes,width=520,height=760');
      if (!w) { toast('The browser blocked the new window. Allow pop-ups for this page and try again.', true); return; }
      if (!docked()) setOpen(false);
    };
  }

  document.addEventListener('dash:config', function (e) { cfg = e.detail.cfg; view = e.detail.view; render(); });
  document.addEventListener('dash:layout', function () { if (cfg) render(); });
  document.addEventListener('dash:alertState', function (e) { alertSt = e.detail; update(); });
  var last = window.__dashLast || {};
  if (last['dash:alertState']) alertSt = last['dash:alertState'];
  if (last['dash:config']) { cfg = last['dash:config'].cfg; view = last['dash:config'].view; render(); }
})();

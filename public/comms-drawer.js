/* Comms drawer on dashboard pages whose page settings pick an intercom station (Settings → Pages). */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = null, view = null, ic = null, open = false;
  function lsGet(k) { try { return localStorage.getItem('ic.' + k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { if (v) localStorage.setItem('ic.' + k, v); else localStorage.removeItem('ic.' + k); } catch (e) {} }
  function enabled() { return !!(cfg && cfg.intercomEnabled && view && view.commsStation); }
  function setOpen(v) {
    open = v;
    $('icDrawer').classList.toggle('hidden', !v);
    document.body.classList.toggle('ctl-drawer-open', v);
    if (v && !ic) start();
  }
  function start() {
    var body = $('icBody');
    if (cfg.intercomNeedPin && !lsGet('pin')) {
      body.innerHTML = '<form class="ctl-pin" id="icPinForm"><p>Enter the intercom PIN to use Comms on this screen.</p><input id="icPin" type="password" inputmode="numeric" autocomplete="off" placeholder="Intercom PIN"><button type="submit">Join</button></form>';
      $('icPinForm').onsubmit = function (e) { e.preventDefault(); lsSet('pin', $('icPin').value); start(); };
      return;
    }
    ic = window.Intercom.mount(body, { station: view.commsStation, name: view.title || view.commsStation, pin: lsGet('pin'),
      secureUrl: cfg.secureUrl ? cfg.secureUrl + location.pathname : null,
      onError: function (msg) { ic = null; if (/PIN/.test(msg)) { lsSet('pin', ''); start(); body.insertAdjacentHTML('afterbegin', '<div class="ctl-err">' + msg + '</div>'); } } });
  }
  // ---- background listening (e.g. a green room screen): no button, listen only, always on
  var bg = null, bgNote = null;
  function background() { return enabled() && view.commsMode === 'background'; }
  function note(text, onClick) {
    if (!bgNote) { bgNote = document.createElement('button'); bgNote.type = 'button'; bgNote.className = 'ic-bg-note'; document.body.appendChild(bgNote); }
    bgNote.textContent = text; bgNote.onclick = onClick; bgNote.classList.toggle('hidden', !text);
  }
  function startBackground() {
    if (bg) return;
    if (cfg.intercomNeedPin && !lsGet('pin')) {
      return note('Comms: enter the intercom PIN to listen', function () { var p = window.prompt('Intercom PIN'); if (p) { lsSet('pin', p); note(''); startBackground(); } });
    }
    var box = document.createElement('div'); box.className = 'hidden'; box.id = 'icBackground'; document.body.appendChild(box);
    bg = window.Intercom.mount(box, { station: view.commsStation, name: view.title || view.commsStation, pin: lsGet('pin'), listenOnly: true,
      volume: (Number(view.commsVolume) || 100) / 100,
      onError: function (msg) { bg = null; box.remove(); if (/PIN/.test(msg)) { lsSet('pin', ''); startBackground(); } else note('Comms: ' + msg, function () { note(''); startBackground(); }); } });
    // Browsers only play sound after someone clicks or taps the page once. Safari counts click, touchend and
    // key presses (not pointerdown), so listen for all of them; the engine is made inside that event.
    var EVENTS = ['pointerdown', 'mousedown', 'click', 'touchend', 'keydown'];
    var unlock = function () {
      if (!bg) return;
      var r = bg.startAudio();
      if (r && r.then) r.then(check, check);
      setTimeout(check, 300); setTimeout(check, 1200);
    };
    var check = function () {
      if (!bg) return;
      if (bg.audioRunning()) { note(''); EVENTS.forEach(function (ev) { document.removeEventListener(ev, unlock, true); }); }
      else note('Click anywhere to turn on comms audio', unlock);
    };
    // A TV whose browser allows sound by itself (see the README) starts straight away; otherwise wait for a click
    var firstCheck = function () { if (bg && !bg.audioRunning() && bg.resetAudio) bg.resetAudio(); check(); };
    EVENTS.forEach(function (ev) { document.addEventListener(ev, unlock, true); });
    setTimeout(firstCheck, 1500);
  }
  // Docked: the page's layout has a Comms column, so the intercom lives there (no button, always open)
  var dockIc = null;
  function docked() { return enabled() && !background() && typeof window.__dashInLayout === 'function' && window.__dashInLayout('comms'); }
  function startDocked() {
    if (dockIc) return;
    var body = $('commsPanelBody');
    if (cfg.intercomNeedPin && !lsGet('pin')) {
      body.innerHTML = '<form class="ctl-pin" id="icDockPin"><p>Enter the intercom PIN to use Comms on this screen.</p><input id="icDockPinIn" type="password" inputmode="numeric" autocomplete="off" placeholder="Intercom PIN"><button type="submit">Join</button></form>';
      $('icDockPin').onsubmit = function (e) { e.preventDefault(); lsSet('pin', $('icDockPinIn').value); startDocked(); };
      return;
    }
    var box = document.createElement('div'); body.innerHTML = ''; body.appendChild(box);
    dockIc = window.Intercom.mount(box, { station: view.commsStation, name: view.title || view.commsStation, pin: lsGet('pin'),
      secureUrl: cfg.secureUrl ? cfg.secureUrl + location.pathname : null,
      onError: function (msg) { dockIc = null; if (/PIN/.test(msg)) { lsSet('pin', ''); startDocked(); } } });
    // Browsers only play sound after a click or tap on the page
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ic-bg-note ic-dock-note hidden'; btn.textContent = 'Click to turn on comms audio';
    body.insertBefore(btn, body.firstChild);
    var check = function () { if (dockIc) btn.classList.toggle('hidden', dockIc.audioRunning()); };
    btn.onclick = function () { if (dockIc) dockIc.startAudio(); setTimeout(check, 300); };
    document.addEventListener('pointerdown', function () { if (dockIc) { dockIc.startAudio(); setTimeout(check, 300); } }, true);
    setTimeout(check, 1500);
  }
  function render() {
    $('icOpen').classList.toggle('hidden', !enabled() || background() || docked());
    if ((!enabled() || background() || docked()) && open) setOpen(false);
    if (background()) startBackground();
    if (docked()) startDocked();
  }
  document.addEventListener('dash:layout', function () { if (cfg) render(); });
  $('icOpen').onclick = function () { setOpen(true); if (ic) ic.startAudio(); };
  $('icClose').onclick = function () { setOpen(false); };   // closing the drawer keeps comms connected; the page keeps listening
  document.addEventListener('dash:config', function (e) { cfg = e.detail.cfg; view = e.detail.view; render(); });
  var last = window.__dashLast || {};
  if (last['dash:config']) { cfg = last['dash:config'].cfg; view = last['dash:config'].view; render(); }
})();

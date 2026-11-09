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
  function render() { $('icOpen').classList.toggle('hidden', !enabled()); if (!enabled() && open) setOpen(false); }
  $('icOpen').onclick = function () { setOpen(true); if (ic) ic.startAudio(); };
  $('icClose').onclick = function () { setOpen(false); };   // closing the drawer keeps comms connected; the page keeps listening
  document.addEventListener('dash:config', function (e) { cfg = e.detail.cfg; view = e.detail.view; render(); });
  var last = window.__dashLast || {};
  if (last['dash:config']) { cfg = last['dash:config'].cfg; view = last['dash:config'].view; render(); }
})();

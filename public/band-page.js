/* Band director page (/band): Yamaha TF input faders for the band director mics and the RESI feed.
   State comes from the server's event stream ("band", and "bandMeter" for the meters); every change is a POST to
   /api/band with the Controls PIN, which this device remembers once it's right. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'dash.band.pin';
  var lsGet = function () { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } };
  var lsSet = function (v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* private mode */ } };
  var st = null, built = '', dragging = {}, pending = {}, lastSent = {}, sendT = {};

  var fmt = function (v) { return v == null ? '−∞' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + ' dB'; };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function post(body, cb) {
    body.pin = lsGet();
    var x = new XMLHttpRequest();
    x.open('POST', '/api/band');
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Dashboard-Control', '1');
    x.onload = function () {
      var j = {}; try { j = JSON.parse(x.responseText); } catch (e) { /* ignore */ }
      if (x.status === 401 && j.needPin) { lsSet(''); render(); $('pinErr').textContent = j.error || ''; }
      $('err').textContent = x.status >= 400 && !(x.status === 401 && j.needPin) ? (j.error || 'Something went wrong') : '';
      if (cb) cb(x.status < 400, j);
    };
    x.onerror = function () { $('err').textContent = 'Can’t reach the dashboard'; if (cb) cb(false, {}); };
    x.send(JSON.stringify(body));
  }

  // Faders send at most every 120 ms while dragging, and always the last value
  function sendLevel(id, v) {
    pending[id] = v;
    if (sendT[id]) return;
    var go = function () {
      sendT[id] = null;
      if (pending[id] === undefined) return;
      var val = pending[id]; pending[id] = undefined; lastSent[id] = Date.now();
      post({ action: 'level', source: id, value: val });
      sendT[id] = setTimeout(go, 120);
    };
    go();
  }

  function render() {
    if (!st) return;
    var unlocked = !!lsGet();
    var off = !st.enabled ? 'The band director page is turned off. It’s set up under Settings → Band director.'
      : !st.controls ? 'Controls are off: set a Controls PIN under Settings → ProPresenter → Controls.'
      : !st.configured ? 'Add the TF’s address and at least one source with a TF input under Settings → Band director.' : '';
    $('off').textContent = off; $('off').classList.toggle('hidden', !off);
    $('conn').textContent = !st.enabled ? 'Off' : st.connected ? 'TF connected' + (st.model ? ' · ' + st.model : '') : 'TF not connected';
    $('conn').className = 'pill ' + (st.connected ? 'ok' : st.enabled ? 'bad' : '');
    $('conn').title = st.error || '';
    $('pinForm').classList.toggle('hidden', !!off || unlocked);
    $('lock').classList.toggle('hidden', !unlocked);
    var show = !off;
    $('presetCard').classList.toggle('hidden', !show || !st.presets.length);
    $('stripCard').classList.toggle('hidden', !show);
    var resi = st.sources.some(function (s) { return s.role === 'resi' && s.channel; }), local = st.sources.some(function (s) { return s.role === 'local' && s.channel; });
    $('matchCard').classList.toggle('hidden', !show || !resi || !local);
    $('where').textContent = st.connected ? 'TF ' + st.host : st.error ? st.error : '';
    if (!show) return;
    var can = unlocked && st.connected;

    $('presets').innerHTML = st.presets.map(function (p) {
      return '<button type="button" data-preset="' + esc(p.id) + '" class="' + (p.id === st.active ? 'on' : '') + '"' + (can ? '' : ' disabled') + '>' + esc(p.name) + '</button>';
    }).join('');

    // Build the strips once per layout, then only update their values (so a finger on a fader isn't interrupted)
    var sig = JSON.stringify(st.sources.map(function (s) { return [s.id, s.name, s.channel, s.role, s.min, s.max]; })) + can;
    if (sig !== built) {
      built = sig;
      $('strips').innerHTML = st.sources.map(function (s) {
        var dis = can && s.channel ? '' : ' disabled';
        return '<div class="strip" data-id="' + esc(s.id) + '">' +
          '<div class="nm">' + esc(s.name) + (s.role === 'resi' ? '<span class="tag">RESI</span>' : '') + '<small>' + (s.channel ? 'TF input ' + s.channel : 'no TF input yet') + '</small></div>' +
          '<div class="val" data-val></div>' +
          '<div class="mrow"><div class="meter"><i data-meter></i></div><span class="mdb" data-mdb></span></div>' +
          '<div class="fader"><button type="button" data-step="-0.5"' + dis + ' aria-label="Down half a dB">−</button>' +
          '<input type="range" data-fader min="' + s.min + '" max="' + s.max + '" step="0.5"' + dis + ' aria-label="' + esc(s.name) + ' level">' +
          '<button type="button" data-step="0.5"' + dis + ' aria-label="Up half a dB">+</button>' +
          '<button type="button" class="mute" data-mute' + dis + '>Mute</button></div>' +
          '<div class="rng"><span>' + fmt(s.min) + '</span><span>home ' + fmt(s.home) + '</span><span>' + fmt(s.max) + '</span></div>' +
          '<div class="warn" data-warn></div></div>';
      }).join('') || '<div class="muted">No sources yet. Add them under Settings → Band director.</div>';
    }
    st.sources.forEach(function (s) {
      var el = document.querySelector('.strip[data-id="' + cssEsc(s.id) + '"]'); if (!el) return;
      var known = s.level !== undefined;
      el.querySelector('[data-val]').textContent = !s.channel ? '' : !known ? '…' : fmt(s.level);
      var f = el.querySelector('[data-fader]');
      if (!dragging[s.id] && known && Date.now() - (lastSent[s.id] || 0) > 600) f.value = s.level == null ? s.min : Math.max(s.min, Math.min(s.max, s.level));
      var m = el.querySelector('[data-mute]');
      m.classList.toggle('muted', s.on === false); m.textContent = s.on === false ? 'Muted' : 'Mute';
      m.setAttribute('aria-pressed', s.on === false ? 'true' : 'false');
      var w = known && s.channel && (s.level == null || s.level < s.min - 0.05 || s.level > s.max + 0.05)
        ? 'The TF is at ' + fmt(s.level) + ', outside this page’s range. Moving the fader here brings it back in range.' : '';
      el.querySelector('[data-warn]').textContent = w;
    });

    var m = st.match;
    $('matchBtn').disabled = !can || (m && m.state === 'measuring');
    $('matchBtn').textContent = m && m.state === 'measuring' ? 'Listening…' : 'Match now';
    if (m) $('matchMsg').textContent = m.message || '';
    var sg = m && m.state === 'done' && m.suggest;
    $('applyBtn').classList.toggle('hidden', !sg);
    if (sg) { $('applyBtn').textContent = 'Apply: ' + sg.name + ' ' + fmt(sg.from) + ' → ' + fmt(sg.to); $('applyBtn').disabled = !can; }
  }
  function cssEsc(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  // ---- input
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('button') : null; if (!t || t.disabled) return;
    var strip = t.closest('.strip'), id = strip && strip.getAttribute('data-id');
    if (t.hasAttribute('data-preset')) post({ action: 'preset', preset: t.getAttribute('data-preset') });
    else if (t.hasAttribute('data-mute')) { var s = find(id); post({ action: 'on', source: id, value: s && s.on === false }); }
    else if (t.hasAttribute('data-step')) {
      var f = strip.querySelector('[data-fader]'), v = Math.max(Number(f.min), Math.min(Number(f.max), Number(f.value) + Number(t.getAttribute('data-step'))));
      f.value = v; lastSent[id] = Date.now(); strip.querySelector('[data-val]').textContent = fmt(v); post({ action: 'level', source: id, value: v });
    }
    else if (t.id === 'matchBtn') post({ action: 'match' });
    else if (t.id === 'applyBtn') post({ action: 'apply' });
    else if (t.id === 'lock') { lsSet(''); built = ''; render(); }
  });
  document.addEventListener('input', function (e) {
    if (!e.target.hasAttribute || !e.target.hasAttribute('data-fader')) return;
    var strip = e.target.closest('.strip'), id = strip.getAttribute('data-id'), v = Number(e.target.value);
    dragging[id] = true; strip.querySelector('[data-val]').textContent = fmt(v);
    sendLevel(id, v);
  });
  ['change', 'pointerup', 'touchend'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      if (!e.target.hasAttribute || !e.target.hasAttribute('data-fader')) return;
      var id = e.target.closest('.strip').getAttribute('data-id');
      setTimeout(function () { dragging[id] = false; }, 300);
    }, true);
  });
  function find(id) { for (var i = 0; st && i < st.sources.length; i++) if (st.sources[i].id === id) return st.sources[i]; return null; }
  $('pinForm').onsubmit = function (e) {
    e.preventDefault();
    var v = $('pin').value; if (!v) return;
    lsSet(v); $('pinErr').textContent = '';
    post({ action: 'unlock' }, function (ok) { if (ok) { $('pin').value = ''; built = ''; render(); } });
  };

  // ---- data
  function onState(s) { st = s; render(); }
  function onMeter(m) {
    for (var id in m) {
      var strip = document.querySelector('.strip[data-id="' + cssEsc(id) + '"]'); if (!strip) continue;
      var el = strip.querySelector('[data-meter]'), num = strip.querySelector('[data-mdb]');
      // dB from the TF (0 = full scale). The bar shows -60 to 0 dB, like the TF's own meters; below that is dark.
      var db = m[id], v = db == null ? 0 : Math.max(0, Math.min(1, (db + 60) / 60));
      num.textContent = db == null ? '' : db <= -60 ? '< −60' : (db < 0 ? '−' + (-db) : db > 0 ? '+' + db : '0');
      el.style.width = (v * 100) + '%'; el.style.setProperty('--full', (v > 0 ? 100 / v : 100) + '%');
    }
  }
  function poll() {
    var x = new XMLHttpRequest(); x.open('GET', '/api/band');
    x.onload = function () { try { onState(JSON.parse(x.responseText)); } catch (e) { /* ignore */ } };
    x.send();
  }
  var build = null;
  if (window.EventSource) {
    var es = new EventSource('/events?only=band,bandMeter,tick');
    es.addEventListener('band', function (e) { onState(JSON.parse(e.data)); });
    es.addEventListener('bandMeter', function (e) { onMeter(JSON.parse(e.data)); });
    es.addEventListener('tick', function (e) { var b = JSON.parse(e.data).build; if (build && b && b !== build) location.reload(); build = b; });
    es.onerror = function () { $('conn').textContent = 'Reconnecting…'; $('conn').className = 'pill bad'; };
  } else setInterval(poll, 2000);
  poll();
})();

/* Intercom in the browser: used by the /comms phone page and the Comms drawer on dashboard pages.
   Intercom.mount(container, { station, name, pin, onLeave }) builds the panel and connects.
   Audio: the mic is sent as 8 kHz G.711 mu-law in 20 ms frames, only while talking; the dashboard
   sends back the mix of everyone on the channels this station listens to. */
(function () {
  'use strict';
  var RATE = 8000, FRAME = 160;

  // ---- G.711 mu-law
  var DEC = new Float32Array(256);
  for (var i = 0; i < 256; i++) {
    var u = ~i & 0xff, sign = u & 0x80, ex = (u >> 4) & 7, man = u & 0x0f, mag = ((man << 3) + 0x84) << ex;
    DEC[i] = (sign ? 0x84 - mag : mag - 0x84) / 32768;
  }
  function enc(x) {
    var s = Math.max(-1, Math.min(1, x)) * 32767 | 0, sg = 0;
    if (s < 0) { sg = 0x80; s = -s; }
    s = Math.min(s, 32635) + 0x84;
    var e = 7;
    for (var m = 0x4000; (s & m) === 0 && e > 0; m >>= 1) e--;
    return ~(sg | (e << 4) | ((s >> (e + 3)) & 0x0f)) & 0xff;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function mount(root, opts) {
    var ws = null, ctx = null, player = null, mic = null, hello = null, tally = {}, closed = false, retry = 1000;
    var latched = {}, held = {}, listen = {}, vol = {}, talkSent = '', inLevel = 0, micLevel = 0;
    var secure = window.isSecureContext;
    root.innerHTML = '<div class="ic"><div class="ic-status" data-ic-status>Connecting…</div><div data-ic-body></div></div>';
    var statusEl = root.querySelector('[data-ic-status]'), body = root.querySelector('[data-ic-body]');
    function status(t, bad) { statusEl.textContent = t; statusEl.className = 'ic-status' + (bad ? ' bad' : ''); }

    // ---------------------------------------------------------------- audio
    var audioReady = null;
    function audio() {
      if (audioReady) { if (ctx && ctx.state === 'suspended') ctx.resume(); return audioReady; }
      audioReady = new Promise(function (resolve, reject) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return reject(new Error('this browser can’t play audio'));
        try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
        if (ctx.audioWorklet && window.AudioWorkletNode) {
          ctx.audioWorklet.addModule('/intercom-worklet.js').then(function () {
            var node = new AudioWorkletNode(ctx, 'ic-player', { outputChannelCount: [2] });
            node.connect(ctx.destination);
            player = { play: function (f) { node.port.postMessage(f); } };
            resolve();
          }, function () { player = scheduledPlayer(); resolve(); });
        } else {
          // On a normal (http) address browsers don't offer the audio engine above: queue short sounds instead
          player = scheduledPlayer();
          resolve();
        }
        if (ctx.state === 'suspended') ctx.resume();
      });
      return audioReady;
    }
    // Plays each piece right after the previous one, with a small buffer (and skips ahead if it falls behind)
    function scheduledPlayer() {
      var next = 0;
      return { play: function (f) {
        var now = ctx.currentTime;
        if (next < now + 0.02 || next > now + 0.35) next = now + 0.08;
        var b = ctx.createBuffer(1, f.length, ctx.sampleRate);
        b.getChannelData(0).set(f);
        var src = ctx.createBufferSource();
        src.buffer = b; src.connect(ctx.destination); src.start(next);
        next += f.length / ctx.sampleRate;
      } };
    }
    // 8 kHz -> the device's rate (straight-line between samples)
    var upLast = 0, upPhase = 0;
    function play(bytes) {
      if (!player) return;
      var step = RATE / ctx.sampleRate, out = [], sum = 0;
      for (var i = 0; i < bytes.length; i++) {
        var x = DEC[bytes[i]];
        sum += x * x;
        while (upPhase < 1) { out.push(upLast + (x - upLast) * upPhase); upPhase += step; }
        upPhase -= 1; upLast = x;
      }
      inLevel = Math.max(inLevel * 0.8, Math.sqrt(sum / bytes.length));
      player.play(new Float32Array(out));
    }
    // the device's rate -> 8 kHz (average each window), mu-law, 20 ms frames
    var acc = 0, accN = 0, t = 0, frame = new Uint8Array(FRAME), fi = 0;
    function startMic() {
      if (mic) return Promise.resolve();
      if (!secure) return Promise.reject(new Error('insecure'));
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (stream) {
        var src = ctx.createMediaStreamSource(stream), cap = new AudioWorkletNode(ctx, 'ic-capture'), mute = ctx.createGain();
        mute.gain.value = 0;
        src.connect(cap); cap.connect(mute); mute.connect(ctx.destination);
        var ratio = ctx.sampleRate / RATE;
        cap.port.onmessage = function (e) {
          if (!talking() || !ws || ws.readyState !== 1) { fi = 0; return; }
          var d = e.data, sq = 0;
          for (var k = 0; k < d.length; k++) {
            acc += d[k]; accN++; t += 1; sq += d[k] * d[k];
            if (t >= ratio) {
              frame[fi++] = enc(acc / accN); acc = 0; accN = 0; t -= ratio;
              if (fi === FRAME) { ws.send(frame); frame = new Uint8Array(FRAME); fi = 0; }
            }
          }
          micLevel = Math.max(micLevel * 0.85, Math.sqrt(sq / d.length));
        };
        mic = { stream: stream };
      });
    }

    // ---------------------------------------------------------------- connection
    function connect() {
      var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/intercom/ws?station=' + encodeURIComponent(opts.station) + (opts.listenOnly ? '&listen=1' : '') +
        '&name=' + encodeURIComponent(opts.name || '') + '&pin=' + encodeURIComponent(opts.pin || '');
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      ws.onopen = function () { retry = 1000; };
      ws.onmessage = function (e) {
        if (typeof e.data !== 'string') return play(new Uint8Array(e.data));
        var m; try { m = JSON.parse(e.data); } catch (er) { return; }
        if (m.t === 'error') { closed = true; status(m.msg, true); if (opts.onError) opts.onError(m.msg); return; }
        if (m.t === 'hello') {
          var first = !hello;
          hello = m;
          if (first) hello.channels.forEach(function (c) { listen[c.name] = true; if (vol[c.name] == null) vol[c.name] = opts.volume == null ? 1 : opts.volume; });
          draw(); sendState(true);
          status('Connected as ' + (opts.name && opts.name !== m.station ? opts.name + ' · ' : '') + m.station + (m.campus ? ' · ' + m.campus : ''));
        }
        if (m.t === 'tally') { tally = m.tally || {}; drawTally(); }
      };
      ws.onclose = function () {
        if (closed) return;
        status('Reconnecting…', true);
        setTimeout(connect, retry); retry = Math.min(retry * 2, 10000);
      };
    }
    function talkSet() {
      var s = {};
      Object.keys(latched).forEach(function (k) { if (latched[k]) expand(k).forEach(function (c) { s[c] = true; }); });
      Object.keys(held).forEach(function (k) { if (held[k]) expand(k).forEach(function (c) { s[c] = true; }); });
      return Object.keys(s);
    }
    function expand(k) {   // "ch:Audio" or "grp:All"
      if (k.indexOf('ch:') === 0) return [k.slice(3)];
      var g = hello && hello.groups.filter(function (x) { return 'grp:' + x.name === k; })[0];
      return g ? g.channels : [];
    }
    function talking() { return talkSet().length > 0; }
    function sendState(all) {
      if (!ws || ws.readyState !== 1) return;
      var t = JSON.stringify(talkSet());
      if (all || t !== talkSent) { talkSent = t; ws.send(JSON.stringify({ t: 'talk', channels: JSON.parse(t) })); }
      if (all) {
        ws.send(JSON.stringify({ t: 'listen', channels: Object.keys(listen).filter(function (k) { return listen[k]; }) }));
        Object.keys(vol).forEach(function (k) { ws.send(JSON.stringify({ t: 'vol', channel: k, v: vol[k] })); });
      }
      drawTalk();
    }

    // ---------------------------------------------------------------- the panel
    function draw() {
      var html = '';
      if (!secure) html += '<div class="ic-note">You can listen here. To talk, open the secure address' + (opts.secureUrl ? ': <a href="' + esc(opts.secureUrl) + '">' + esc(opts.secureUrl) + '</a>' : ' (https)') + '.</div>';
      if (hello.groups.length) {
        html += '<div class="ic-groups">' + hello.groups.map(function (g) {
          return '<button type="button" class="ic-talk ic-group" data-k="grp:' + esc(g.name) + '"' + (secure ? '' : ' disabled') + '>Talk: ' + esc(g.name) + '</button>';
        }).join('') + '</div>';
      }
      html += '<div class="ic-chans">' + hello.channels.map(function (c) {
        return '<div class="ic-ch" data-ch="' + esc(c.name) + '" style="--ic:' + esc(c.color || '#4EA1FF') + '">' +
          '<div class="ic-ch-top"><span class="ic-name">' + esc(c.name) + (c.shared ? ' <i>all campuses</i>' : '') + '</span><span class="ic-tally" data-tally></span></div>' +
          '<div class="ic-ch-row">' +
          (c.mode === 'talk' ? '<button type="button" class="ic-talk" data-k="ch:' + esc(c.name) + '"' + (secure ? '' : ' disabled') + '>TALK</button>' : '<span class="ic-lo">Listen only</span>') +
          '<button type="button" class="ic-listen' + (listen[c.name] ? ' on' : '') + '" data-listen="' + esc(c.name) + '">' + (listen[c.name] ? 'Listening' : 'Muted') + '</button>' +
          '<input type="range" min="0" max="2" step="0.05" value="' + (vol[c.name] == null ? 1 : vol[c.name]) + '" data-vol="' + esc(c.name) + '" aria-label="' + esc(c.name) + ' volume">' +
          '</div></div>';
      }).join('') + '</div>' +
        '<div class="ic-foot"><button type="button" class="ic-off" data-off>All talk off</button>' +
        '<span class="ic-meter" title="What you hear"><span data-in></span></span>' +
        (opts.onLeave ? '<button type="button" class="ic-leave" data-leave>Leave</button>' : '') + '</div>';
      body.innerHTML = html;
      drawTally(); drawTalk();
    }
    function drawTalk() {
      var btns = body.querySelectorAll('.ic-talk');
      for (var i = 0; i < btns.length; i++) {
        var k = btns[i].getAttribute('data-k'), on = latched[k] || held[k];
        btns[i].className = 'ic-talk' + (k.indexOf('grp:') === 0 ? ' ic-group' : '') + (on ? ' on' : '') + (latched[k] ? ' latched' : '');
      }
      var set = talkSet(), chs = body.querySelectorAll('.ic-ch');
      for (var j = 0; j < chs.length; j++) chs[j].classList.toggle('talking', set.indexOf(chs[j].getAttribute('data-ch')) >= 0);
    }
    function drawTally() {
      var chs = body.querySelectorAll('.ic-ch');
      for (var i = 0; i < chs.length; i++) {
        var who = (tally[chs[i].getAttribute('data-ch')] || []).filter(function (x) { return x.indexOf(opts.name ? opts.name + ' (' : '\u0000') !== 0; });
        chs[i].querySelector('[data-tally]').textContent = who.length ? who.join(', ') : '';
        chs[i].classList.toggle('busy', who.length > 0);
      }
    }
    // Talk buttons: tap to latch on (tap again for off); hold to talk only while pressed
    var downAt = {}, wasOn = {};
    body.addEventListener('pointerdown', function (e) {
      var b = e.target.closest('.ic-talk'); if (!b || b.disabled) return;
      e.preventDefault();
      var k = b.getAttribute('data-k');
      wasOn[k] = !!latched[k]; downAt[k] = Date.now();
      audio().then(startMic).then(function () {
        // still pressed (the first time, the microphone question may take a moment): talk while held
        if (!wasOn[k] && downAt[k] != null) { held[k] = true; sendState(); }
      }).catch(function (er) { status(er && er.message === 'insecure' ? 'Talking needs the secure (https) address' : 'Microphone not allowed: ' + (er && er.message || er), true); });
      try { b.setPointerCapture(e.pointerId); } catch (er) { /* fine */ }
    });
    function release(e) {
      var b = e.target.closest && e.target.closest('.ic-talk'); if (!b) return;
      var k = b.getAttribute('data-k'); if (downAt[k] == null) return;
      var quick = Date.now() - downAt[k] < 350;
      delete downAt[k];
      if (wasOn[k]) latched[k] = false;            // it was latched: this tap turns it off
      else if (quick) latched[k] = true;           // a tap: stay on
      held[k] = false;
      sendState();
    }
    body.addEventListener('pointerup', release);
    body.addEventListener('pointercancel', release);
    body.addEventListener('click', function (e) {
      var l = e.target.closest('[data-listen]');
      if (l) { var ch = l.getAttribute('data-listen'); listen[ch] = !listen[ch]; audio(); sendState(true); draw(); return; }
      if (e.target.closest('[data-off]')) { latched = {}; held = {}; sendState(); return; }
      if (e.target.closest('[data-leave]')) { leave(); if (opts.onLeave) opts.onLeave(); }
    });
    body.addEventListener('input', function (e) {
      var v = e.target.getAttribute && e.target.getAttribute('data-vol');
      if (!v) return;
      vol[v] = Number(e.target.value);
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'vol', channel: v, v: vol[v] }));
    });
    var meterT = setInterval(function () {
      var m = body.querySelector('[data-in]');
      if (m) { m.style.width = Math.min(100, Math.round(inLevel * 300)) + '%'; root.setAttribute('data-in-level', inLevel.toFixed(3)); }
      inLevel *= 0.9;
      root.setAttribute('data-mic-level', micLevel.toFixed(3)); micLevel *= 0.9;
    }, 100);

    function leave() {
      closed = true; clearInterval(meterT);
      latched = {}; held = {};
      try { ws && ws.close(); } catch (e) { /* closed */ }
      if (mic) mic.stream.getTracks().forEach(function (tr) { tr.stop(); });
      if (ctx) ctx.close();
    }
    // Called from a click / tap / key press: make (or wake) the audio engine inside that gesture, and play a
    // moment of silence, which is what Safari needs before it lets a page make sound
    function unlockAudio() {
      var p = audio();
      try {
        if (ctx) {
          var buf = ctx.createBuffer(1, 1, ctx.sampleRate), src = ctx.createBufferSource();
          src.buffer = buf; src.connect(ctx.destination); src.start(0);
          if (ctx.state !== 'running') { var r = ctx.resume(); if (r && r.then) return r.then(function () { return p; }); }
        }
      } catch (e) { /* try again on the next tap */ }
      return p;
    }
    connect();
    // Start audio now (a tap opened it, or the browser allows sound without one). If sound is blocked, a page
    // listening in the background drops that engine (resetAudio) so its first click makes a fresh one: Safari
    // keeps an engine made before any click silent
    audio().catch(function (e) { status('Can’t play audio here: ' + (e && e.message || e), true); });
    // If the browser wouldn't start sound without a click, drop that engine so the click makes a fresh one (Safari)
    function resetAudio() {
      if (!ctx || ctx.state === 'running') return;
      try { ctx.close(); } catch (e) { /* fine */ }
      ctx = null; audioReady = null; player = null;
    }
    return { leave: leave, startAudio: unlockAudio, resetAudio: resetAudio, audioRunning: function () { return !!(ctx && ctx.state === 'running'); } };
  }
  window.Intercom = { mount: mount };
})();

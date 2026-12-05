/*
 * Designed slides: a 1920x1080 canvas with a background and layers (text, countdown, clock, picture, video, live
 * video, events, service times, shapes), drawn the same way by the player (signage.html) and the editor
 * (signage-admin.html), so what is designed is what the screens show. Plain older JavaScript, for TV browsers.
 *
 * SignageDesign.render(slide, opts) -> { el, tick(), mute(on), destroy() }
 *   opts: { editor, still (thumbnails: videos don't play), live(box, sound) -> { mute, destroy } (player only), remaining(src) -> { secs, running } | null,
 *           data: { planTimes, events } }
 * SignageDesign.templates: starting points for new designed slides.
 */
(function () {
  'use strict';
  var W = 1920, H = 1080;
  var FONTS = { Inter: "'Inter', system-ui, sans-serif", Montserrat: "'Montserrat', system-ui, sans-serif", Oswald: "'Oswald', 'Arial Narrow', sans-serif",
    'Playfair Display': "'Playfair Display', Georgia, serif", System: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" };
  var KINDS = { text: 'Text', countdown: 'Countdown', clock: 'Clock', image: 'Picture', video: 'Video', live: 'Live video', events: 'Calendar events',
    services: 'Service times', qr: 'QR code', weather: 'Weather', web: 'Web page', ticker: 'Scrolling text', shape: 'Shape', zone: 'Playlist area' };

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function hm(t, ampm) { var d = new Date(t), h = d.getHours() % 12 || 12; return h + ':' + pad(d.getMinutes()) + (ampm ? ' ' + (d.getHours() >= 12 ? 'PM' : 'AM') : ''); }
  function dayName(t) {
    var d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
    var diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 86400e3);
    return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  }
  function fmt(secs) { secs = Math.max(0, Math.round(secs)); var h = Math.floor(secs / 3600), m = Math.floor(secs % 3600 / 60), x = secs % 60; return h ? h + ':' + pad(m) + ':' + pad(x) : m + ':' + pad(x); }
  function rgba(hex, alpha) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '')); if (!m) return 'transparent';
    var n = parseInt(m[1], 16); return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + (alpha == null ? 1 : alpha) + ')';
  }
  // A QR code as SVG (sharp at any size), with a 2-module quiet zone; text as UTF-8 (vendor/qrcode.js)
  function qrSvg(text, dark, light) {
    var Q = window.qrcode;
    if (!Q) return '<div class="dz-ph">QR</div>';
    Q.stringToBytes = function (s) { var u = unescape(encodeURIComponent(s)), b = []; for (var i = 0; i < u.length; i++) b.push(u.charCodeAt(i)); return b; };
    var q; try { q = Q(0, 'M'); q.addData(String(text || ' ')); q.make(); } catch (e) { return '<div class="dz-ph">QR<small>too much text</small></div>'; }
    var n = q.getModuleCount(), d = '', z = 2;
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + z) + ',' + (r + z) + 'h1v1h-1z';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * z) + ' ' + (n + 2 * z) + '" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" shape-rendering="crispEdges">' +
      (light ? '<rect width="100%" height="100%" fill="' + light + '"/>' : '') + '<path d="' + d + '" fill="' + (dark || '#000000') + '"/></svg>';
  }
  function media(name) { return '/signage/media/' + encodeURIComponent(name || ''); }
  function el(tag, css, cls) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (cls) e.className = cls; return e; }

  // One-time styles (animations, list rows)
  function styles() {
    if (document.getElementById('dzStyles')) return;
    var s = document.createElement('style'); s.id = 'dzStyles';
    s.textContent = '.dz{position:relative;width:1920px;height:1080px;overflow:hidden;transform-origin:0 0;background:#000}' +
      '.dz *{box-sizing:border-box}.dz-bg,.dz-dim{position:absolute;inset:0}.dz-bg img,.dz-bg video,.dz-l img,.dz-l video{width:100%;height:100%;display:block}' +
      '.dz-l{position:absolute;display:flex;overflow:hidden;white-space:pre-line;overflow-wrap:anywhere}' +
      '.dz-l .dz-in{width:100%}.dz-rows{display:flex;flex-direction:column;gap:.45em;width:100%}' +
      '.dz-row{display:grid;grid-template-columns:auto 1fr;gap:.8em;align-items:baseline}.dz-row .t{opacity:.72;font-variant-numeric:tabular-nums;white-space:nowrap}' +
      '.dz-row small{display:block;font-size:.62em;opacity:.7;font-weight:500}.dz-day{font-size:.62em;letter-spacing:.12em;text-transform:uppercase;opacity:.65;font-weight:800;margin-top:.5em}' +
      '.dz-num{font-variant-numeric:tabular-nums}' +
      '@keyframes dzFade{from{opacity:0}}@keyframes dzRise{from{opacity:0;transform:translateY(60px)}}@keyframes dzZoom{from{opacity:0;transform:scale(.85)}}' +
      '@keyframes dzTick{to{transform:translateX(-50%)}}@keyframes dzLeft{from{opacity:0;transform:translateX(-120px)}}@keyframes dzKen{from{transform:scale(1)}to{transform:scale(1.12)}}' +
      '.dz-live{position:relative;width:100%;height:100%;background:#000}.dz-live .lmsg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#9aa4b2;font-size:28px}' +
      '.dz-ph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;font:700 34px Inter,system-ui,sans-serif;' +
      'color:rgba(255,255,255,.85);background:repeating-linear-gradient(45deg,#1c2430,#1c2430 24px,#222c3a 24px,#222c3a 48px);border:3px dashed rgba(255,255,255,.35)}' +
      '.dz-ph small{font-size:22px;font-weight:600;opacity:.7}';
    document.head.appendChild(s);
  }

  // ---- weather icons (simple line drawings, in the layer's color; the accent for the sun)
  var WX = {
    sun: '<circle cx="32" cy="32" r="11" fill="none" stroke="A" stroke-width="4"/><g stroke="A" stroke-width="4" stroke-linecap="round"><path d="M32 6v7M32 51v7M6 32h7M51 32h7M13.6 13.6l5 5M45.4 45.4l5 5M13.6 50.4l5-5M45.4 18.6l5-5"/></g>',
    moon: '<path d="M40 10a22 22 0 1 0 14 34 18 18 0 0 1-14-34z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/>',
    cloud: '<path d="M18 48h28a11 11 0 0 0 0-22 15 15 0 0 0-29 3 9.5 9.5 0 0 0 1 19z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/>',
    partly: '<g stroke="A" stroke-width="3.5" stroke-linecap="round"><circle cx="22" cy="22" r="8" fill="none"/><path d="M22 5v5M5 22h5M10 10l3.5 3.5M34 10l-3.5 3.5"/></g><path d="M22 52h25a10 10 0 0 0 0-20 13.5 13.5 0 0 0-26 3 8.5 8.5 0 0 0 1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/>',
    'partly-night': '<path d="M27 8a13 13 0 1 0 9 22 11 11 0 0 1-9-22z" fill="none" stroke="C" stroke-width="3.5" stroke-linejoin="round"/><path d="M22 54h25a10 10 0 0 0 0-20 13.5 13.5 0 0 0-26 3 8.5 8.5 0 0 0 1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/>',
    rain: '<path d="M18 38h28a10 10 0 0 0 0-20 14 14 0 0 0-27 3 8.5 8.5 0 0 0-1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/><g stroke="C" stroke-width="4" stroke-linecap="round"><path d="M22 46l-4 9M33 46l-4 9M44 46l-4 9"/></g>',
    storm: '<path d="M18 36h28a10 10 0 0 0 0-20 14 14 0 0 0-27 3 8.5 8.5 0 0 0-1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/><path d="M33 40l-7 11h8l-5 10" fill="none" stroke="A" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
    snow: '<path d="M18 36h28a10 10 0 0 0 0-20 14 14 0 0 0-27 3 8.5 8.5 0 0 0-1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/><g fill="C"><circle cx="22" cy="47" r="3"/><circle cx="34" cy="51" r="3"/><circle cx="46" cy="47" r="3"/><circle cx="28" cy="58" r="3"/><circle cx="40" cy="58" r="3"/></g>',
    fog: '<path d="M18 30h28a10 10 0 0 0 0-20 14 14 0 0 0-27 3 8.5 8.5 0 0 0-1 17z" fill="none" stroke="C" stroke-width="4" stroke-linejoin="round"/><g stroke="C" stroke-width="4" stroke-linecap="round"><path d="M12 40h40M16 48h36M12 56h32"/></g>',
    wind: '<g fill="none" stroke="C" stroke-width="4" stroke-linecap="round"><path d="M6 24h34a7 7 0 1 0-7-7M6 34h46a7 7 0 1 1-7 7M6 44h24"/></g>'
  };
  function wxIcon(kind, color, accent) { return '<svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true">' + (WX[kind] || WX.cloud).replace(/"C"/g, '"' + color + '"').replace(/"A"/g, '"' + (accent || color) + '"') + '</svg>'; }
  var SAMPLE_WX = { ok: true, unit: 'F', now: { temp: 58, text: 'Partly Sunny', kind: 'partly' }, days: [['rain', 70, 56], ['rain', 67, 52], ['partly', 67, 43], ['fog', 56, 38], ['fog', 51, 35], ['sun', 60, 39], ['cloud', 58, 41]]
    .map(function (x, i) { return { date: new Date(Date.now() + i * 86400e3).toISOString(), kind: x[0], hi: x[1], lo: x[2], text: '' }; }) };
  function weatherHtml(l, w, color) {
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    if (!w || !w.ok) return '<div style="opacity:.6;font-size:.5em">' + (w && w.error === 'no location set' ? 'Weather: set the location (Display)' : '') + '</div>';
    var acc = l.accent || '#ff7a1a';
    if (l.mode === 'now') {
      var n = w.now || {};
      return '<div style="display:flex;align-items:center;gap:.3em;justify-content:inherit;width:100%;white-space:nowrap"><span style="width:1.3em;height:1.3em;flex:none">' + wxIcon(n.kind, color, acc) + '</span>' +
        '<span style="display:flex;flex-direction:column;line-height:1"><span style="font-variant-numeric:tabular-nums">' + esc(n.temp) + '°</span>' +
        (l.withText ? '<span style="font-size:.3em;opacity:.85;margin-top:.25em;font-weight:600">' + esc(n.text) + '</span>' : '') + '</span></div>';
    }
    var days = (w.days || []).slice(0, Math.max(1, Math.min(7, l.count || 5)));
    return '<div style="display:flex;width:100%;justify-content:space-around;align-items:center;gap:.3em">' + days.map(function (d) {
      var nm = new Date(d.date).toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase();
      return '<div style="display:flex;align-items:center;gap:.3em"><span style="width:1.7em;height:1.7em;flex:none">' + wxIcon(d.kind, color, acc) + '</span><span style="display:flex;flex-direction:column;line-height:1.1;text-align:center">' +
        '<b style="color:' + acc + '">' + esc(nm) + '</b><span style="font-size:.78em;font-variant-numeric:tabular-nums">' + (d.hi == null ? '' : esc(d.hi) + '°') + (d.hi != null && d.lo != null ? ' / ' : '') + (d.lo == null ? '' : esc(d.lo) + '°') + '</span>' +
        (l.withText ? '<span style="font-size:.5em;opacity:.8;max-width:6em">' + esc(d.text) + '</span>' : '') + '</span></div>';
    }).join('') + '</div>';
  }

  // ---- an analog clock face (hands set by tick)
  function analogSvg(color, accent) {
    var t = '', i;
    for (i = 0; i < 12; i++) { var a = i * 30 * Math.PI / 180, r1 = i % 3 ? 40 : 38, r2 = 44; if (i % 3) t += '<line x1="' + (50 + r1 * Math.sin(a)) + '" y1="' + (50 - r1 * Math.cos(a)) + '" x2="' + (50 + r2 * Math.sin(a)) + '" y2="' + (50 - r2 * Math.cos(a)) + '" stroke="' + color + '" stroke-width="1.4" stroke-linecap="round" opacity=".7"/>'; }
    var num = function (n, x, y) { return '<text x="' + x + '" y="' + y + '" fill="' + color + '" font-size="9" font-weight="700" text-anchor="middle" dominant-baseline="central" font-family="Inter,system-ui,sans-serif">' + n + '</text>'; };
    return '<svg viewBox="0 0 100 100" width="100%" height="100%"><circle cx="50" cy="50" r="48" fill="none" stroke="' + color + '" stroke-width="2.2"/>' + t +
      num(12, 50, 12) + num(3, 88, 50) + num(6, 50, 88) + num(9, 12, 50) +
      '<line class="h" x1="50" y1="50" x2="50" y2="27" stroke="' + accent + '" stroke-width="4" stroke-linecap="round"/><line class="m" x1="50" y1="50" x2="50" y2="15" stroke="' + color + '" stroke-width="2.6" stroke-linecap="round"/>' +
      '<line class="s" x1="50" y1="58" x2="50" y2="12" stroke="' + color + '" stroke-width="1" stroke-linecap="round" opacity=".8"/><circle cx="50" cy="50" r="2.6" fill="' + color + '"/></svg>';
  }
  function setHands(svg, now) {
    var d = new Date(now), s = d.getSeconds(), m = d.getMinutes() + s / 60, h = d.getHours() % 12 + m / 60;
    var set = function (c, deg) { var x = svg.querySelector('.' + c); if (x) x.setAttribute('transform', 'rotate(' + deg + ' 50 50)'); };
    set('h', h * 30); set('m', m * 6); set('s', s * 6);
  }

  // ---- what a layer shows
  function clockText(f, now) {
    var d = new Date(now);
    if (f === 'longdate') return d.toLocaleDateString(undefined, { month: 'long', day: '2-digit', year: 'numeric' });
    if (f === 'weekday') return d.toLocaleDateString(undefined, { weekday: 'long' });
    if (f === 'date') return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    if (f === 'time') return hm(now, false);
    if (f === 'datetime') return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '\n' + hm(now, true);
    return hm(now, true);
  }
  // Seconds to go (or null): the next service, a ProPresenter timer, a date and time, or a time each (chosen) day
  function countdownLeft(l, opts, now) {
    var tg = l.target || (l.source ? 'timer' : 'service'), r;
    if (tg === 'date') { if (!l.date) return null; var p = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(l.date); return p ? (new Date(+p[1], p[2] - 1, +p[3], +p[4], +p[5]) - now) / 1000 : null; }
    if (tg === 'daily') {
      var tm = /^(\d{2}):(\d{2})$/.exec(l.time || ''); if (!tm) return null;
      var days = l.days && l.days.length ? l.days : [0, 1, 2, 3, 4, 5, 6];
      for (var i = 0; i < 8; i++) {
        var d = new Date(now); d.setDate(d.getDate() + i); d.setHours(+tm[1], +tm[2], 0, 0);
        if (days.indexOf(d.getDay()) < 0) continue;
        if (i === 0 && d <= now) return (d - now) / 1000;   // today's has passed: the words for after, until tomorrow
        return (d - now) / 1000;
      }
      return null;
    }
    r = opts.remaining ? opts.remaining(tg === 'timer' ? l.source : 'service') : null;
    return r ? r.secs : null;
  }
  function countdownText(l, opts) {
    var left = countdownLeft(l, opts, new Date()), tg = l.target || (l.source ? 'timer' : 'service');
    if (left == null && opts.editor && (tg === 'service' || tg === 'timer')) left = tg === 'timer' ? 300 : 754;   // a sample in the editor
    if (left == null || left <= 0) return l.after || (left != null ? 'Starting now' : '');
    if (l.show === 'days') return String(Math.ceil(left / 86400));
    if (l.show !== 'hms' && left >= 86400) { var dd = Math.floor(left / 86400); return dd + 'd ' + fmt(left - dd * 86400).replace(/^(\d):/, '0$1:').replace(/^(\d\d:\d\d)$/, '00:$1'); }
    return fmt(left);
  }
  function listHtml(l, opts) {
    var d = opts.data || {}, n = Math.max(1, Math.min(12, l.count || 4)), esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var html = '<div class="dz-rows">';
    if (l.kind === 'services') {
      var pts = (d.planTimes || []).slice(0, n);
      if (!pts.length && opts.editor) pts = [{ name: 'Sunday Service', start: Date.now() + 86400e3 }, { name: 'Rehearsal', start: Date.now() + 2 * 86400e3 }].slice(0, n);
      pts.forEach(function (t) { html += '<div class="dz-row"><span class="t">' + esc(dayName(t.start)) + ' ' + hm(t.start, true) + '</span><span>' + esc(t.name || 'Service') + '</span></div>'; });
      if (!pts.length) html += '<div>No services scheduled</div>';
      return html + '</div>';
    }
    var evs = (d.events || []).filter(function (e) { return e.end >= Date.now(); }).slice(0, n), last = '';
    if (!evs.length && opts.editor) evs = [{ title: 'Youth Night', start: Date.now() + 86400e3, location: 'Student Center' }, { title: 'Prayer Breakfast', start: Date.now() + 3 * 86400e3 }].slice(0, n);
    evs.forEach(function (e) {
      var dn = dayName(e.start);
      if (l.groupDays !== false && dn !== last) { html += '<div class="dz-day">' + esc(dn) + '</div>'; last = dn; }
      html += '<div class="dz-row"><span class="t">' + (e.allDay ? 'All day' : (l.groupDays === false ? esc(dn) + ' ' : '') + hm(e.start, true)) + '</span><span>' + esc(e.title) +
        (e.location ? '<small>' + esc(e.location) + '</small>' : '') + '</span></div>';
    });
    if (!evs.length) html += '<div>Nothing on the calendar</div>';
    return html + '</div>';
  }

  function render(slide, opts) {
    styles(); opts = opts || {};
    var root = el('div', '', 'dz'), lives = [], ticks = [], fits = [], tickers = [], bg = slide.bg || {};
    // ---- background
    var b = el('div', '', 'dz-bg');
    if (bg.kind === 'gradient') b.style.background = 'linear-gradient(' + (bg.angle == null ? 135 : bg.angle) + 'deg,' + (bg.color || '#14213d') + ',' + (bg.color2 || '#0b0d10') + ')';
    else b.style.background = bg.color || '#0b0d10';
    if ((bg.kind === 'image' || bg.kind === 'video') && bg.media) {
      var m = el(bg.kind === 'image' ? 'img' : 'video', 'object-fit:' + (bg.fit === 'contain' ? 'contain' : 'cover'));
      if (bg.kind === 'video') { m.muted = true; m.loop = true; m.autoplay = !opts.still; m.preload = opts.still ? 'metadata' : 'auto'; m.setAttribute('playsinline', ''); m.setAttribute('muted', ''); }
      m.src = media(bg.media) + (bg.kind === 'video' && opts.still ? '#t=1' : '');
      if (bg.kind === 'image' && bg.motion === 'zoom') m.style.animation = 'dzKen ' + (slide.seconds || 12) * 1.4 + 's ease-out forwards';
      b.appendChild(m);
    } else if (bg.kind === 'live') {
      var lw = el('div', '', 'dz-live'); b.appendChild(lw);
      if (opts.editor) lw.innerHTML = '<div class="dz-ph">● LIVE VIDEO<small>(the live feed shows here on the screens)</small></div>';
      else if (opts.live) lives.push(opts.live(lw, !!bg.sound));
    }
    root.appendChild(b);
    if (bg.dim) root.appendChild(el('div', 'background:rgba(0,0,0,' + Math.min(0.9, bg.dim / 100) + ')', 'dz-dim'));
    if (bg.tint && bg.tintOpacity) root.appendChild(el('div', 'background:' + rgba(bg.tint, bg.tintOpacity / 100), 'dz-dim'));

    // ---- layers, bottom to top
    var layers = slide.layers || [], out = [];
    for (var i = 0; i < layers.length; i++) {
      var l = layers[i]; if (l.hidden && !opts.editor) continue;
      var st = l.style || {}, e = el('div', '', 'dz-l');
      e.setAttribute('data-layer', l.id || i);
      e.style.left = (l.x || 0) + 'px'; e.style.top = (l.y || 0) + 'px'; e.style.width = (l.w || 400) + 'px'; e.style.height = (l.h || 200) + 'px';
      e.style.zIndex = 10 + i;
      e.style.fontFamily = FONTS[st.font] || FONTS.Inter;
      e.style.fontSize = (st.size || 64) + 'px'; e.style.fontWeight = st.weight || 700; e.style.color = st.color || '#ffffff';
      e.style.lineHeight = (st.lineHeight || 115) / 100; e.style.letterSpacing = (st.spacing || 0) / 100 + 'em';
      if (st.upper) e.style.textTransform = 'uppercase';
      e.style.textAlign = st.align || 'left';
      e.style.justifyContent = st.align === 'center' ? 'center' : st.align === 'right' ? 'flex-end' : 'flex-start';
      e.style.alignItems = st.valign === 'top' ? 'flex-start' : st.valign === 'bottom' ? 'flex-end' : 'center';
      if (st.bg) e.style.background = rgba(st.bg, st.bgOpacity == null ? 1 : st.bgOpacity / 100);
      if (st.bg2 && st.bg) e.style.background = 'linear-gradient(' + (st.angle == null ? 90 : st.angle) + 'deg,' + rgba(st.bg, st.bgOpacity == null ? 1 : st.bgOpacity / 100) + ',' + rgba(st.bg2, st.bgOpacity == null ? 1 : st.bgOpacity / 100) + ')';
      if (st.radius) e.style.borderRadius = st.radius + 'px';
      e.style.padding = (st.padding || 0) + 'px';
      if (st.border) e.style.border = st.border + 'px solid ' + (st.borderColor || '#ffffff');
      if (st.shadow) e.style.textShadow = '0 4px 24px rgba(0,0,0,.55), 0 2px 4px rgba(0,0,0,.5)';
      if (st.boxShadow) e.style.boxShadow = '0 20px 60px rgba(0,0,0,.45)';
      if (st.opacity != null && st.opacity < 100) e.style.opacity = st.opacity / 100;
      if (st.blur) { e.style.backdropFilter = 'blur(' + st.blur + 'px)'; e.style.webkitBackdropFilter = 'blur(' + st.blur + 'px)'; }
      if (!opts.editor && l.anim && l.anim !== 'none') {
        var A = { fade: 'dzFade', rise: 'dzRise', zoom: 'dzZoom', left: 'dzLeft' }[l.anim];
        if (A) e.style.animation = A + ' .9s cubic-bezier(.2,.7,.2,1) ' + (l.delay || 0) / 1000 + 's both';
      }
      var inner = el('div', '', 'dz-in');
      if (l.kind === 'text') inner.textContent = l.text || '';
      else if (l.kind === 'clock' && l.format === 'analog') {
        e.style.padding = '0'; inner.style.height = '100%'; inner.innerHTML = analogSvg(st.color || '#ffffff', l.accent || '#ff7a1a');
        (function (svg) { var f = function () { setHands(svg, Date.now()); }; f(); ticks.push(f); })(inner.firstChild);
      }
      else if (l.kind === 'weather') {
        (function (l, inner, fit) { var last = ''; var f = function () { var w = opts.weather ? opts.weather() : null; if ((!w || !w.ok) && opts.editor) w = SAMPLE_WX; var k = JSON.stringify(w); if (k !== last) { last = k; inner.innerHTML = weatherHtml(l, w, st.color || '#ffffff'); if (fit.e.isConnected) shrink(fit); } }; f(); ticks.push(f); fits.push(fit); })(l, inner, { e: e, size: st.size || 64 });
      }
      else if (l.kind === 'web') {
        inner.style.height = '100%'; e.style.padding = '0';
        if (opts.editor || opts.still || !l.url) inner.innerHTML = '<div class="dz-ph">Web page<small>' + (l.url ? String(l.url).replace(/^https:\/\//, '').split('/')[0] : 'set its address in the panel') + '</small></div>';
        else { var fr = el('iframe', 'width:100%;height:100%;border:0;display:block;border-radius:inherit;background:#fff'); fr.src = l.url; fr.setAttribute('allow', 'autoplay; fullscreen'); fr.setAttribute('referrerpolicy', 'no-referrer'); inner.appendChild(fr); }
      }
      else if (l.kind === 'ticker') {
        e.style.whiteSpace = 'nowrap'; inner.style.overflow = 'hidden';
        var run = el('span', 'display:inline-block;padding-right:2em'); run.textContent = l.text || ''; inner.appendChild(run);
        if (!opts.editor && !opts.still) tickers.push({ run: run, speed: l.speed || 120 });
      }
      else if (l.kind === 'zone') {
        e.setAttribute('data-zone', '1');
        if (opts.editor) { inner.style.height = '100%'; inner.innerHTML = '<div class="dz-ph">▶ PLAYLIST AREA<small>the screen’s slides play here</small></div>'; }
      }
      else if (l.kind === 'countdown' || l.kind === 'clock') {
        // changing text on one line, made smaller when it doesn't fit (e.g. the words shown at zero)
        inner.className = 'dz-in dz-num'; if (l.kind === 'countdown' || l.format !== 'datetime') e.style.whiteSpace = 'nowrap';
        (function (l, inner, fit) { var f = function () { var t = l.kind === 'countdown' ? countdownText(l, opts) : clockText(l.format, Date.now()); if (inner.textContent !== t) { inner.textContent = t; if (fit.e.isConnected) shrink(fit); } }; f(); ticks.push(f); fits.push(fit); })(l, inner, { e: e, size: st.size || 64 });
      }
      else if (l.kind === 'events' || l.kind === 'services') inner.innerHTML = listHtml(l, opts);
      else if (l.kind === 'image' || l.kind === 'video') {
        if (l.media) {
          var mm = el(l.kind === 'image' ? 'img' : 'video', 'object-fit:' + (l.fit === 'contain' ? 'contain' : 'cover') + ';border-radius:inherit');
          if (l.kind === 'video') { mm.muted = true; mm.loop = true; mm.autoplay = !opts.still; mm.preload = opts.still ? 'metadata' : 'auto'; mm.setAttribute('playsinline', ''); mm.setAttribute('muted', ''); }
          mm.src = media(l.media) + (l.kind === 'video' && opts.still ? '#t=1' : ''); inner.style.height = '100%'; inner.appendChild(mm);
        } else if (opts.editor) inner.innerHTML = '<div class="dz-ph">' + KINDS[l.kind] + '<small>choose one in the panel</small></div>', inner.style.height = '100%';
      } else if (l.kind === 'qr') {
        inner.style.height = '100%'; inner.innerHTML = qrSvg(l.text, l.dark, l.light == null ? '#ffffff' : l.light);
      } else if (l.kind === 'live') {
        inner.style.height = '100%'; var lv = el('div', 'border-radius:inherit;overflow:hidden', 'dz-live'); inner.appendChild(lv);
        if (opts.editor) lv.innerHTML = '<div class="dz-ph">● LIVE<small>live video</small></div>';
        else if (opts.live) lives.push(opts.live(lv, !!l.sound));
      }
      if (l.kind === 'image' || l.kind === 'video' || l.kind === 'live') e.style.padding = '0';
      if (l.hidden && opts.editor) e.style.opacity = 0.25;
      e.appendChild(inner); root.appendChild(e); out.push({ layer: l, el: e });
      // text that doesn't fit its box gets smaller (never bigger than set)
      if (l.kind === 'text' && l.fit !== false) fits.push({ e: e, size: st.size || 64 });
    }
    var api = {
      el: root, layers: out,
      tick: function () { for (var k = 0; k < ticks.length; k++) ticks[k](); },
      fit: function () {   // (once it's in the page)
        for (var k = 0; k < fits.length; k++) shrink(fits[k]);
        // scrolling text: two copies, so it loops seamlessly, at its speed
        for (k = 0; k < tickers.length; k++) { var t = tickers[k], w = t.run.offsetWidth; if (!w || t.on) continue; t.on = true; var p = t.run.parentNode, c = t.run.cloneNode(true); p.appendChild(c);
          var wrap = el('span', 'display:inline-block;white-space:nowrap;animation:dzTick ' + (w / t.speed) + 's linear infinite'); p.insertBefore(wrap, t.run); wrap.appendChild(t.run); wrap.appendChild(c); }
      },
      zone: function () { for (var k = 0; k < layers.length; k++) if (layers[k].kind === 'zone' && !layers[k].hidden) return layers[k]; return null; },
      mute: function (on) { for (var k = 0; k < lives.length; k++) if (lives[k]) lives[k].mute(on); },
      hasLive: lives.length > 0 || bg.kind === 'live' || layers.some(function (x) { return x.kind === 'live' && !x.hidden; }),
      destroy: function () { for (var k = 0; k < lives.length; k++) if (lives[k]) lives[k].destroy(); lives = []; ticks = []; }
    };
    return api;
  }
  function shrink(f) {
    var e = f.e, size = f.size, guard = 0;
    e.style.fontSize = size + 'px';
    var inner = e.firstChild, over = function () { return e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1 || (inner && inner.scrollWidth > inner.clientWidth + 1); };
    while (over() && size > 12 && guard++ < 60) { size = Math.floor(size * 0.94); e.style.fontSize = size + 'px'; }
  }
  // Place the 1920x1080 canvas in a box (letterboxed) and keep it there when the box changes size
  function fitInto(api, box) {
    function place() {
      var bw = box.clientWidth, bh = box.clientHeight; if (!bw || !bh) return;
      var s = Math.min(bw / W, bh / H);
      api.el.style.transform = 'translate(' + (bw - W * s) / 2 + 'px,' + (bh - H * s) / 2 + 'px) scale(' + s + ')';
      api.scale = s;
    }
    box.appendChild(api.el); place(); api.fit();
    // follow the box (e.g. the bottom bar or an alert strip appears or goes away), not just the window
    var ro = window.ResizeObserver ? new ResizeObserver(place) : null;
    if (ro) ro.observe(box); else window.addEventListener('resize', place);
    var old = api.destroy; api.destroy = function () { if (ro) ro.disconnect(); else window.removeEventListener('resize', place); old(); };
    api.place = place;
    return api;
  }

  // ---- templates: starting points (pictures and texts are placeholders to replace)
  var T = function (o) { return o; };
  function L(kind, x, y, w, h, style, more) { var l = { id: 'l' + Math.random().toString(36).slice(2, 8), kind: kind, x: x, y: y, w: w, h: h, style: style || {} }; for (var k in more) l[k] = more[k]; return l; }
  var templates = [
    { id: 'countdown-photo', name: 'Countdown over a picture', make: function () { return T({ bg: { kind: 'image', color: '#0b0d10', dim: 45, motion: 'zoom' }, layers: [
      L('text', 160, 300, 1600, 120, { font: 'Montserrat', size: 64, weight: 600, align: 'center', upper: true, spacing: 18, shadow: true }, { text: 'Service starts in', anim: 'fade' }),
      L('countdown', 360, 420, 1200, 320, { font: 'Montserrat', size: 300, weight: 800, align: 'center', shadow: true }, { source: '', after: 'Welcome!', anim: 'zoom', delay: 200 }),
      L('text', 160, 790, 1600, 90, { font: 'Inter', size: 44, weight: 500, align: 'center', opacity: 85, shadow: true }, { text: 'Find a seat · grab a coffee', anim: 'fade', delay: 500 })] }); } },
    { id: 'countdown-video', name: 'Countdown over a video', make: function () { return T({ bg: { kind: 'video', color: '#0b0d10', dim: 35 }, layers: [
      L('shape', 0, 760, 1920, 320, { bg: '#000000', bgOpacity: 55 }),
      L('text', 120, 800, 900, 80, { font: 'Oswald', size: 56, weight: 500, upper: true, spacing: 10, color: '#cbd5e1' }, { text: 'Next service in', anim: 'left' }),
      L('countdown', 120, 860, 900, 180, { font: 'Oswald', size: 170, weight: 700 }, { source: '', after: 'Welcome', anim: 'left', delay: 150 }),
      L('clock', 1300, 860, 500, 180, { font: 'Oswald', size: 90, weight: 500, align: 'right', color: '#cbd5e1' }, { format: 'ampm' })] }); } },
    { id: 'welcome-live', name: 'Welcome + live video', make: function () { return T({ bg: { kind: 'gradient', color: '#14213d', color2: '#0b0d10', angle: 135 }, layers: [
      L('text', 120, 140, 760, 260, { font: 'Playfair Display', size: 110, weight: 700, valign: 'top' }, { text: 'Welcome home', anim: 'rise' }),
      L('text', 120, 420, 720, 300, { font: 'Inter', size: 42, weight: 400, valign: 'top', color: '#cbd5e1', lineHeight: 140 }, { text: 'The service is on now in the auditorium.\nKids check-in is down the hall to the left.', anim: 'rise', delay: 200 }),
      L('live', 940, 190, 860, 484, { radius: 24, boxShadow: true }, { anim: 'zoom', delay: 300 }),
      L('text', 940, 700, 860, 60, { font: 'Inter', size: 30, weight: 700, color: '#ff5a5a', upper: true, spacing: 12 }, { text: '● Live now' })] }); } },
    { id: 'announce-photo', name: 'Announcement with a picture', make: function () { return T({ bg: { kind: 'color', color: '#f4efe6' }, layers: [
      L('image', 0, 0, 900, 1080, {}, {}),
      L('text', 1000, 220, 800, 120, { font: 'Montserrat', size: 36, weight: 800, color: '#b4532a', upper: true, spacing: 16, valign: 'bottom' }, { text: 'This Sunday', anim: 'left' }),
      L('text', 1000, 350, 820, 320, { font: 'Playfair Display', size: 104, weight: 700, color: '#1f2937', valign: 'top', lineHeight: 105 }, { text: 'Baptism Sunday', anim: 'left', delay: 150 }),
      L('text', 1000, 680, 780, 220, { font: 'Inter', size: 40, weight: 400, color: '#374151', valign: 'top', lineHeight: 140 }, { text: 'Sign up at the welcome desk or on the app.', anim: 'left', delay: 300 })] }); } },
    { id: 'events', name: 'Coming up (calendar)', make: function () { return T({ bg: { kind: 'image', color: '#0b0d10', dim: 70 }, layers: [
      L('text', 140, 110, 1640, 140, { font: 'Oswald', size: 96, weight: 600, upper: true, spacing: 6 }, { text: 'Coming up', anim: 'rise' }),
      L('shape', 140, 270, 160, 10, { bg: '#4ea1ff', radius: 5 }),
      L('events', 140, 320, 1640, 680, { font: 'Inter', size: 52, weight: 700, valign: 'top' }, { count: 6, anim: 'fade', delay: 200 })] }); } },
    { id: 'lower-third', name: 'Live video with a lower third', make: function () { return T({ bg: { kind: 'live', color: '#000000' }, layers: [
      L('shape', 80, 860, 1100, 150, { bg: '#0b0d10', bgOpacity: 78, radius: 18, blur: 12 }),
      L('shape', 80, 860, 14, 150, { bg: '#4ea1ff', radius: 7 }),
      L('text', 130, 870, 1040, 70, { font: 'Montserrat', size: 46, weight: 800 }, { text: 'Sunday Worship', anim: 'left' }),
      L('text', 130, 935, 1040, 60, { font: 'Inter', size: 32, weight: 500, color: '#cbd5e1' }, { text: 'Live from the auditorium', anim: 'left', delay: 150 })] }); } },
    { id: 'quote', name: 'Big statement', make: function () { return T({ bg: { kind: 'gradient', color: '#3b1d60', color2: '#0f172a', angle: 160 }, layers: [
      L('text', 200, 240, 1520, 460, { font: 'Playfair Display', size: 120, weight: 600, align: 'center', lineHeight: 110 }, { text: '“Come, all you who are weary.”', anim: 'fade' }),
      L('text', 200, 740, 1520, 80, { font: 'Inter', size: 40, weight: 600, align: 'center', color: '#c4b5fd', upper: true, spacing: 20 }, { text: 'Matthew 11:28', anim: 'fade', delay: 400 })] }); } },
    { id: 'clock-services', name: 'Clock and service times', make: function () { return T({ bg: { kind: 'gradient', color: '#0f2027', color2: '#203a43', angle: 120 }, layers: [
      L('clock', 160, 200, 1600, 300, { font: 'Inter', size: 260, weight: 800, align: 'center' }, { format: 'time' }),
      L('clock', 160, 500, 1600, 90, { font: 'Inter', size: 54, weight: 500, align: 'center', color: '#a5b4c3' }, { format: 'date' }),
      L('services', 560, 660, 800, 300, { font: 'Inter', size: 46, weight: 700, valign: 'top', bg: '#000000', bgOpacity: 30, radius: 24, padding: 36 }, { count: 3, anim: 'rise' })] }); } },
    { id: 'qr', name: 'Scan me (QR code)', make: function () { return T({ bg: { kind: 'gradient', color: '#0f766e', color2: '#0b1220', angle: 135 }, layers: [
      L('text', 140, 230, 980, 140, { font: 'Montserrat', size: 40, weight: 800, upper: true, spacing: 16, color: '#99f6e4', valign: 'bottom' }, { text: 'Get connected', anim: 'left' }),
      L('text', 140, 380, 980, 320, { font: 'Montserrat', size: 104, weight: 800, valign: 'top', lineHeight: 105 }, { text: 'Scan to\nfill out a\nconnect card', anim: 'left', delay: 150 }),
      L('text', 140, 760, 980, 90, { font: 'Inter', size: 36, weight: 500, color: '#cbd5e1' }, { text: 'Point your phone’s camera at the code', anim: 'left', delay: 300 }),
      L('qr', 1240, 250, 540, 540, { bg: '#ffffff', radius: 36, padding: 36, boxShadow: true }, { text: 'https://example.org/connect', dark: '#0b1220', light: '', anim: 'zoom', delay: 200 })] }); } },
    { id: 'days-until', name: 'Days until… (countdown to a date)', make: function () { var y = new Date().getFullYear(), xm = new Date(y, 11, 25) < new Date() ? y + 1 : y; return T({ bg: { kind: 'gradient', color: '#7f1d1d', color2: '#1e1b4b', angle: 150 }, layers: [
      L('shape', 260, 150, 1400, 240, { bg: '#dc2626', radius: 18, boxShadow: true }),
      L('text', 260, 150, 1400, 240, { font: 'Playfair Display', size: 140, weight: 700, align: 'center' }, { text: 'Merry Christmas!', anim: 'zoom' }),
      L('countdown', 560, 470, 800, 330, { font: 'Montserrat', size: 300, weight: 800, align: 'center' }, { target: 'date', date: xm + '-12-25T00:00', show: 'days', after: 'Today!', anim: 'rise', delay: 300 }),
      L('text', 560, 800, 800, 110, { font: 'Playfair Display', size: 84, weight: 600, align: 'center', color: '#fde68a' }, { text: 'Days To Go', anim: 'fade', delay: 500 })] }); } },
    { id: 'lunch', name: 'Lunch menu (week)', make: function () {
      var cols = [['MONDAY', '#4dd0e1', 'Ham & cheese roll\nChips\nYogurt\nRice krispie treat'], ['TUESDAY', '#f43f5e', 'Corn dog\nMac & cheese\nVeggie medley\nBrownie'],
        ['WEDNESDAY', '#facc15', 'Chicken alfredo\nGarlic bread\nBroccoli\nCookie'], ['THURSDAY', '#a3e635', 'Chicken sandwich\nChips\nVeggie medley\nRice krispie treat'], ['FRIDAY', '#a855f7', 'Pizza\nCorn & carrots\nChips\nCake']];
      var ls = [L('text', 120, 70, 1200, 180, { font: 'Montserrat', size: 150, weight: 800, align: 'center' }, { text: 'LUNCH MENU', anim: 'fade' }),
        L('text', 1360, 95, 440, 50, { font: 'Inter', size: 34, weight: 500, align: 'center' }, { text: 'TODAY IS' }),
        L('clock', 1360, 140, 440, 80, { font: 'Inter', size: 56, weight: 900, align: 'center', upper: true }, { format: 'weekday' })];
      cols.forEach(function (c, i) {
        var x = 60 + i * 364;
        ls.push(L('text', x, 300, 344, 170, { font: 'Oswald', size: 170, weight: 700, align: 'center', color: c[1] }, { text: c[0][0], anim: 'rise', delay: i * 120 }));
        ls.push(L('text', x, 490, 344, 70, { font: 'Inter', size: 48, weight: 500, align: 'center' }, { text: c[0] }));
        ls.push(L('shape', x + 142, 580, 60, 8, { bg: c[1], radius: 4 }));
        ls.push(L('text', x, 620, 344, 380, { font: 'Inter', size: 32, weight: 500, align: 'center', valign: 'top', upper: true, lineHeight: 175 }, { text: c[2] }));
      });
      return T({ bg: { kind: 'color', color: '#2d2d2d' }, layers: ls }); } },
    { id: 'weather', name: 'Weather', make: function () { return T({ bg: { kind: 'gradient', color: '#1e3a8a', color2: '#0f172a', angle: 160 }, layers: [
      L('text', 140, 120, 900, 100, { font: 'Montserrat', size: 48, weight: 800, upper: true, spacing: 14, color: '#93c5fd' }, { text: 'Weather', anim: 'left' }),
      L('weather', 120, 230, 900, 330, { font: 'Inter', size: 220, weight: 800 }, { mode: 'now', withText: true, anim: 'zoom', delay: 150 }),
      L('clock', 1100, 260, 680, 160, { font: 'Inter', size: 120, weight: 700, align: 'right' }, { format: 'ampm' }),
      L('clock', 1100, 420, 680, 80, { font: 'Inter', size: 44, weight: 500, align: 'right', color: '#cbd5e1' }, { format: 'date' }),
      L('shape', 120, 640, 1680, 300, { bg: '#000000', bgOpacity: 30, radius: 28 }),
      L('weather', 160, 660, 1600, 260, { font: 'Oswald', size: 58, weight: 600 }, { mode: 'forecast', count: 5, anim: 'rise', delay: 300 })] }); } },
    { id: 'blank', name: 'Blank', make: function () { return T({ bg: { kind: 'color', color: '#0b0d10' }, layers: [] }); } }
  ];

  // Themes: layouts around the slides (a Playlist area shows where they play), like zoned presentations
  var themeTemplates = [
    { id: 'sidebar', name: 'Sidebar: clock, countdown, weather', make: function () { return T({ bg: { kind: 'gradient', color: '#1e1b6b', color2: '#0b0a2a', angle: 135 }, layers: [
      L('shape', 0, 0, 560, 1080, { bg: '#16161f', bgOpacity: 92 }),
      L('text', 30, 40, 500, 60, { font: 'Oswald', size: 44, weight: 600, align: 'center', color: '#ff7a1a', upper: true }, { text: 'Welcome to' }),
      L('text', 30, 95, 500, 130, { font: 'Oswald', size: 110, weight: 700, align: 'center' }, { text: 'Our School' }),
      L('clock', 120, 255, 320, 320, { color: '#ffffff' }, { format: 'analog', accent: '#ff7a1a' }),
      L('clock', 30, 610, 500, 80, { font: 'Oswald', size: 60, weight: 600, align: 'center', upper: true }, { format: 'longdate' }),
      L('text', 30, 685, 500, 40, { font: 'Oswald', size: 30, weight: 600, align: 'center', color: '#ff7a1a', upper: true }, { text: 'School starts in' }),
      L('shape', 0, 735, 560, 160, { bg: '#ffffff', bg2: '#ff7a1a', angle: 180 }),
      L('countdown', 20, 745, 520, 140, { font: 'Oswald', size: 96, weight: 700, align: 'center', color: '#1f1f2e' }, { target: 'daily', time: '08:00', days: [1, 2, 3, 4, 5], show: 'auto', after: 'School has started,\nhave a great day!' }),
      L('zone', 600, 40, 1290, 726, { radius: 6, boxShadow: true }),
      L('weather', 600, 790, 1290, 150, { font: 'Oswald', size: 44, weight: 600 }, { mode: 'forecast', count: 5 }),
      L('shape', 0, 960, 1920, 120, { bg: '#0b0a1a', bgOpacity: 90 }),
      L('text', 40, 970, 500, 100, { font: 'Oswald', size: 30, weight: 600, valign: 'middle', lineHeight: 130 }, { text: 'Social media\n@ourschool' }),
      L('ticker', 580, 975, 1320, 90, { font: 'Oswald', size: 40, weight: 500 }, { text: '“Therefore keep watch, because you do not know on what day your Lord will come.” Matthew 24:42', speed: 90 })] }); } },
    { id: 'bottom-bar', name: 'Full screen with a bottom bar (time, date, weather)', make: function () { return T({ bg: { kind: 'color', color: '#000000' }, layers: [
      L('zone', 0, 0, 1920, 940, {}),
      L('shape', 0, 940, 1920, 140, { bg: '#0b0d10', bgOpacity: 96 }),
      L('clock', 50, 950, 380, 120, { font: 'Inter', size: 76, weight: 800 }, { format: 'ampm' }),
      L('clock', 440, 950, 760, 120, { font: 'Inter', size: 44, weight: 500, color: '#cbd5e1' }, { format: 'date' }),
      L('weather', 1260, 950, 620, 120, { font: 'Inter', size: 72, weight: 700, align: 'right' }, { mode: 'now', withText: true })] }); } },
    { id: 'header-ticker', name: 'Header and scrolling announcements', make: function () { return T({ bg: { kind: 'gradient', color: '#0f766e', color2: '#0b1220', angle: 120 }, layers: [
      L('text', 60, 25, 1300, 110, { font: 'Montserrat', size: 72, weight: 800 }, { text: 'Welcome' }),
      L('clock', 1420, 25, 440, 110, { font: 'Montserrat', size: 64, weight: 700, align: 'right' }, { format: 'ampm' }),
      L('zone', 60, 150, 1800, 790, { radius: 18, boxShadow: true }),
      L('ticker', 0, 965, 1920, 115, { font: 'Inter', size: 50, weight: 600, bg: '#000000', bgOpacity: 55, padding: 20 }, { text: 'Announcements scroll here · Youth night Friday at 7 · Coffee in the lobby', speed: 120 })] }); } },
    { id: 'blank-theme', name: 'Blank theme', make: function () { return T({ bg: { kind: 'color', color: '#0b0d10' }, layers: [L('zone', 160, 90, 1600, 900, {})] }); } }
  ];

  window.SignageDesign = { W: W, H: H, FONTS: FONTS, KINDS: KINDS, render: render, fitInto: fitInto, templates: templates, themeTemplates: themeTemplates, newLayer: L, fmt: fmt };
})();

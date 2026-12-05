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
    services: 'Service times', qr: 'QR code', weather: 'Weather', web: 'Web page', ticker: 'Scrolling text', shape: 'Shape', art: 'Art', effect: 'Effect', zone: 'Playlist area' };
  // Seasonal art (drawn here, simple shapes; P = first color, S = second), in a 100x100 box
  var ART = {
    tree: '<path d="M50 6L22 40h12L16 64h14L10 86h80L70 64h14L66 40h12z" fill="P"/><rect x="44" y="86" width="12" height="10" fill="S"/>',
    star: '<path d="M50 6l12.3 27.3 29.7 3.2-22.2 20 6.2 29.3L50 70.9 23.9 85.8l6.2-29.3-22.2-20 29.7-3.2z" fill="P"/>',
    ornament: '<circle cx="50" cy="60" r="34" fill="P"/><rect x="41" y="18" width="18" height="10" rx="2" fill="S"/><circle cx="50" cy="13" r="6" fill="none" stroke="S" stroke-width="3"/><path d="M28 52a24 24 0 0 1 14-16" stroke="#fff" stroke-opacity=".5" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M17 64h66" stroke="S" stroke-width="5" stroke-opacity=".8"/>',
    gift: '<rect x="14" y="42" width="72" height="50" rx="3" fill="P"/><rect x="9" y="30" width="82" height="16" rx="3" fill="P"/><rect x="45" y="30" width="10" height="62" fill="S"/><path d="M50 30C42 12 22 14 28 28zM50 30C58 12 78 14 72 28z" fill="S"/>',
    holly: '<path d="M50 62C38 70 18 72 6 62c6-4 6-10 2-14 10 2 14-4 14-10 8 6 18 8 28 24z" fill="P"/><path d="M50 62c12 8 32 10 44 0-6-4-6-10-2-14-10 2-14-4-14-10-8 6-18 8-28 24z" fill="P"/><circle cx="42" cy="44" r="8" fill="S"/><circle cx="58" cy="44" r="8" fill="S"/><circle cx="50" cy="32" r="8" fill="S"/>',
    bell: '<path d="M50 12c-16 0-24 12-24 30v16l-8 12h64l-8-12V42c0-18-8-30-24-30z" fill="P"/><circle cx="50" cy="78" r="8" fill="S"/><rect x="45" y="4" width="10" height="10" rx="4" fill="S"/>',
    candle: '<rect x="36" y="40" width="28" height="56" rx="4" fill="P"/><path d="M50 8c9 10 11 19 0 28-11-9-9-18 0-28z" fill="S"/><path d="M50 22c4 4 4 8 0 12-4-4-4-8 0-12z" fill="#fff" fill-opacity=".7"/>',
    snowflake: [0, 60, 120, 180, 240, 300].map(function (a) { return '<path transform="rotate(' + a + ' 50 50)" d="M50 50V8M50 22l-9-9M50 22l9-9M50 36l-7-7M50 36l7-7" stroke="P" stroke-width="5" fill="none" stroke-linecap="round"/>'; }).join(''),
    heart: '<path d="M50 88L14 52A20 20 0 0 1 50 24a20 20 0 0 1 36 28z" fill="P"/><path d="M26 40a10 10 0 0 1 10-8" stroke="#fff" stroke-opacity=".45" stroke-width="5" fill="none" stroke-linecap="round"/>',
    cross: [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(function (a) { return '<path transform="rotate(' + a + ' 50 40)" d="M50 40V2" stroke="S" stroke-width="3" stroke-opacity=".55"/>'; }).join('') + '<path d="M42 6h16v24h22v16H58v48H42V46H20V30h22z" fill="P"/>',
    lily: [0, 72, 144, 216, 288].map(function (a) { return '<ellipse transform="rotate(' + a + ' 50 50)" cx="50" cy="26" rx="13" ry="24" fill="P"/>'; }).join('') + '<circle cx="50" cy="50" r="10" fill="S"/>',
    leaf: '<path d="M50 6C20 30 18 70 50 94C82 70 80 30 50 6z" fill="P"/><path d="M50 14v80M50 40l-14-8M50 40l14-8M50 60l-16-8M50 60l16-8" stroke="S" stroke-width="3" fill="none" stroke-linecap="round"/>',
    pumpkin: '<ellipse cx="32" cy="60" rx="22" ry="30" fill="P"/><ellipse cx="68" cy="60" rx="22" ry="30" fill="P"/><ellipse cx="50" cy="60" rx="22" ry="33" fill="P" stroke="#000" stroke-opacity=".15" stroke-width="2"/><path d="M50 30c0-10 4-16 10-20" stroke="S" stroke-width="7" fill="none" stroke-linecap="round"/>',
    firework: [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(function (a, i) { var c = i % 2 ? 'S' : 'P'; return '<g transform="rotate(' + a + ' 50 50)"><path d="M50 40V14" stroke="' + c + '" stroke-width="4" stroke-linecap="round"/><circle cx="50" cy="7" r="3.5" fill="' + c + '"/></g>'; }).join('') + '<circle cx="50" cy="50" r="4" fill="P"/>',
    flag: (function () { var h = ''; for (var i = 0; i < 13; i++) h += '<rect x="4" y="' + (20 + i * 60 / 13).toFixed(2) + '" width="92" height="' + (60 / 13).toFixed(2) + '" fill="' + (i % 2 ? '#ffffff' : 'P') + '"/>'; h += '<rect x="4" y="20" width="40" height="32.3" fill="S"/>';
      for (var r = 0; r < 5; r++) for (var c = 0; c < 6; c++) h += '<circle cx="' + (8 + c * 6.4) + '" cy="' + (24.5 + r * 5.8) + '" r="1.3" fill="#fff"/>'; return h; })(),
    cap: '<path d="M50 18L2 38l48 20 48-20z" fill="P"/><path d="M24 48v18c0 10 52 10 52 0V48L50 58z" fill="P"/><path d="M86 42v26" stroke="S" stroke-width="3"/><path d="M80 68h12l-2 12h-8z" fill="S"/>',
    apple: '<path d="M50 30c-10-8-36-6-36 22 0 24 16 40 27 40 4 0 6-2 9-2s5 2 9 2c11 0 27-16 27-40 0-28-26-30-36-22z" fill="P"/><path d="M50 30c0-10 4-18 10-22" stroke="#6b4423" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M56 18c8-9 21-7 24 0-9 7-19 7-24 0z" fill="S"/>',
    pencil: '<g transform="rotate(-35 50 50)"><rect x="40" y="10" width="20" height="62" fill="P"/><rect x="40" y="10" width="20" height="10" fill="S"/><path d="M40 72h20L50 94z" fill="#f2d3a7"/><path d="M46.5 86h7L50 94z" fill="#333"/></g>',
    sun: [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(function (a) { return '<path transform="rotate(' + a + ' 50 50)" d="M50 4v12" stroke="S" stroke-width="5" stroke-linecap="round"/>'; }).join('') + '<circle cx="50" cy="50" r="24" fill="P"/>'
  };
  var ART_NAMES = { tree: 'Christmas tree', star: 'Star', snowflake: 'Snowflake', ornament: 'Ornament', gift: 'Gift', holly: 'Holly', bell: 'Bell', candle: 'Candle', heart: 'Heart', cross: 'Cross',
    lily: 'Lily / flower', leaf: 'Leaf', pumpkin: 'Pumpkin', firework: 'Firework', flag: 'U.S. flag', cap: 'Graduation cap', apple: 'Apple', pencil: 'Pencil', sun: 'Sun' };
  var ART_COLORS = { tree: ['#15803d', '#78350f'], star: ['#facc15', '#facc15'], snowflake: ['#ffffff', '#ffffff'], ornament: ['#dc2626', '#d4a017'], gift: ['#dc2626', '#facc15'], holly: ['#15803d', '#dc2626'],
    bell: ['#d4a017', '#92400e'], candle: ['#7c3aed', '#fbbf24'], heart: ['#e11d48', '#e11d48'], cross: ['#ffffff', '#fde68a'], lily: ['#ffffff', '#facc15'], leaf: ['#ea580c', '#7c2d12'], pumpkin: ['#f97316', '#3f6212'],
    firework: ['#facc15', '#f43f5e'], flag: ['#b91c1c', '#1e3a8a'], cap: ['#111827', '#facc15'], apple: ['#dc2626', '#16a34a'], pencil: ['#facc15', '#f472b6'], sun: ['#facc15', '#fb923c'] };
  function artSvg(name, c1, c2) {
    var d = ART_COLORS[name] || ['#ffffff', '#cccccc'];
    return '<svg viewBox="0 0 100 100" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' + (ART[name] || ART.star).replace(/"P"/g, '"' + (c1 || d[0]) + '"').replace(/"S"/g, '"' + (c2 || d[1]) + '"') + '</svg>';
  }
  // Effects: snow, confetti, falling leaves, floating hearts, twinkling stars (CSS animation; still in the editor)
  var EFFECTS = { snow: 'Falling snow', confetti: 'Confetti', leaves: 'Falling leaves', hearts: 'Floating hearts', stars: 'Twinkling stars' };
  function effectHtml(l, still) {
    var n = Math.max(5, Math.min(150, l.density || 50)), seed = 0, id = String(l.id || 'e'), out = '', W2 = l.w || 1920, H2 = l.h || 1080;
    for (var q = 0; q < id.length; q++) seed = (seed * 31 + id.charCodeAt(q)) >>> 0;
    var rnd = function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    var pal = { snow: ['#ffffff'], confetti: ['#f43f5e', '#facc15', '#22c55e', '#3b82f6', '#a855f7', '#fb923c'], leaves: ['#ea580c', '#b45309', '#dc2626', '#ca8a04'], hearts: ['#f43f5e', '#ec4899', '#fda4af'], stars: ['#fef9c3', '#ffffff'] }[l.effect] || ['#ffffff'];
    if (l.c1) pal = [l.c1].concat(l.c2 ? [l.c2] : []);
    for (var i = 0; i < n; i++) {
      var x = rnd() * W2, sz = 6 + rnd() * (l.effect === 'snow' ? 14 : l.effect === 'stars' ? 8 : 22), dur = 7 + rnd() * 11, del = -rnd() * dur, c = pal[Math.floor(rnd() * pal.length)], drift = (rnd() - 0.5) * 240;
      var up = l.effect === 'hearts', y0 = still ? rnd() * H2 : up ? H2 + 30 : -40, shape;
      if (l.effect === 'snow') shape = '<span style="display:block;width:' + sz + 'px;height:' + sz + 'px;border-radius:50%;background:' + c + ';opacity:' + (0.5 + rnd() * 0.5).toFixed(2) + '"></span>';
      else if (l.effect === 'confetti') shape = '<span style="display:block;width:' + sz * 0.6 + 'px;height:' + sz * 1.1 + 'px;background:' + c + '"></span>';
      else if (l.effect === 'stars') { y0 = rnd() * H2; shape = '<span style="display:block;width:' + sz + 'px;height:' + sz + 'px;border-radius:50%;background:' + c + ';box-shadow:0 0 ' + sz * 2 + 'px ' + c + '"></span>'; }
      else shape = '<span style="display:block;width:' + sz * 1.4 + 'px;height:' + sz * 1.4 + 'px">' + artSvg(l.effect === 'hearts' ? 'heart' : 'leaf', c, 'rgba(0,0,0,.25)') + '</span>';
      var anim = still ? '' : l.effect === 'stars' ? 'animation:dzTwinkle ' + (2 + rnd() * 3).toFixed(2) + 's ease-in-out ' + (-rnd() * 4).toFixed(2) + 's infinite;' :
        'animation:dzFall ' + dur.toFixed(2) + 's linear ' + del.toFixed(2) + 's infinite;--fy:' + (up ? -(H2 + 80) : H2 + 80) + 'px;--fx:' + drift.toFixed(0) + 'px;--fr:' + (l.effect === 'snow' ? 0 : Math.round((rnd() - 0.5) * 720)) + 'deg;';
      out += '<span style="position:absolute;left:' + x.toFixed(0) + 'px;top:' + y0.toFixed(0) + 'px;' + anim + '">' + shape + '</span>';
    }
    return out;
  }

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
      '@keyframes dzFall{to{transform:translate(var(--fx),var(--fy)) rotate(var(--fr))}}@keyframes dzTwinkle{50%{opacity:.15;transform:scale(.6)}}' +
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
    if (tg === 'holiday') { var H = window.SignageHolidays, hd = H && H.next(l.holiday || 'christmas', now); return hd ? (hd - now) / 1000 : null; }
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
      else if (l.kind === 'art') { e.style.padding = '0'; inner.style.height = '100%'; inner.innerHTML = artSvg(l.art || 'star', l.c1, l.c2); }
      else if (l.kind === 'effect') { e.style.padding = '0'; e.style.overflow = 'hidden'; e.style.pointerEvents = 'none'; inner.style.cssText = 'position:absolute;inset:0'; inner.innerHTML = effectHtml(l, opts.editor || opts.still); }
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
    if (!e.clientWidth || !e.clientHeight) return;   // not laid out (yet): measuring now would shrink it to nothing
    e.style.fontSize = size + 'px';
    // measure the text's own box, not scrollHeight: a tall font's glyphs reach past a tight line height and would
    // count as overflow at every size (bottom-aligned titles then shrank to nothing)
    var inner = e.firstChild && e.firstChild.nodeType === 1 ? e.firstChild : null, cs = getComputedStyle(e);
    var room = e.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    var over = function () { return inner ? inner.offsetHeight > room + 1 || inner.scrollWidth > inner.clientWidth + 1 || e.scrollWidth > e.clientWidth + 1 : e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1; };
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
    // once the fonts are in (and a moment later), fit again: a size worked out with a stand-in font would be off
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (api.el.isConnected) api.fit(); });
    setTimeout(function () { if (api.el.isConnected) api.fit(); }, 1200);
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

  // ---- holidays and seasons: each shows itself every year around its day (season), unless it counts to a date you set
  function nextDate(m, d, hh, mm) { var n = new Date(), x = new Date(n.getFullYear(), m - 1, d, hh || 0, mm || 0); if (x < n) x.setFullYear(x.getFullYear() + 1); var p2 = function (v) { return (v < 10 ? '0' : '') + v; }; return x.getFullYear() + '-' + p2(x.getMonth() + 1) + '-' + p2(x.getDate()) + 'T' + p2(x.getHours()) + ':' + p2(x.getMinutes()); }
  var A = function (art, x, y, w, h, c1, c2, more) { var o = { art: art }; if (c1) o.c1 = c1; if (c2) o.c2 = c2; for (var k in more) o[k] = more[k]; return L('art', x, y, w, h, {}, o); };
  var FX = function (effect, density, more) { var o = { effect: effect, density: density }; for (var k in more) o[k] = more[k]; return L('effect', 0, 0, 1920, 1080, {}, o); };
  var CD = function (x, y, w, h, style, more) { return L('countdown', x, y, w, h, style, more); };
  var holidayTemplates = [
    { id: 'christmas', name: 'Christmas countdown', season: { holiday: 'christmas', before: 40, after: 1 }, make: function () { return T({ bg: { kind: 'gradient', color: '#14532d', color2: '#052e16', angle: 160 }, layers: [
      FX('snow', 70),
      A('tree', 40, 540, 420, 540), A('tree', 330, 700, 300, 380, '#166534'), A('tree', 1470, 540, 420, 540), A('tree', 1290, 700, 300, 380, '#166534'),
      A('star', 880, 60, 160, 160, null, null, { anim: 'zoom' }),
      L('text', 360, 240, 1200, 120, { font: 'Montserrat', size: 56, weight: 700, align: 'center', upper: true, spacing: 22, color: '#fde68a' }, { text: 'Christmas is coming', anim: 'fade' }),
      CD(560, 360, 800, 330, { font: 'Playfair Display', size: 300, weight: 800, align: 'center', shadow: true }, { target: 'holiday', holiday: 'christmas', show: 'days', after: 'Merry Christmas!', anim: 'zoom', delay: 200 }),
      L('text', 460, 700, 1000, 110, { font: 'Playfair Display', size: 80, weight: 600, align: 'center' }, { text: 'Days until Christmas', anim: 'rise', delay: 400 })] }); } },
    { id: 'christmas-break', name: 'Christmas break (school)', make: function () { return T({ bg: { kind: 'color', color: '#b91c1c' }, layers: [
      L('shape', 60, 60, 1800, 960, { bg: '#ffffff', bgOpacity: 0, border: 10, borderColor: '#ffffff', radius: 30 }),
      A('holly', 100, 90, 260, 220), A('holly', 1560, 90, 260, 220), A('gift', 140, 760, 220, 220), A('ornament', 1580, 740, 200, 240, '#15803d', '#facc15'),
      L('text', 360, 150, 1200, 140, { font: 'Montserrat', size: 64, weight: 800, align: 'center', upper: true, spacing: 16, color: '#fde68a' }, { text: 'Countdown to', anim: 'fade' }),
      L('text', 360, 270, 1200, 160, { font: 'Playfair Display', size: 130, weight: 800, align: 'center' }, { text: 'Christmas Break', anim: 'rise' }),
      CD(560, 450, 800, 330, { font: 'Montserrat', size: 300, weight: 800, align: 'center' }, { target: 'date', date: nextDate(12, 18, 15, 0), show: 'days', after: 'Merry Christmas!\nEnjoy your break!', anim: 'zoom', delay: 200 }),
      L('text', 460, 790, 1000, 100, { font: 'Montserrat', size: 60, weight: 700, align: 'center', upper: true, spacing: 10 }, { text: 'Days to go', anim: 'fade', delay: 400 })] }); } },
    { id: 'advent', name: 'Advent', season: { holiday: 'advent', before: 0, after: 27 }, make: function () { return T({ bg: { kind: 'gradient', color: '#3b0764', color2: '#0f0a1e', angle: 160 }, layers: [
      FX('stars', 60),
      A('candle', 560, 470, 160, 400, '#7c3aed'), A('candle', 760, 430, 160, 440, '#7c3aed'), A('candle', 1000, 430, 160, 440, '#ec4899'), A('candle', 1200, 470, 160, 400, '#7c3aed'),
      L('text', 260, 110, 1400, 180, { font: 'Playfair Display', size: 150, weight: 700, align: 'center' }, { text: 'Advent', anim: 'fade' }),
      L('text', 260, 290, 1400, 90, { font: 'Inter', size: 44, weight: 500, align: 'center', color: '#d8b4fe', upper: true, spacing: 18 }, { text: 'Hope · Peace · Joy · Love', anim: 'fade', delay: 300 }),
      L('services', 560, 900, 800, 120, { font: 'Inter', size: 38, weight: 600, align: 'center' }, { count: 1 })] }); } },
    { id: 'newyear', name: 'New Year', season: { holiday: 'newyear', before: 7, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#1e1b4b', color2: '#020617', angle: 180 }, layers: [
      FX('confetti', 80), A('firework', 50, 60, 290, 290), A('firework', 1590, 90, 280, 280, '#38bdf8', '#facc15'), A('firework', 1500, 640, 240, 240, '#f43f5e', '#a855f7'), A('firework', 220, 660, 220, 220, '#22c55e', '#facc15'),
      L('text', 360, 230, 1200, 110, { font: 'Montserrat', size: 56, weight: 800, align: 'center', upper: true, spacing: 22, color: '#facc15' }, { text: 'Countdown to the new year', anim: 'fade' }),
      CD(560, 350, 800, 330, { font: 'Montserrat', size: 300, weight: 800, align: 'center' }, { target: 'holiday', holiday: 'newyear', show: 'days', after: 'Happy New Year!', anim: 'zoom', delay: 200 }),
      L('text', 460, 690, 1000, 110, { font: 'Montserrat', size: 70, weight: 700, align: 'center' }, { text: 'Days to go', anim: 'rise', delay: 400 })] }); } },
    { id: 'valentines', name: 'Valentine’s Day', season: { holiday: 'valentines', before: 7, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#fbcfe8', color2: '#f9a8d4', angle: 160 }, layers: [
      FX('hearts', 40), A('heart', 760, 140, 400, 400, '#e11d48'),
      L('text', 260, 560, 1400, 200, { font: 'Playfair Display', size: 150, weight: 700, align: 'center', color: '#881337' }, { text: 'Happy Valentine’s Day', anim: 'rise' }),
      L('text', 360, 790, 1200, 120, { font: 'Inter', size: 48, weight: 500, align: 'center', color: '#9f1239' }, { text: '“Love is patient, love is kind.” 1 Corinthians 13:4', anim: 'fade', delay: 400 })] }); } },
    { id: 'easter', name: 'Easter', season: { holiday: 'easter', before: 21, after: 1 }, make: function () { return T({ bg: { kind: 'gradient', color: '#fed7aa', color2: '#7dd3fc', angle: 180 }, layers: [
      A('cross', 760, 70, 400, 470, '#ffffff', '#fde68a', { anim: 'fade' }), A('lily', 160, 640, 300, 300), A('lily', 1460, 640, 300, 300), A('lily', 330, 760, 220, 220, '#fef3c7'), A('lily', 1370, 760, 220, 220, '#fef3c7'),
      CD(460, 560, 1000, 200, { font: 'Playfair Display', size: 150, weight: 700, align: 'center', color: '#7c2d12' }, { target: 'holiday', holiday: 'easter', show: 'days', after: 'He is risen!', anim: 'rise' }),
      L('text', 460, 760, 1000, 90, { font: 'Inter', size: 46, weight: 700, align: 'center', color: '#7c2d12', upper: true, spacing: 14 }, { text: 'Days until Easter', anim: 'fade', delay: 300 }),
      L('services', 560, 870, 800, 160, { font: 'Inter', size: 36, weight: 600, align: 'center', color: '#1e3a8a' }, { count: 2 })] }); } },
    { id: 'mothers', name: 'Mother’s Day', season: { holiday: 'mothers', before: 7, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#fdf2f8', color2: '#fce7f3', angle: 160 }, layers: [
      A('lily', 120, 120, 260, 260, '#f472b6', '#facc15'), A('lily', 1540, 120, 260, 260, '#c084fc', '#facc15'), A('lily', 220, 720, 220, 220, '#fb7185', '#fde047'), A('lily', 1480, 700, 240, 240, '#f472b6', '#fde047'),
      L('text', 360, 330, 1200, 260, { font: 'Playfair Display', size: 150, weight: 700, align: 'center', color: '#831843' }, { text: 'Happy Mother’s Day', anim: 'rise' }),
      L('text', 460, 620, 1000, 120, { font: 'Inter', size: 46, weight: 500, align: 'center', color: '#9d174d' }, { text: 'Thank you for all you do', anim: 'fade', delay: 300 })] }); } },
    { id: 'fathers', name: 'Father’s Day', season: { holiday: 'fathers', before: 7, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#0f172a', color2: '#1e3a8a', angle: 135 }, layers: [
      L('shape', 0, 820, 1920, 260, { bg: '#1d4ed8', bgOpacity: 35 }), A('star', 860, 140, 200, 200, '#fbbf24'),
      L('text', 260, 360, 1400, 200, { font: 'Oswald', size: 170, weight: 700, align: 'center', upper: true }, { text: 'Happy Father’s Day', anim: 'rise' }),
      L('text', 460, 600, 1000, 110, { font: 'Inter', size: 46, weight: 500, align: 'center', color: '#bfdbfe' }, { text: 'Thank you, Dad', anim: 'fade', delay: 300 })] }); } },
    { id: 'july4', name: 'Fourth of July', season: { holiday: 'july4', before: 7, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#1e3a8a', color2: '#0b1229', angle: 170 }, layers: [
      FX('stars', 70), A('firework', 120, 90, 320, 320, '#ef4444', '#ffffff'), A('firework', 1480, 90, 320, 320, '#ffffff', '#60a5fa'), A('flag', 660, 80, 600, 420, null, null, { anim: 'fade' }),
      L('text', 260, 520, 1400, 200, { font: 'Oswald', size: 150, weight: 700, align: 'center', upper: true }, { text: 'Happy Independence Day', anim: 'rise' }),
      L('text', 460, 760, 1000, 100, { font: 'Inter', size: 46, weight: 600, align: 'center', color: '#fca5a5', upper: true, spacing: 14 }, { text: 'July 4th', anim: 'fade', delay: 300 })] }); } },
    { id: 'memorial', name: 'Honoring those who served (Memorial / Veterans Day)', season: { holiday: 'veterans', before: 3, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#111827', color2: '#1f2937', angle: 160 }, layers: [
      A('flag', 210, 260, 640, 450), L('shape', 940, 300, 8, 480, { bg: '#b91c1c' }),
      L('text', 990, 300, 820, 300, { font: 'Oswald', size: 110, weight: 700, upper: true, valign: 'bottom', lineHeight: 105 }, { text: 'Honoring those who served', anim: 'left' }),
      L('text', 990, 620, 820, 160, { font: 'Inter', size: 44, weight: 500, valign: 'top', color: '#d1d5db' }, { text: 'With gratitude for their service and sacrifice', anim: 'left', delay: 200 })] }); } },
    { id: 'fall-festival', name: 'Fall Festival', season: { holiday: 'halloween', before: 21, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#7c2d12', color2: '#1c0a03', angle: 160 }, layers: [
      FX('leaves', 45), A('pumpkin', 160, 640, 380, 360), A('pumpkin', 470, 760, 260, 250, '#fb923c'), A('pumpkin', 1380, 660, 360, 340),
      L('text', 360, 150, 1200, 200, { font: 'Oswald', size: 170, weight: 700, align: 'center', upper: true, color: '#fdba74' }, { text: 'Fall Festival', anim: 'rise' }),
      CD(660, 360, 600, 260, { font: 'Oswald', size: 230, weight: 700, align: 'center' }, { target: 'holiday', holiday: 'halloween', show: 'days', after: 'Today!', anim: 'zoom', delay: 200 }),
      L('text', 560, 620, 800, 90, { font: 'Oswald', size: 60, weight: 500, align: 'center', upper: true, color: '#fed7aa' }, { text: 'Days to go', anim: 'fade', delay: 400 })] }); } },
    { id: 'thanksgiving', name: 'Thanksgiving', season: { holiday: 'thanksgiving', before: 10, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#fef3c7', color2: '#fed7aa', angle: 160 }, layers: [
      FX('leaves', 35), A('pumpkin', 1440, 640, 380, 360), A('leaf', 140, 120, 200, 260, '#b45309', '#78350f'), A('leaf', 300, 200, 160, 210, '#dc2626', '#7f1d1d'),
      L('text', 260, 320, 1400, 220, { font: 'Playfair Display', size: 190, weight: 700, align: 'center', color: '#7c2d12' }, { text: 'Give Thanks', anim: 'rise' }),
      L('text', 360, 580, 1200, 140, { font: 'Inter', size: 44, weight: 500, align: 'center', color: '#9a3412' }, { text: '“Give thanks to the Lord, for he is good; his love endures forever.” Psalm 107:1', anim: 'fade', delay: 300 })] }); } },
    { id: 'back-to-school', name: 'Back to school', make: function () { return T({ bg: { kind: 'gradient', color: '#1d4ed8', color2: '#0b1e5b', angle: 150 }, layers: [
      A('apple', 160, 600, 320, 360), A('pencil', 1420, 560, 380, 440),
      L('text', 360, 140, 1200, 160, { font: 'Montserrat', size: 120, weight: 800, align: 'center' }, { text: 'Welcome Back!', anim: 'rise' }),
      L('text', 460, 320, 1000, 80, { font: 'Montserrat', size: 46, weight: 700, align: 'center', color: '#bfdbfe', upper: true, spacing: 12 }, { text: 'First day of school in', anim: 'fade', delay: 200 }),
      CD(560, 410, 800, 330, { font: 'Montserrat', size: 300, weight: 800, align: 'center', color: '#facc15' }, { target: 'date', date: nextDate(8, 10, 8, 0), show: 'days', after: 'Have a great year!', anim: 'zoom', delay: 300 }),
      L('text', 560, 740, 800, 100, { font: 'Montserrat', size: 64, weight: 700, align: 'center' }, { text: 'Days', anim: 'fade', delay: 400 })] }); } },
    { id: 'summer-break', name: 'Summer break', make: function () { return T({ bg: { kind: 'gradient', color: '#38bdf8', color2: '#0ea5e9', angle: 180 }, layers: [
      L('shape', 0, 800, 1920, 280, { bg: '#fde68a' }), A('sun', 1460, 80, 360, 360),
      L('text', 160, 160, 1200, 160, { font: 'Montserrat', size: 120, weight: 800 }, { text: 'Summer break', anim: 'left' }),
      CD(160, 330, 700, 330, { font: 'Montserrat', size: 300, weight: 800, color: '#0c4a6e' }, { target: 'date', date: nextDate(5, 22, 15, 0), show: 'days', after: 'Have a great summer!', anim: 'zoom', delay: 200 }),
      L('text', 160, 660, 1000, 100, { font: 'Montserrat', size: 60, weight: 700, color: '#0c4a6e', upper: true, spacing: 10 }, { text: 'Days to go', anim: 'fade', delay: 300 })] }); } },
    { id: 'graduation', name: 'Graduation', make: function () { return T({ bg: { kind: 'gradient', color: '#111827', color2: '#312e81', angle: 150 }, layers: [
      FX('confetti', 70), A('cap', 760, 90, 400, 330),
      L('text', 260, 440, 1400, 170, { font: 'Playfair Display', size: 140, weight: 700, align: 'center' }, { text: 'Congratulations, Graduates!', anim: 'rise' }),
      CD(760, 650, 400, 180, { font: 'Montserrat', size: 160, weight: 800, align: 'center', color: '#facc15' }, { target: 'date', date: nextDate(5, 20, 18, 0), show: 'days', after: 'Today!', anim: 'zoom', delay: 300 }),
      L('text', 560, 840, 800, 90, { font: 'Montserrat', size: 48, weight: 700, align: 'center', upper: true, spacing: 12 }, { text: 'Days until graduation', anim: 'fade', delay: 400 })] }); } }
  ];
  holidayTemplates.forEach(function (t) { t.group = 'holiday'; });
  templates = templates.slice(0, templates.length - 1).concat(holidayTemplates, templates.slice(-1));   // (Blank last)

  // Themes: layouts around the slides (a Playlist area shows where they play), like zoned presentations
  var holidayThemes = [
    { id: 'christmas-theme', name: 'Christmas', season: { holiday: 'christmas', before: 40, after: 1 }, make: function () { return T({ bg: { kind: 'gradient', color: '#7f1d1d', color2: '#3f0d0d', angle: 160 }, layers: [
      L('zone', 560, 40, 1320, 742, { radius: 10, boxShadow: true }),
      A('star', 180, 40, 200, 200), L('text', 30, 250, 500, 110, { font: 'Playfair Display', size: 84, weight: 700, align: 'center' }, { text: 'Merry Christmas' }),
      CD(30, 380, 500, 300, { font: 'Playfair Display', size: 260, weight: 800, align: 'center', color: '#fde68a' }, { target: 'holiday', holiday: 'christmas', show: 'days', after: 'Today!' }),
      L('text', 30, 680, 500, 70, { font: 'Inter', size: 40, weight: 700, align: 'center', upper: true, spacing: 10 }, { text: 'Days to Christmas' }),
      A('holly', 60, 800, 200, 170), A('gift', 300, 800, 180, 180),
      L('weather', 560, 810, 1320, 130, { font: 'Inter', size: 40, weight: 700 }, { mode: 'forecast', count: 5, accent: '#fde68a' }),
      L('shape', 0, 970, 1920, 110, { bg: '#14532d' }),
      L('ticker', 0, 980, 1920, 90, { font: 'Inter', size: 40, weight: 600 }, { text: 'Christmas Eve candlelight service · Christmas Day worship · “For to us a child is born” Isaiah 9:6', speed: 100 }),
      FX('snow', 60)] }); } },
    { id: 'easter-theme', name: 'Easter / spring', season: { holiday: 'easter', before: 21, after: 1 }, make: function () { return T({ bg: { kind: 'gradient', color: '#fff7ed', color2: '#e0f2fe', angle: 160 }, layers: [
      L('zone', 40, 40, 1320, 742, { radius: 10, boxShadow: true }),
      A('cross', 1460, 50, 360, 400, '#f59e0b', '#fde68a'),
      CD(1390, 470, 500, 200, { font: 'Playfair Display', size: 150, weight: 700, align: 'center', color: '#7c2d12' }, { target: 'holiday', holiday: 'easter', show: 'days', after: 'He is risen!' }),
      L('text', 1390, 670, 500, 70, { font: 'Inter', size: 36, weight: 700, align: 'center', color: '#7c2d12', upper: true, spacing: 10 }, { text: 'Days until Easter' }),
      A('lily', 40, 820, 170, 170), A('lily', 1700, 820, 170, 170, '#fef3c7'),
      L('services', 240, 810, 1440, 200, { font: 'Inter', size: 40, weight: 700, color: '#1e3a8a', valign: 'middle' }, { count: 3 })] }); } },
    { id: 'fall-theme', name: 'Fall / Thanksgiving', season: { holiday: 'thanksgiving', before: 30, after: 0 }, make: function () { return T({ bg: { kind: 'gradient', color: '#78350f', color2: '#1c0a03', angle: 150 }, layers: [
      L('zone', 40, 40, 1320, 742, { radius: 10, boxShadow: true }),
      A('pumpkin', 1460, 40, 380, 360), L('text', 1390, 420, 500, 140, { font: 'Playfair Display', size: 90, weight: 700, align: 'center', color: '#fdba74' }, { text: 'Give Thanks' }),
      L('clock', 1390, 570, 500, 110, { font: 'Inter', size: 80, weight: 800, align: 'center' }, { format: 'ampm' }),
      L('clock', 1390, 680, 500, 60, { font: 'Inter', size: 34, weight: 500, align: 'center', color: '#fed7aa' }, { format: 'date' }),
      L('weather', 40, 820, 1840, 180, { font: 'Oswald', size: 48, weight: 600 }, { mode: 'forecast', count: 6, accent: '#fdba74' }),
      FX('leaves', 30)] }); } },
    { id: 'winter-theme', name: 'Winter (snow)', make: function () { return T({ bg: { kind: 'gradient', color: '#0c4a6e', color2: '#082f49', angle: 160 }, layers: [
      L('zone', 40, 40, 1320, 742, { radius: 10, boxShadow: true }),
      A('snowflake', 1500, 60, 300, 300), L('clock', 1390, 400, 500, 130, { font: 'Inter', size: 100, weight: 800, align: 'center' }, { format: 'ampm' }),
      L('clock', 1390, 530, 500, 70, { font: 'Inter', size: 38, weight: 500, align: 'center', color: '#bae6fd' }, { format: 'date' }),
      L('weather', 1390, 620, 500, 160, { font: 'Inter', size: 100, weight: 700, align: 'center' }, { mode: 'now', withText: true, accent: '#fde68a' }),
      L('services', 40, 810, 1840, 200, { font: 'Inter', size: 42, weight: 700 }, { count: 3 }),
      FX('snow', 70)] }); } }
  ];
  holidayThemes.forEach(function (t) { t.group = 'holiday'; });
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
  themeTemplates = themeTemplates.slice(0, -1).concat(holidayThemes, themeTemplates.slice(-1));

  window.SignageDesign = { W: W, H: H, FONTS: FONTS, KINDS: KINDS, render: render, fitInto: fitInto, templates: templates, themeTemplates: themeTemplates, newLayer: L, fmt: fmt, ART_NAMES: ART_NAMES, EFFECTS: EFFECTS, ART_COLORS: ART_COLORS };
})();

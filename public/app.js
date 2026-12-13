/* Worship Dashboard client. Kept to older JS syntax so smart-TV browsers can run it. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = { title: 'Worship Dashboard', warnSeconds: 60, showServiceCountdown: true, showMics: true,
             shureMap: {}, shureShowUnassigned: true, lowBatteryBars: 1,
             prodcomEnabled: false, prodcomOnDashboard: false, prodcomDashboardLines: 4, prodcomProductionLines: 60,
             splEnabled: false, splOnDashboard: false, views: {}, aliases: {} };
  var pp = null, ppRecv = 0, pco = null, live = { currentItemId: null }, shure = null, prodcom = null, spl = null, chat = null;
  var clockOffset = 0, lastTick = 0, build = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmt(sec) {
    if (sec == null || isNaN(sec)) return '--:--';
    var neg = sec < 0, s = Math.abs(Math.round(sec));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (neg ? '−' : '') + (h ? h + ':' + pad(m) + ':' + pad(x) : m + ':' + pad(x));
  }
  function fmtLen(sec) { return sec ? fmt(sec) : ''; }
  function now() { return Date.now() + clockOffset; }   // server-corrected time

  // ------------------------------------------------------------ timers
  function displaySeconds(t, recv) {
    if (t.seconds == null) return null;
    var running = t.state === 'running' || t.state === 'overrunning';
    if (!running) return t.seconds;
    // Keep ticking locally between updates so wifi hiccups don't freeze the clock
    var e = Math.min(Math.floor((performance.now() - (recv == null ? ppRecv : recv)) / 1000), 60);
    if (t.type === 'elapsed') return t.seconds + e;
    var v = t.seconds - e;
    return (!t.allowsOverrun && v < 0) ? 0 : v;
  }

  // The built-in service clock: counts down to each service, then up while it's on, then down to the next one.
  // A service ends at its end time in Planning Center; without one, after cfg.serviceLength minutes, but always at
  // least cfg.serviceLead minutes before the next service so that countdown shows. When Services Live runs this
  // plan, End of Service ends it there and then, and while Live is still going it keeps counting up (until the
  // next service starts).
  function serviceCountdownCard() {
    // Off everywhere when the top-level "showServiceCountdown" is false; otherwise each page can turn it off
    if (cfg.showServiceCountdown === false || !V().showServiceCountdown || !pco || !pco.serviceTimes) return null;
    var n = now(), len = (cfg.serviceLength || 75) * 60e3, lead = (cfg.serviceLead == null ? 15 : cfg.serviceLead) * 60e3;
    var S = pco.serviceTimes.map(function (t) { return { at: Date.parse(t.startsAt), end: t.endsAt ? Date.parse(t.endsAt) : NaN }; })
      .filter(function (x) { return !isNaN(x.at); }).sort(function (a, b) { return a.at - b.at; });
    var liveHere = !(typeof effPick === 'function' && effPick());   // Live is about the scheduled plan, not one picked by hand
    for (var i = 0; i < S.length; i++) {
      var s = S[i], nx = S[i + 1], end;
      if (!isNaN(s.end) && s.end > s.at) end = s.end;
      else { end = s.at + len; if (nx) end = Math.min(end, nx.at - lead); end = Math.max(end, s.at + 60e3); }
      if (liveHere && live && n >= s.at) {
        if (live.ended && live.endedAt && live.endedAt >= s.at - 30 * 60e3 && live.endedAt < end) end = live.endedAt;   // End of Service
        else if (live.currentItemId && n >= end) end = nx ? nx.at : n + 60e3;                                           // Live still running
      }
      if (n >= end) continue;                       // this one's over
      if (s.at - n > 12 * 3600e3) return null;      // the next service is too far off
      var d = new Date(s.at), hh = d.getHours() % 12 || 12, at = hh + ':' + pad(d.getMinutes());
      var diff = Math.round((s.at - n) / 1000);
      return diff > 0
        ? { name: 'Service \u00b7 ' + at, seconds: diff, state: 'running', type: 'countdown', native: true }
        : { name: at + ' Service in progress', seconds: -diff, state: 'running', type: 'elapsed', native: true };
    }
    return null;
  }

  var timersEl = $('timers'), timerSig = '';
  function renderTimers() {
    var list = [];
    if (pp && pp.connected) {
      var want = V().timers || [], src = pp.timers;
      if (want.length && want.indexOf('*') < 0) {        // this page's timers, in its order
        src = [];
        want.forEach(function (w) {
          pp.timers.forEach(function (t) { if (key(t.name) === key(w)) src.push(t); });
        });
      }
      for (var i = 0; i < src.length; i++) {
        var t = src[i];
        list.push({ name: t.name, seconds: displaySeconds(t), state: t.state, type: t.type,
                    stale: (t.state === 'running' || t.state === 'overrunning') && performance.now() - ppRecv > 2500 });
      }
      if (V().showVideoCountdown && pp.videoCountdown > 0) list.push({ name: 'Video Remaining', seconds: pp.videoCountdown, state: 'running', type: 'countdown' });
    }
    var svc = serviceCountdownCard();
    if (svc) list.push(svc);

    var sig = list.map(function (t) { return t.name; }).join('|') + (pp && pp.connected ? '' : '!');
    if (sig !== timerSig) {
      timerSig = sig;
      if (!list.length) {
        timersEl.innerHTML = '<div class="empty">' + (pp && !pp.connected
          ? 'Waiting for ProPresenter…' : 'No timers configured in ProPresenter') + '</div>';
        return;
      }
      timersEl.innerHTML = list.map(function (t) {
        return '<div class="timer"><div class="label"><span class="dot"></span><span>' + esc(t.name) +
               '</span></div><div class="value">--:--</div></div>';
      }).join('');
    }
    var cards = timersEl.querySelectorAll('.timer');
    for (var j = 0; j < list.length && j < cards.length; j++) {
      var tt = list[j], c = cards[j], s = tt.seconds;
      var cls = 'timer ' + (tt.state === 'overrunning' ? 'running' : tt.state || '');
      if (tt.type !== 'elapsed' && s != null && s < 0) cls += ' over';
      else if (tt.type !== 'elapsed' && s != null && s <= cfg.warnSeconds && tt.state === 'running' && !tt.native) cls += ' warn';
      if (tt.stale) cls += ' stale';
      if (tt.native) cls += ' native';
      if (c.className !== cls) c.className = cls;
      var v = c.lastChild, txt = fmt(s);
      if (v.textContent !== txt) v.textContent = txt;
    }
  }

  // ------------------------------------------------------------ main campus strip
  // At the other campuses: the main campus's clocks, NOW / NEXT and latest ProdCom line, already delayed by the server
  var mainOffAt = 0, mainPP = null, mainRecv = 0, mainLive = null, mainPco = null, mainPC = null, mainSt = null, mainSig = '';
  function mainVisible() { return !!(cfg.mainCampus && V().mainFeed && QS.main !== '0'); }
  function pickNames(list, want) {
    want = lowerList(want || []);
    if (!want.length) return [];
    if (want.indexOf('*') >= 0) return list;
    var out = [];
    want.forEach(function (w) { list.forEach(function (x) { if (key(x.name) === w) out.push(x); }); });
    return out;
  }
  // +/– to nudge this campus's delay live (pages with "mainDelayControls"; needs a mouse)
  var dbSig = '';
  function renderDelayButtons(st) {
    var on = !!V().mainDelayControls, el = $('mainDelayBtns');
    var sig = on + '|' + !!st.delayChanged;
    if (sig === dbSig) return;
    dbSig = sig;
    toggleClass(el, 'hidden', !on);
    if (!on) return;
    el.innerHTML = [['-30', '\u221230s'], ['-5', '\u22125s'], ['5', '+5s'], ['30', '+30s']].map(function (b) {
      return '<button type="button" data-d="' + b[0] + '">' + b[1] + '</button>';
    }).join('') + (st.delayChanged ? '<button type="button" data-reset="1" title="Back to the main campus setting">Reset</button>' : '');
  }
  // Needs the crew chat PIN when one is set: remembered on this screen (shared with the chat box and /chat)
  function nudgeDelay(body, asked) {
    body.pin = lsGet('pin', '');
    var x = new XMLHttpRequest();
    x.open('POST', '/api/main/delay');
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Dashboard-Main', '1');
    x.onload = function () {
      if (x.status !== 401) return;
      var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
      if (asked && j.error === 'Wrong PIN') { lsSet('pin', ''); alert('Wrong PIN. The delay wasn\u2019t changed.'); return; }
      var pin = window.prompt('Chat PIN (needed to change the delay):', '');
      if (!pin) return;
      lsSet('pin', pin);
      nudgeDelay(body, true);
    };
    x.send(JSON.stringify(body));
  }
  $('mainDelayBtns').addEventListener('click', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'BUTTON') return;
    nudgeDelay(t.getAttribute('data-reset') ? { reset: true } : { delta: Number(t.getAttribute('data-d')) });
  });
  function renderMain() {
    var row = $('mainRow');
    if (!mainVisible()) { toggleClass(row, 'hidden', true); return; }
    toggleClass(row, 'hidden', false);
    var st = mainSt || {}, name = st.name || (cfg.mainCampus && cfg.mainCampus.name) || 'Main campus';
    var ds = st.delaySeconds || 0;
    var delayTxt = ds < 60 ? ds + ' s delay' : Math.floor(ds / 60) + ':' + pad(ds % 60) + ' delay';
    var off = mainSt && !mainSt.connected;
    if (!off) mainOffAt = 0; else if (!mainOffAt) mainOffAt = Date.now();
    var longOff = off && Date.now() - mainOffAt > 30000;   // brief blips: the delayed feed keeps playing from what's buffered
    toggleClass(row, 'offline', !!longOff);
    $('mainName').textContent = name;
    $('mainDelay').textContent = longOff ? 'Feed offline' : off ? 'Reconnecting\u2026' : (mainSt && !mainSt.hasData ? 'Starting…' : (ds ? delayTxt : 'Live'));
    renderDelayButtons(st);
    // Timers
    var timers = mainPP && mainPP.connected ? pickNames(mainPP.timers || [], V().mainTimers) : [];
    var sig = timers.map(function (t) { return t.name; }).join('|');
    if (sig !== mainSig) {
      mainSig = sig;
      $('mainTimers').innerHTML = timers.map(function (t) { return '<div class="main-timer"><div class="label">' + esc(t.name) + '</div><div class="value">--:--</div></div>'; }).join('');
    }
    var cards = $('mainTimers').querySelectorAll('.main-timer');
    for (var i = 0; i < timers.length && i < cards.length; i++) {
      var t = timers[i], s = displaySeconds(t, mainRecv);
      var cls = 'main-timer ' + (t.state === 'overrunning' ? 'running' : t.state || '');
      if (t.type !== 'elapsed' && s != null && s < 0) cls += ' over';
      else if (t.type !== 'elapsed' && s != null && s <= cfg.warnSeconds && t.state === 'running') cls += ' warn';
      if (cards[i].className !== cls) cards[i].className = cls;
      var txt = fmt(s);
      if (cards[i].lastChild.textContent !== txt) cards[i].lastChild.textContent = txt;
    }
    // NOW / NEXT
    var nn = '';
    if (V().mainNowNext !== false && mainPco && mainPco.items) {
      var items = mainPco.items, cur = mainLive && mainLive.currentItemId, ci = -1, ni = -1, k;
      for (k = 0; k < items.length; k++) if (items[k].id === cur) ci = k;
      if (ci >= 0) for (k = ci + 1; k < items.length; k++) if (items[k].type !== 'header') { ni = k; break; }
      nn = ci >= 0 ? '<div class="n"><b>NOW</b>' + esc(items[ci].title) + '</div>' + (ni >= 0 ? '<div class="x"><b>NEXT</b>' + esc(items[ni].title) + '</div>' : '')
                   : '<div class="x">' + esc(name) + ' isn’t live in Services Live' + '</div>';
    }
    if ($('mainNowNext').innerHTML !== nn) $('mainNowNext').innerHTML = nn;
    toggleClass($('mainNowNext'), 'hidden', !nn);
    // Latest ProdCom line from the chosen channels
    var tx = '', want = lowerList(V().mainProdcomChannels || []);
    if (want.length && mainPC && mainPC.entries) {
      var chans = {};
      (mainPC.channels || []).forEach(function (c) { chans[c.id] = c.name; });
      var list = mainPC.entries.filter(function (e) { var n = e.channel || chans[e.channelId] || ''; return want.indexOf('*') >= 0 || want.indexOf(key(n)) >= 0; });
      var last = list[list.length - 1];
      if (last) tx = '<span><i>' + esc(last.channel || chans[last.channelId] || '') + '</i>' + esc(last.translated || last.text) + '</span>';
    }
    if ($('mainTx').innerHTML !== tx) $('mainTx').innerHTML = tx;
    toggleClass($('mainTx'), 'hidden', !tx);
  }

  // ------------------------------------------------------------ clock
  function renderClock() {
    var d = new Date(now());
    var h = d.getHours(), ap = h >= 12 ? 'PM' : 'AM';
    $('clock').innerHTML = (h % 12 || 12) + ':' + pad(d.getMinutes()) + '<small>:' + pad(d.getSeconds()) + ' ' + ap + '</small>';
    $('date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  }

  // ------------------------------------------------------------ order of service
  function renderItems() {
    var el = $('items');
    if (!pco || !pco.items) { el.innerHTML = '<li class="empty-note">' + esc(pco && pco.error || 'Loading plan…') + '</li>'; return; }
    if (!pco.items.length) { el.innerHTML = '<li class="empty-note">This plan has no items yet</li>'; return; }
    var cur = live.currentItemId, curIdx = -1, nextIdx = -1, i;
    for (i = 0; i < pco.items.length; i++) if (pco.items[i].id === cur) curIdx = i;
    if (curIdx >= 0) for (i = curIdx + 1; i < pco.items.length; i++) if (pco.items[i].type !== 'header') { nextIdx = i; break; }
    $('liveBadge').className = curIdx >= 0 ? 'badge' : 'badge hidden';
    var fb = $('followBadge');
    if (pco.followMain && cfg.mainCampus) { fb.textContent = 'FOLLOWING ' + String(cfg.mainCampus.name).toUpperCase(); fb.className = 'badge follow'; }
    else fb.className = 'badge follow hidden';

    el.innerHTML = pco.items.map(function (it, idx) {
      if (it.type === 'header') return '<li class="header"><span class="t">' + esc(it.title) + '</span></li>';
      var cls = [];
      if (it.position === 'pre' || it.position === 'post') cls.push('prepost');
      if (curIdx >= 0 && idx < curIdx) cls.push('done');
      if (idx === curIdx) cls.push('current');
      if (idx === nextIdx) cls.push('next');
      var tag = idx === curIdx ? '<span class="tag">NOW</span>' : idx === nextIdx ? '<span class="tag">NEXT</span>' : '';
      // Item details this page shows (Settings → Pages → Order of service → Item details)
      var D = V().orderDetails || ['description', 'key', 'length'], has = function (k) { return D.indexOf(k) >= 0; };
      var meta = [];
      if (has('arrangement') && it.arrangement) meta.push(esc(it.arrangement));
      if (has('bpm') && it.bpm) meta.push('<b>' + esc(it.bpm) + '</b> BPM');
      if (has('meter') && it.meter) meta.push(esc(it.meter));
      var credits = [];
      if (has('author') && it.author) credits.push(esc(it.author));
      if (has('ccli') && it.ccli) credits.push('CCLI ' + esc(it.ccli));
      return '<li class="' + cls.join(' ') + '"><span class="t">' + tag + esc(it.title) +
        (has('description') && it.description ? '<span class="d">' + esc(it.description) + '</span>' : '') +
        (meta.length ? '<span class="m">' + meta.join(' \u00b7 ') + '</span>' : '') +
        (has('sequence') && it.sequence ? '<span class="sq">' + esc(it.sequence) + '</span>' : '') +
        (credits.length ? '<span class="cr">' + credits.join(' \u00b7 ') + '</span>' : '') + '</span>' +
        '<span>' + (has('key') && it.key ? '<span class="k">' + esc(it.key) + '</span>' : '') + '</span>' +
        '<span class="len">' + (has('length') ? fmtLen(it.length) : '') + '</span>' + renderItemNotes(pageNotes(it.notes)) + '</li>';
    }).join('');

    // Live: keep the live item in view (about a third of the way down).
    // Not live: leave the position alone so the auto-scroll keeps going through the full plan.
    var wrap = $('itemsWrap'), curEl = el.querySelector('.current');
    itemsLive = !!curEl;
    toggleClass(wrap, 'manual', !itemsLive && orderScroll() === 'manual');
    // Continuous scroll: show the list twice in a row (only when it doesn't fit), so the top comes back around
    if (!itemsLive && orderScroll() === 'loop' && wrap.scrollHeight > wrap.clientHeight + 2) {
      var first = el.innerHTML;
      el.innerHTML = first + '<li class="loop-gap loop-start" aria-hidden="true"></li>' + first.replace(/<li /g, '<li aria-hidden="true" ');
      // .loop-start marks where the second copy begins (after a gap, so the end and the top don't run together)
    }
    if (curEl) wrap.scrollTop = Math.max(0, curEl.offsetTop - wrap.clientHeight / 3);
  }
  var itemsLive = false;

  // This page's item notes: its categories, in its order ([] = all categories)
  function pageNotes(notes) {
    var v = V();
    if (!v.itemNotes || !notes) return [];
    var cats = lowerList(v.itemNoteCategories);
    if (!cats.length || cats.indexOf('*') >= 0) return notes;
    return notes.filter(function (n) { return cats.indexOf(key(n.category)) >= 0; })
      .sort(function (a, b) { return cats.indexOf(key(a.category)) - cats.indexOf(key(b.category)); });
  }
  // Names are compared loosely: capital letters, spaces and punctuation don't matter ("Vocals " = "vocals")
  function key(x) { var s = String(x == null ? '' : x).trim(); return s === '*' ? '*' : s.toLowerCase().replace(/[\s\-_.,:;'"\u2019()\/&]+/g, ''); }
  function lowerList(l) { return (l || []).map(key); }

  // Item notes from Planning Center; nothing is shown for items without notes
  function renderItemNotes(notes) {
    if (!notes || !notes.length) return '';
    return '<div class="notes">' + notes.map(function (n) {
      return '<div class="note">' + (n.category ? '<span class="cat">' + esc(n.category) + '</span>' : '') +
             '<span class="txt">' + esc(n.content) + '</span></div>';
    }).join('') + '</div>';
  }

  // ------------------------------------------------------------ team + mics
  function renderTeams() {
    var el = $('teams'), v = V();
    var want = lowerList(v.teams), all = !want.length || want.indexOf('*') >= 0;
    var teams = pco && pco.teams && pco.teams.filter(function (t) {
      var n = key(t.name);
      return all ? n !== key(pco.hideTeam) : want.indexOf(n) >= 0;
    });
    if (teams && !all) teams.sort(function (a, b) { return want.indexOf(key(a.name)) - want.indexOf(key(b.name)); });
    var th = document.querySelector('.panel.team h2');
    var ttl = v.teamTitle || (!all && v.teams.length === 1 ? v.teams[0] + ' Team' : 'Scheduled');
    if (th && th.textContent !== ttl) th.textContent = ttl;
    renderCamNotes();
    toggleClass($('teamsWrap'), 'manual', scrollModeOf('teamScroll') === 'manual');
    if (!teams) { el.innerHTML = ''; return; }
    if (!teams.length) { el.innerHTML = '<div class="empty-note">No one scheduled yet' + (all ? '' : ' on ' + esc(v.teams.join(', '))) + '</div>'; return; }
    prepScroll($('teamsWrap'), el, teams.map(function (t) {
      return '<div class="team-block"><h3>' + esc(t.name) + '</h3>' + t.members.map(function (m) {
        return '<div class="row"><span class="pos">' + esc(m.position) + '</span><span class="who' +
          (m.status === 'U' ? ' unconfirmed' : '') + '">' + esc(m.name) + '</span></div>';
      }).join('') + '</div>';
    }).join(''), scrollModeOf('teamScroll'));
  }

  // This page's plan notes (e.g. Cameras on the video page), above the team. Hidden when the plan has none.
  function pagePlanNotes() {
    var cats = lowerList(V().planNoteCategories), all = cats.indexOf('*') >= 0;
    if (!cats.length || !pco || !pco.planNotes) return [];
    var mic = key(cfg.micNoteCategory);
    return pco.planNotes.filter(function (n) {
      var c = key(n.category);
      // "all" leaves out the Mic Assignments note, which already has its own panel
      return all ? !(mic && c === mic) : cats.indexOf(c) >= 0;
    }).sort(function (a, b) {
      return all ? 0 : cats.indexOf(key(a.category)) - cats.indexOf(key(b.category));
    });
  }
  function renderCamNotes() {
    var notes = pagePlanNotes();
    var h = document.querySelector('.panel.camnotes h2');
    if (h && h.textContent !== (V().planNotesTitle || 'Plan Notes')) h.textContent = V().planNotesTitle || 'Plan Notes';
    applyLayout();
    var showCat = notes.some(function (n) { return n.category !== notes[0].category; });
    var html = notes.map(function (n) {
      return '<div class="cam-note">' + (showCat ? '<div class="cam-cat">' + esc(n.category) + '</div>' : '') +
             '<div class="cam-text">' + esc(n.content) + '</div></div>';
    }).join('');
    var mode = scrollModeOf('notesScroll');
    if (camSig !== mode + html) { camSig = mode + html; prepScroll($('camWrap'), $('camNotes'), html, mode); }
  }
  var camSig = '';

  // Scrolling for the team and plan notes boxes: "bounce" (down and back), "loop" (continuous) or "manual"
  function scrollModeOf(k) { var m = V()[k]; return m === 'loop' || m === 'manual' ? m : 'bounce'; }
  // Draw a box's content: by hand, it scrolls with the mouse; continuously, its content is shown twice in a
  // row (only if it doesn't fit) so the top comes around again
  function prepScroll(wrap, el, html, mode) {
    toggleClass(wrap, 'manual', mode === 'manual');
    el.innerHTML = html;
    if (mode === 'loop' && wrap.scrollHeight > wrap.clientHeight + 2)
      el.innerHTML = html + '<div class="loop-gap loop-start" aria-hidden="true"></div><div aria-hidden="true">' + html + '</div>';
  }

  function renderMics() {
    applyLayout();
    var el = $('mics');
    var mics = (pco && pco.mics) || [];
    var chans = (shure && shure.channels) || [];
    var used = {}, html = '';

    if (!mics.length) html += '<div class="empty-note">' + (pco ? 'No mic assignments in this plan' : '') + '</div>';
    html += mics.map(function (m) {
      var label = m.label, name = m.name, c = shureFor(label, used);
      // A line with just a mic's name ("Mic 2"): it's that receiver, with no one on it yet
      if (!c && !label && (c = shureFor(name, used))) { label = name; name = ''; }
      if (c) used[c.id] = true;
      return micRow(label, name, c, false, !name);
    }).join('');

    var rest = chans.filter(function (c) { return !used[c.id]; });
    if (cfg.shureShowUnassigned && rest.length) {
      html += '<h3 class="mic-sub">Other wireless</h3>' + rest.map(function (c) {
        return micRow(c.name, c.txOn ? 'Not assigned' : '', c, true);
      }).join('');
    }
    if (shure && shure.receivers) {
      var down = shure.receivers.filter(function (r) { return !r.connected; });
      if (down.length) html += '<div class="mic-warn">Can\u2019t reach receiver ' + down.map(function (r) { return esc(r.host); }).join(', ') + '</div>';
    }
    el.innerHTML = html;
  }

  // ------------------------------------------------------------ Shure battery + RF
  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function shureFor(label, used) {
    if (!shure || !shure.channels || !label) return null;
    var map = cfg.shureMap || {}, want = null, k;
    for (k in map) if (norm(k) === norm(label)) want = String(map[k]);
    for (var i = 0; i < shure.channels.length; i++) {
      var c = shure.channels[i];
      if (used[c.id]) continue;
      if (want ? (c.id === want || norm(c.name) === norm(want)) : norm(c.name) === norm(label)) return c;
    }
    return null;
  }
  function fmtRun(min) {
    if (min == null) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return h ? h + 'h ' + pad(m) + 'm' : m + 'm';
  }
  function micRow(label, name, c, unassigned, noName) {
    var cls = 'mic' + (unassigned ? ' unassigned' : '') + (noName ? ' noname' : ''), meters = '';
    if (noName) name = 'Unassigned';
    if (c) {
      if (!c.online) meters = '<span class="txoff">NO RX</span>';
      else if (!c.txOn) { meters = '<span class="txoff">OFF</span>'; cls += ' off'; }
      else {
        var bars = '', b = c.battBars, lvl = b == null ? '' : b <= cfg.lowBatteryBars ? ' low' : b <= 2 ? ' mid' : ' good';
        if (b != null && b <= cfg.lowBatteryBars) cls += ' lowbatt';
        for (var i = 1; i <= 5; i++) bars += '<i' + (b != null && i <= b ? ' class="on"' : '') + '></i>';
        var rf = '';
        for (var j = 1; j <= 5; j++) rf += '<i' + (j <= c.rfBars ? ' class="on"' : '') + '></i>';
        var run = c.battMinutes != null ? fmtRun(c.battMinutes) : c.battCharge != null ? c.battCharge + '%' : '';
        meters = '<span class="rf' + (c.rfBars <= 1 ? ' weak' : '') + '">' + rf + '</span>' +
                 '<span class="batt' + lvl + '">' + bars + '</span>' +
                 (run ? '<span class="run">' + esc(run) + '</span>' : '');
      }
    }
    return '<div class="' + cls + '">' + (label ? '<span class="ch">' + esc(label) + '</span>' : '') +
           '<span class="mic-body"><span class="nm">' + esc(name) + '</span>' +
           (meters ? '<span class="meters">' + meters + '</span>' : '') + '</span></div>';
  }

  // Slowly scroll panels whose content is taller than the screen, pausing at each end.
  // opts.enabled(): return false to stop scrolling (e.g. while following the live item)
  // opts.upSpeed: how much faster to scroll back to the top
  // opts.speed(): optional { step: pixels per 40 ms, top / bottom: pauses in 40 ms ticks }
  // mode (optional): "bounce" (down, then back to the top), "loop" (keeps going; the list is shown twice in
  // a row, so the top comes around again), "manual" (no automatic scrolling)
  function autoScroll(wrap, opts) {
    opts = opts || {};
    var dir = 1, pause = 200, pos = 0, wasEnabled = true;
    setInterval(function () {
      var sp = (opts.speed && opts.speed()) || SPEEDS.normal;
      if (pause > sp.top) pause = sp.top;                       // the speed was just changed to a shorter pause
      var enabled = !opts.enabled || opts.enabled();
      var mode = opts.mode ? opts.mode() : 'bounce';
      if (!enabled || mode === 'manual') { wasEnabled = false; return; }
      if (!wasEnabled) { wasEnabled = true; pos = wrap.scrollTop; dir = 1; pause = 100; }
      var max = wrap.scrollHeight - wrap.clientHeight;
      if (max <= 2) { pos = 0; wrap.scrollTop = 0; return; }
      if (pause > 0) { pause--; return; }
      if (mode === 'loop') {
        var start = wrap.querySelector('.loop-start');
        if (start) {
          if (Math.abs(wrap.scrollTop - pos) > 4) pos = wrap.scrollTop;
          pos += sp.step;
          var len = start.offsetTop - wrap.firstElementChild.offsetTop;
          if (len > 0 && pos >= len) pos -= len;              // the copy has reached the top: jump back, seamlessly
          wrap.scrollTop = pos;
          return;
        }
      }
      // Track position as a fraction: some TV browsers ignore 1px scroll steps
      if (Math.abs(wrap.scrollTop - pos) > 4) pos = wrap.scrollTop;
      pos += dir > 0 ? sp.step : -(opts.upSpeed || 1) * Math.max(1, sp.step);
      if (pos >= max) { pos = max; dir = -1; pause = sp.bottom; }
      else if (pos <= 0) { pos = 0; dir = 1; pause = sp.top; }
      wrap.scrollTop = pos;
    }, 40);
  }

  // ------------------------------------------------------------ header + status
  // ------------------------------------------------------------ views + ProdCom transcript
  // /production (or ?view=production) is the production-booth layout.
  // ?transcript=1 / ?transcript=0 turns the transcript on/off for one TV, overriding config.json.
  var QS = {};
  location.search.replace(/^\?/, '').split('&').forEach(function (p) {
    if (!p) return;
    var kv = p.split('=');
    QS[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
  });
  // Which page this TV is showing: /sound, /media, /lighting, /video, /producer ... ; "/" is the worship dashboard
  var PATH = location.pathname.replace(/\/+$/, '').replace(/^\//, '').toLowerCase();
  var VIEW = QS.view ? String(QS.view).toLowerCase() : (PATH || 'worship');
  // Until /api/config arrives, behave like the worship dashboard
  var FALLBACK_VIEW = { title: '', showOrder: true, itemNotes: true, itemNoteCategories: [], showTeam: true, teams: [],
    planNoteCategories: [], showMics: true, transcript: false, transcriptChannels: [], spl: false, timers: [],
    showVideoCountdown: true, showServiceCountdown: true, showStageMessage: true, showPlanTimes: true };
  // ?popout=controls / ?popout=cues: just this page's Controls or Cues, filling a window of their own (their ↗ buttons)
  var POPOUT = QS.popout === 'controls' || QS.popout === 'cues' ? QS.popout : null, popCache = { base: null, v: null };
  function V() {
    var name = (cfg.aliases && cfg.aliases[VIEW]) || VIEW;
    var base = (cfg.views && (cfg.views[name] || cfg.views.worship)) || FALLBACK_VIEW;
    if (!POPOUT) return base;
    if (popCache.base !== base) {
      var v = {}; for (var k in base) v[k] = base[k];
      v.layout = [{ panels: [POPOUT], width: 1, row: 1 }]; v.layoutRows = [1, 1, 1];
      v.transcript = false; v.chat = false; v.spl = false; v.mainFeed = false; v.commsStation = ''; v.commsMode = '';
      popCache = { base: base, v: v };
    }
    return popCache.v;
  }
  if (POPOUT) document.documentElement.className += ' popout';

  // Mobile friendly (Settings → Pages): on a screen narrower than 900 px, one column that scrolls like a web page
  var mobileMq = window.matchMedia ? window.matchMedia('(max-width: 900px)') : null;
  function applyMobile() {
    var on = QS.mobile === '1' || (QS.mobile !== '0' && !!(cfg.views && V().mobile) && !!(mobileMq && mobileMq.matches));
    var was = / mobile( |$)/.test(' ' + document.documentElement.className + ' ');
    if (on === was) return;
    toggleClass(document.documentElement, 'mobile', on);
    layoutSig = ''; applyLayout();
  }
  if (mobileMq) { if (mobileMq.addEventListener) mobileMq.addEventListener('change', applyMobile); else if (mobileMq.addListener) mobileMq.addListener(applyMobile); }

  function toggleClass(el, cls, on) {
    if (!el) return;
    var list = (' ' + el.className + ' ').replace(' ' + cls + ' ', ' ');
    el.className = (on ? list + cls : list).replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }
  // Transcript: false, "strip" (along the bottom) or "panel" (big left column). ?transcript=1/0 overrides for one TV.
  // Custom page layout (Settings → Pages → Layout): columns of panels, left to right
  function customLayout() { var l = V().layout; return l && l.length ? l : onlyDocked(); }
  // Automatic layout with nothing on but Comms and/or Controls: they fill the page as panels (instead of the
  // order of service, which used to be shown when a page had nothing else)
  function onlyDocked() {
    var v = V();
    if (v.showOrder !== false || v.showTeam !== false || (cfg.showMics && v.showMics) || v.transcript === 'panel' || v.chat === 'panel' || pagePlanNotes().length) return null;
    var ps = [];
    if (cfg.intercomEnabled && v.commsStation && v.commsMode !== 'background') ps.push('comms');
    if (cfg.controlsEnabled && v.controls) ps.push('controls');
    if (cfg.controlsEnabled && v.cues) ps.push('cues');
    return ps.length ? ps.map(function (p) { return { panels: [p], width: 1, row: 1 }; }) : null;
  }
  function inLayout(name) {
    var l = customLayout(); if (!l) return false;
    for (var i = 0; i < l.length; i++) if ((l[i].panels || []).indexOf(name) >= 0) return true;
    return false;
  }
  window.__dashInLayout = inLayout;   // for the Comms and Controls scripts
  function txMode() {
    if (!cfg.prodcomEnabled || QS.transcript === '0') return false;
    if (customLayout()) return inLayout('transcript') ? 'panel' : (V().transcript === 'strip' ? 'strip' : false);
    if (QS.transcript === '1') return V().transcript || 'strip';
    return V().transcript || false;
  }
  function txVisible() { return !!txMode(); }
  // SPL boxes: per page; ?spl=1 / ?spl=0 overrides for one TV
  function splVisible() {
    if (!cfg.splEnabled || QS.spl === '0') return false;
    return QS.spl === '1' || !!V().spl;
  }

  // Lay out the panels this page uses: [transcript panel] [order of service] [plan notes over team] [mics],
  // with an optional transcript strip across the bottom
  var layoutSig = '';
  var PANEL_SEL = { order: '.panel.oos', notes: '#camPanel', team: '.panel.team', mics: '#micPanel', transcript: '#txPanel',
                    chat: '#chatPanel', comms: '#commsPanel', controls: '#ctlPanel', cues: '#cuePanel' };
  function applyCustomLayout() {
    var v = V(), cols = customLayout(), mode = txMode(), cmode = chatMode(), hasNotes = pagePlanNotes().length > 0;
    var show = function (n) {
      if (n === 'notes') return hasNotes;
      if (n === 'mics') return !!cfg.showMics;
      if (n === 'transcript') return mode === 'panel';
      if (n === 'chat') return cmode === 'panel';
      if (n === 'comms') return !!(cfg.intercomEnabled && v.commsStation && v.commsMode !== 'background');
      if (n === 'controls') return !!cfg.controlsEnabled && !!v.controls;
      if (n === 'cues') return !!cfg.controlsEnabled && !!v.cues;
      return !!PANEL_SEL[n];
    };
    // Rows top to bottom (each column says which row it's in), each with its own columns left to right
    var heights = v.layoutRows || [1, 1, 1], byRow = {};
    for (var i = 0; i < cols.length; i++) {
      var ps = (cols[i].panels || []).filter(show);
      var r = Math.max(1, Math.min(3, parseInt(cols[i].row, 10) || 1));
      if (ps.length) (byRow[r] = byRow[r] || []).push({ width: Number(cols[i].width) || 1, panels: ps });
    }
    var rows = [];
    for (var rn = 1; rn <= 3; rn++) if (byRow[rn]) rows.push({ height: Number(heights[rn - 1]) || 1, cols: byRow[rn] });
    if (!rows.length) rows.push({ height: 1, cols: [{ width: 1, panels: ['order'] }] });
    var sig = 'custom|' + JSON.stringify(rows) + '|' + mode + '|' + cmode + '|' + splVisible() + '|' + v.chatLines + '|' + cfg.prodcomDashboardLines;
    if (sig === layoutSig) return;
    layoutSig = sig;
    var grid = document.querySelector('.grid');
    // put every panel back in the grid, hidden, then build this page's rows and columns
    var old = grid.querySelectorAll('.col-stack');
    for (var k = 0; k < old.length; k++) { while (old[k].firstChild) grid.appendChild(old[k].firstChild); old[k].parentNode.removeChild(old[k]); }
    var oldRows = grid.querySelectorAll('.lay-row');
    for (var q = 0; q < oldRows.length; q++) oldRows[q].parentNode.removeChild(oldRows[q]);
    for (var n in PANEL_SEL) { var el = document.querySelector(PANEL_SEL[n]); if (el) { toggleClass(el, 'hidden', true); el.style.gridColumn = ''; el.style.gridRow = ''; } }
    var strips = [];
    if (mode === 'strip') strips.push($('txPanel'));
    if (cmode === 'strip') strips.push($('chatPanel'));
    grid.style.gridTemplateColumns = 'minmax(0, 1fr)';
    grid.style.gridTemplateRows = rows.map(function (r) { return 'minmax(0, ' + r.height + 'fr)'; }).join(' ') + strips.map(function () { return ' auto'; }).join('');
    rows.forEach(function (r, ri) {
      // A row whose columns don't fit (a small screen) scrolls left and right
      var band = document.createElement('div');
      band.className = 'lay-row'; band.style.gridColumn = '1'; band.style.gridRow = String(ri + 1);
      band.style.gridTemplateColumns = r.cols.map(function (c) { return 'minmax(var(--col-min), ' + c.width + 'fr)'; }).join(' ');
      r.cols.forEach(function (c, i) {
        var st = document.createElement('div');
        st.className = 'col-stack'; st.style.gridColumn = String(i + 1); st.style.gridRow = '1';
        c.panels.forEach(function (p) { var el = document.querySelector(PANEL_SEL[p]); if (el) { toggleClass(el, 'hidden', false); st.appendChild(el); } });
        band.appendChild(st);
      });
      grid.appendChild(band);
    });
    strips.forEach(function (el, i) { el.style.gridColumn = '1 / -1'; el.style.gridRow = String(rows.length + 1 + i); toggleClass(el, 'hidden', false); });
    toggleClass($('camPanel'), 'alone', false);
    toggleClass(document.body, 'chat-strip', cmode === 'strip');
    toggleClass(document.body, 'chat-panel', cmode === 'panel');
    document.documentElement.style.setProperty('--chat-lines', v.chatLines || 3);
    toggleClass(document.body, 'tx-strip', mode === 'strip');
    toggleClass(document.body, 'tx-panel', mode === 'panel');
    toggleClass($('splRow'), 'hidden', !splVisible());
    toggleClass(document.body, 'with-spl', splVisible());
    document.documentElement.style.setProperty('--tx-lines', v.transcriptLines || cfg.prodcomDashboardLines || 4);
    try { document.dispatchEvent(new CustomEvent('dash:layout')); } catch (e) { /* old browser */ }
  }
  function applyLayout() {
    if (customLayout()) return applyCustomLayout();
    var v = V(), mode = txMode(), cmode = chatMode();
    var showOrder = v.showOrder !== false, showTeam = v.showTeam !== false;
    var showNotes = pagePlanNotes().length > 0, showMics = cfg.showMics && v.showMics;
    // (a page with everything turned off stays empty; with only Comms / Controls on, onlyDocked() lays them out)
    var sig = [VIEW, mode, cmode, showOrder, showTeam, showNotes, showMics, splVisible(), cfg.prodcomDashboardLines, v.chatLines].join('|');
    if (sig === layoutSig) return;
    layoutSig = sig;

    var grid = document.querySelector('.grid');
    // Coming from a custom (or Comms-only) layout: panels back into the grid, its rows gone, Comms / Controls hidden
    var olds = grid.querySelectorAll('.col-stack');
    for (var q = 0; q < olds.length; q++) { while (olds[q].firstChild) grid.appendChild(olds[q].firstChild); olds[q].parentNode.removeChild(olds[q]); }
    var oldRows = grid.querySelectorAll('.lay-row');
    for (q = 0; q < oldRows.length; q++) oldRows[q].parentNode.removeChild(oldRows[q]);
    toggleClass($('commsPanel'), 'hidden', true); toggleClass($('ctlPanel'), 'hidden', true); toggleClass($('cuePanel'), 'hidden', true);
    var P = { tx: $('txPanel'), oos: document.querySelector('.panel.oos'), notes: $('camPanel'),
              team: document.querySelector('.panel.team'), mics: $('micPanel'), chat: $('chatPanel') };
    var cols = [], stacked = showNotes && showTeam;
    if (mode === 'panel') cols.push(['tx', '1.7fr']);
    if (showOrder) cols.push(['oos', '1.4fr']);
    if (showNotes || showTeam) cols.push(['side', '1fr']);
    if (cmode === 'panel') cols.push(['chat', '0.95fr']);
    if (showMics) cols.push(['mics', '0.9fr']);
    var mainRows = stacked ? 2 : 1;
    var strips = [];
    if (mode === 'strip') strips.push('tx');
    if (cmode === 'strip') strips.push('chat');
    grid.style.gridTemplateColumns = cols.map(function (c) { return c[1]; }).join(' ');
    grid.style.gridTemplateRows = (stacked ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)') + strips.map(function () { return ' auto'; }).join('');
    var place = function (el, col, row, rowSpan) {
      el.style.gridColumn = col;
      el.style.gridRow = row + (rowSpan > 1 ? ' / span ' + rowSpan : '');
      toggleClass(el, 'hidden', false);
    };
    for (var k in P) toggleClass(P[k], 'hidden', true);
    cols.forEach(function (c, i) {
      var col = String(i + 1);
      if (c[0] === 'side') {
        if (showNotes) place(P.notes, col, '1', stacked ? 1 : mainRows);
        if (showTeam) place(P.team, col, stacked ? '2' : '1', 1);
      } else place(P[c[0]], col, '1', mainRows);
    });
    toggleClass(P.notes, 'alone', showNotes && !showTeam);
    strips.forEach(function (s, i) { P[s].style.gridColumn = '1 / -1'; P[s].style.gridRow = String(mainRows + 1 + i); toggleClass(P[s], 'hidden', false); });
    toggleClass(document.body, 'chat-strip', cmode === 'strip');
    toggleClass(document.body, 'chat-panel', cmode === 'panel');
    document.documentElement.style.setProperty('--chat-lines', v.chatLines || 3);
    toggleClass(document.body, 'tx-strip', mode === 'strip');
    toggleClass(document.body, 'tx-panel', mode === 'panel');
    toggleClass($('splRow'), 'hidden', !splVisible());
    toggleClass(document.body, 'with-spl', splVisible());
    document.documentElement.style.setProperty('--tx-lines', v.transcriptLines || cfg.prodcomDashboardLines || 4);
    try { document.dispatchEvent(new CustomEvent('dash:layout')); } catch (e) { /* old browser */ }
  }

  function safeColor(c) { return /^#[0-9a-fA-F]{3,8}$/.test(c || '') ? c : null; }
  function hhmmss(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var h = d.getHours() % 12 || 12;
    return h + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  // Escape text, then color any ProdCom highlight keywords inside it
  function highlight(text, channelId) {
    var kws = ((prodcom && prodcom.highlights) || []).filter(function (k) { return !k.channelId || k.channelId === channelId; });
    if (!kws.length || !window.keywordMatch) return esc(text);
    // whole words ("sound" isn't in "sounds"); "sound*" for words starting with sound (keyword-match.js)
    var out = '', at = 0;
    window.keywordMatch.find(text, kws.map(function (k) { return k.text; })).forEach(function (m) {
      var c = safeColor(kws[m.index].color);
      out += esc(text.slice(at, m.start)) + '<mark' + (c ? ' style="color:' + c + ';border-color:' + c + '"' : '') + '>' + esc(text.slice(m.start, m.end)) + '</mark>';
      at = m.end;
    });
    return out + esc(text.slice(at));
  }

  var txSig = '';
  function renderTranscript() {
    applyLayout();
    if (!txVisible()) return;
    var st = $('txState');
    if (!prodcom) { st.textContent = ''; $('tx').innerHTML = '<div class="empty-note">Waiting for the transcript…</div>'; return; }
    st.className = 'tx-state ' + (prodcom.connected ? 'ok' : 'bad');
    st.textContent = prodcom.connected ? 'LIVE' : 'NOT CONNECTED';
    var colors = {};
    (prodcom.channels || []).forEach(function (c) { colors[c.id] = safeColor(c.color); });
    var v = V(), chans = lowerList(v.transcriptChannels), allCh = !chans.length || chans.indexOf('*') >= 0;
    var limit = v.transcriptLines || (txMode() === 'panel' ? (cfg.prodcomProductionLines || 60) : (cfg.prodcomDashboardLines || 4));
    var list = (prodcom.entries || []).filter(function (e) {
      return allCh || chans.indexOf(key(e.channel)) >= 0 || chans.indexOf(key(e.channelId)) >= 0;
    }).slice(-limit);
    var html = list.length ? list.map(function (e) {
      var c = colors[e.channelId];
      var tag = e.source === 'typed' ? '<span class="tx-src">typed</span>' : e.source === 'automation' ? '<span class="tx-src">auto</span>' : '';
      return '<div class="tx-line' + (e.inProgress ? ' live' : '') + '">' +
        '<span class="tx-time">' + hhmmss(e.date) + '</span>' +
        '<span class="tx-ch"' + (c ? ' style="color:' + c + ';border-color:' + c + '"' : '') + '>' + esc(e.channel || '—') + '</span>' +
        '<span class="tx-text">' + (e.speaker ? '<span class="tx-who">' + esc(e.speaker) + ':</span> ' : '') + tag + highlight(e.text, e.channelId) +
        (e.translated ? '<span class="tx-tr">' + esc(e.translated) + '</span>' : '') + '</span></div>';
    }).join('') : '<div class="empty-note">' + (prodcom.connected ? 'No transcript yet' : esc(prodcom.error || 'The transcript isn\u2019t connected')) + '</div>';
    if (html === txSig) return;
    txSig = html;
    $('tx').innerHTML = html;
    var wrap = $('txWrap');
    wrap.scrollTop = wrap.scrollHeight;     // newest line always at the bottom
  }

  // ------------------------------------------------------------ SPL meter
  var splSig = '';
  function renderSpl() {
    applyLayout();
    if (!splVisible() || !spl) return;
    var boxes = (V().ownSplBoxes && spl.views && spl.views[(cfg.aliases && cfg.aliases[VIEW]) || VIEW]) || spl.boxes || [];
    // Status per input (only the inputs this page's boxes use)
    var used = {};
    boxes.forEach(function (b) { if (b.input) used[b.input] = true; });
    var inputs = (spl.inputs || [{ name: '', ok: spl.ok, error: spl.error, clipping: spl.clipping, uncalibrated: spl.uncalibrated }])
      .filter(function (x) { return !x.id || used[x.id] || !boxes.length; });
    var multi = (spl.inputs || []).length > 1;
    var stHtml = inputs.map(function (x) {
      var t = !x.ok ? (x.error || 'No audio') : x.clipping ? 'INPUT CLIPPING' : x.uncalibrated ? 'NOT CALIBRATED' : 'LIVE';
      var c = !x.ok ? 'bad' : x.clipping ? 'clip' : x.uncalibrated ? 'uncal' : 'ok';
      return '<div class="spl-in">' + (multi ? '<span class="spl-in-name">' + esc(x.name) + '</span>' : '') +
             '<span class="spl-status ' + c + '" title="' + esc(t) + '">' + esc(t) + '</span></div>';
    }).join('');
    var st = $('splStatus');
    if (st.innerHTML !== stHtml) st.innerHTML = stHtml;
    st.className = 'spl-inputs';
    var uncal = function (b) { return b.uncalibrated != null ? b.uncalibrated : spl.uncalibrated; };
    var sig = boxes.map(function (b) { return b.title + '|' + b.code + '|' + b.limit + '|' + uncal(b) + '|' + (multi ? b.inputName : ''); }).join(';');
    var wrap = $('splBoxes');
    if (sig !== splSig) {
      splSig = sig;
      wrap.innerHTML = boxes.map(function (b) {
        return '<div class="spl-box"><div class="spl-top"><span class="spl-title">' + esc(b.title) + '</span>' +
          '<span class="spl-code">' + esc(b.code) + (multi && b.inputName ? ' \u00b7 ' + esc(b.inputName) : '') + '</span></div>' +
          '<div class="spl-val"><span class="v">--</span><span class="u">' + (uncal(b) ? 'dBFS' : 'dB') + '</span></div>' +
          '<div class="spl-bar"><i class="fill"></i>' + (b.limit && !uncal(b) ? '<i class="lim"></i>' : '') + '</div>' +
          '<div class="spl-foot"><span class="spl-foot-l">' + (uncal(b) ? 'Set calibration to use limits' : b.limit ? 'Limit ' + esc(b.limit) : 'No limit') + '</span><span class="fillnote"></span></div></div>';
      }).join('');
    }
    var els = wrap.querySelectorAll('.spl-box');
    for (var i = 0; i < boxes.length && i < els.length; i++) {
      var b = boxes[i], el = els[i];
      var cls = 'spl-box ' + b.state + (b.type === 'dose' ? ' dose' : '');
      if (el.className !== cls) el.className = cls;
      el.querySelector('.v').textContent = b.db == null ? '--' : b.db.toFixed(1);
      // Before calibration readings are dBFS (0 = digital full scale), so use a -80..0 scale
      var lo = uncal(b) ? -80 : 50, hi = uncal(b) ? 0 : Math.max((b.limit || 100) + 10, 70);
      var pct = function (v) { return Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100)); };
      // Exposure boxes: the bar is the day's dose (100% = the allowance), when there's a standard
      var useDose = b.type === 'dose' && b.dose != null;
      el.querySelector('.fill').style.width = (useDose ? Math.min(100, b.dose / 1.2) : b.db == null ? 0 : pct(b.db)) + '%';
      var lim = el.querySelector('.lim');
      if (lim) lim.style.left = (useDose ? 100 / 1.2 : pct(b.limit)) + '%';
      var note = (b.type === 'leq' || b.type === 'max') && b.filled < 1 && b.db != null
        ? 'filling ' + Math.floor(b.filled * b.minutes) + ' of ' + b.minutes + ' min' : '';
      if (b.type === 'dose') {
        var hm = function (t) { var d = new Date(t), hh = d.getHours() % 12 || 12; return hh + ':' + pad(d.getMinutes()) + (d.getHours() >= 12 ? ' PM' : ' AM'); };
        var el2 = Math.max(0, Math.min(now(), b.end) - b.start), hrs = Math.floor(el2 / 3600e3), mins = Math.floor(el2 % 3600e3 / 60e3);
        note = !b.running && now() >= b.end ? 'ended ' + hm(b.end) : (hrs ? hrs + 'h ' : '') + mins + 'm of ' + b.hours + 'h';
        var late = b.first && b.first - b.start > 120e3;   // the meter started late: say so (a ✱ here, the time in the tooltip)
        if (late) note += ' \u2731';
        el.title = 'Since ' + b.since + ', for ' + b.hours + ' h' + (late ? '. Readings from ' + hm(b.first) + ' (the meter started late)' : '');
        var foot = el.querySelector('.spl-foot-l'),
            ft = uncal(b) ? 'Calibrate for the dose' : b.dose != null ? 'Dose ' + Math.round(b.dose) + '% ' + String(b.standard).toUpperCase() : b.limit ? 'Limit ' + b.limit : 'Since ' + b.since;
        if (foot && foot.textContent !== ft) foot.textContent = ft;
        // Where the day is heading, and the average that would use up exactly the allowance
        var sn = el.querySelector('.spl-note');
        if (!sn) { sn = document.createElement('div'); sn.className = 'spl-note'; el.appendChild(sn); }
        // one line each, so they wrap instead of being cut off
        var parts = [];
        if (b.pace != null) parts.push('<div class="' + (b.pace >= 100 ? 'pace-over' : b.pace >= 80 ? 'pace-near' : '') + '">Pace ' + b.pace + '% by ' + hm(b.end) + '</div>');
        if (b.safe != null && !uncal(b)) parts.push('<div>Safe avg (' + b.hours + ' h) ' + b.safe.toFixed(1) + '</div>');
        var sh = parts.join('');
        if (sn.innerHTML !== sh) sn.innerHTML = sh;
      }
      var fn = el.querySelector('.fillnote');
      if (fn.textContent !== note) fn.textContent = note;
    }
  }

  // ------------------------------------------------------------ crew chat
  // Chat: false, "panel" (side column) or "strip" (along the bottom). ?chat=1 / ?chat=0 overrides for one TV.
  function chatMode() {
    if (!cfg.chatEnabled || QS.chat === '0') return false;
    if (customLayout()) return inLayout('chat') ? 'panel' : (V().chat === 'strip' ? 'strip' : false);
    if (QS.chat === '1') return V().chat || 'panel';
    return V().chat || false;
  }
  var CHAT_COLORS = { red: '#ff4d4f', amber: '#ffb020', orange: '#ff8a1f', yellow: '#ffd60a', green: '#34d17a',
                      blue: '#4ea1ff', purple: '#c77dff', white: '#ffffff', pink: '#ff6fb5', teal: '#2dd4bf' };
  var chatSig = '';
  function renderChat() {
    applyLayout();
    var mode = chatMode();
    if (!mode || !chat) return;
    var want = lowerList(V().chatChannels == null ? ['*'] : V().chatChannels), all = want.indexOf('*') >= 0;
    var colors = {};
    (chat.channels || []).forEach(function (c) { colors[key(c.name)] = CHAT_COLORS[String(c.color).toLowerCase()] || safeColor(c.color) || CHAT_COLORS.blue; });
    var oneChannel = !all && want.length === 1;
    var limit = mode === 'panel' ? 60 : (V().chatLines || 3);
    var list = (chat.messages || []).filter(function (m) { return all || want.indexOf(key(m.channel)) >= 0; }).slice(-limit);
    // a chat strip is only as tall as its messages (one line when there are none), up to its line count
    document.documentElement.style.setProperty('--chat-shown', mode === 'strip' ? Math.max(1, list.length) : limit);
    var n = now();
    var html = list.length ? list.map(function (m) {
      var c = colors[key(m.channel)] || CHAT_COLORS.blue;
      var d = new Date(m.at), hh = d.getHours() % 12 || 12;
      return '<div class="chat-line' + (m.urgent ? ' urgent' : '') + (n - m.at < 20000 ? ' fresh' : '') + '">' +
        '<span class="chat-time">' + hh + ':' + pad(d.getMinutes()) + '</span>' +
        (oneChannel ? '' : '<span class="chat-ch" style="color:' + c + ';border-color:' + c + '">' + esc(m.channel) + '</span>') +
        '<span class="chat-body"><span class="chat-who">' + esc(m.name) + (m.position ? ' <i>' + esc(m.position) + '</i>' : '') +
        (m.campus && !(cfg.campus && cfg.campus.name === m.campus) ? ' <i class="chat-campus">' + esc(m.campus) + '</i>' : '') + '</span>' +
        '<span class="chat-text">' + (m.urgent ? '<b class="chat-urgent">URGENT</b> ' : '') + esc(m.text) + '</span></span></div>';
    }).join('') : '<div class="empty-note">No messages yet. Post from /chat on a phone or laptop.</div>';
    var h2 = $('chatTitle');
    var ttl = oneChannel ? V().chatChannels[0] + ' Chat' : 'Chat';
    if (h2.textContent !== ttl) h2.textContent = ttl;
    renderUrgent(list);
    if (html === chatSig) return;
    chatSig = html;
    $('chatList').innerHTML = html;
    $('chatWrap').scrollTop = $('chatWrap').scrollHeight;   // newest at the bottom
  }
  setInterval(function () { chatSig = ''; if (chat) renderChat(); }, 10000);   // let the "new" glow fade
  // Urgent messages: an urgent message (or the Alert button) on a channel this page shows flashes the chat box
  // for chatAlertSeconds, with who sent it, until it times out or someone clicks the chat box to clear it
  var urgentSeen = {};
  try { urgentSeen = JSON.parse(sessionStorage.getItem('chat.seen') || '{}') || {}; } catch (e) { /* fine */ }
  function renderUrgent(list) {
    var secs = (cfg.chatAlertSeconds || 15) * 1000, n = now(), urg = [];
    (list || []).forEach(function (m) { if (m.urgent && n - m.at < secs && !urgentSeen[m.id]) urg.push(m); });
    var on = urg.length > 0, el = $('chatAlert');
    toggleClass($('chatPanel'), 'alerting', on);
    toggleClass(el, 'hidden', !on);
    var txt = on ? 'ALERT \u00b7 ' + urg[urg.length - 1].name + (urg.length > 1 ? ' +' + (urg.length - 1) : '') : '';
    if (el.textContent !== txt) el.textContent = txt;
    $('chatPanel').__urgent = urg;
  }
  setInterval(function () { if (chat && chatMode()) { var want = lowerList(V().chatChannels == null ? ['*'] : V().chatChannels), all = want.indexOf('*') >= 0;
    renderUrgent((chat.messages || []).filter(function (m) { return all || want.indexOf(key(m.channel)) >= 0; })); } }, 1000);
  $('chatPanel').addEventListener('click', function (e) {
    var urg = $('chatPanel').__urgent || [];
    if (!urg.length || e.target.closest('form')) return;   // typing a reply doesn't clear it
    urg.forEach(function (m) { urgentSeen[m.id] = 1; });
    try { sessionStorage.setItem('chat.seen', JSON.stringify(urgentSeen)); } catch (er) { /* fine */ }
    renderUrgent([]);
  });

  // ------------------------------------------------------------ sending chat from this page
  // Only on pages with "chatCompose": a message box under the chat. The sender's name, position and
  // PIN are remembered on this computer (shared with the /chat page in the same browser).
  var chatConf = null, ccSetup = false;
  function lsGet(k, d) { try { var v = localStorage.getItem('chat.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem('chat.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function chatPost(route, body, done) {
    var x = new XMLHttpRequest();
    x.open('POST', '/api/chat/' + route);
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Dashboard-Chat', '1');
    x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} done(x.status, j); };
    x.onerror = function () { done(0, { error: 'Can’t reach the dashboard server' }); };
    x.send(JSON.stringify(body));
  }
  function composeOn() { return !!chatMode() && V().chatCompose === true; }
  function pageChannels() {
    var all = (chat && chat.channels) || (chatConf && chatConf.channels) || [];
    var want = lowerList(V().chatChannels == null ? ['*'] : V().chatChannels);
    if (want.indexOf('*') >= 0) return all;
    return all.filter(function (c) { return want.indexOf(key(c.name)) >= 0; });
  }
  function renderCompose() {
    var on = composeOn(), form = $('chatCompose'), who = $('chatWhoForm');
    toggleClass(document.body, 'with-chat-compose', on);
    if (!on) { toggleClass(form, 'hidden', true); toggleClass(who, 'hidden', true); return; }
    if (!chatConf) {
      var x = new XMLHttpRequest();
      x.open('GET', '/api/chat/config');
      x.onload = function () { try { chatConf = JSON.parse(x.responseText); } catch (e) { chatConf = {}; } renderCompose(); };
      x.send();
      return;
    }
    var me = lsGet('me', null);
    var needWho = ccSetup || !me || !me.name || (chatConf.needPin && !lsGet('pin', ''));
    if (needWho && who.className.indexOf('hidden') >= 0) fillWho();   // the form is about to appear: fill it in
    toggleClass(form, 'hidden', needWho); toggleClass(who, 'hidden', !needWho);
    toggleClass(document.body, 'with-chat-setup', needWho);
    if (needWho) return;
    // channel picker: this page's channels; remember the last one used here
    var chans = pageChannels(), sel = $('ccChannel'), last = lsGet('ccChannel.' + VIEW, '');
    var sig = chans.map(function (c) { return c.name; }).join('|');
    if (sel.getAttribute('data-sig') !== sig) {
      sel.innerHTML = chans.map(function (c) { return '<option>' + esc(c.name) + '</option>'; }).join('');
      sel.setAttribute('data-sig', sig);
      if (last) sel.value = last;
    }
    toggleClass(sel, 'hidden', chans.length <= 1);
    $('ccWho').textContent = me.name + (me.position ? ' · ' + me.position : '');
  }
  function openWho() { ccSetup = true; renderCompose(); $('cwName').focus(); }
  function fillWho() {
    var me = lsGet('me', {}) || {}, pos = (chatConf && chatConf.positions) || [];
    $('cwName').value = me.name || '';
    $('cwPos').innerHTML = '<option value="">Position…</option>' + pos.map(function (p) { return '<option>' + esc(p) + '</option>'; }).join('') + '<option value="__other">Other…</option>';
    if (me.position && pos.indexOf(me.position) >= 0) $('cwPos').value = me.position;
    else if (me.position) { $('cwPos').value = '__other'; $('cwPosOther').value = me.position; }
    toggleClass($('cwPosOther'), 'hidden', $('cwPos').value !== '__other');
    toggleClass($('cwPin'), 'hidden', !(chatConf && chatConf.needPin));
    $('cwPin').value = lsGet('pin', '') || '';
    toggleClass($('cwErr'), 'hidden', true);
  }
  $('cwPos').addEventListener('change', function () { toggleClass($('cwPosOther'), 'hidden', $('cwPos').value !== '__other'); });
  $('ccWho').addEventListener('click', openWho);
  $('cwCancel').addEventListener('click', function () { ccSetup = false; renderCompose(); });
  $('chatWhoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('cwName').value.replace(/^\s+|\s+$/g, ''), pos = $('cwPos').value === '__other' ? $('cwPosOther').value : $('cwPos').value;
    var showErr = function (t) { $('cwErr').textContent = t; toggleClass($('cwErr'), 'hidden', false); };
    if (!name) return showErr('Enter your name');
    var finish = function () { lsSet('me', { name: name, position: String(pos || '').replace(/^\s+|\s+$/g, '') }); ccSetup = false; renderCompose(); $('ccText').focus(); };
    if (chatConf && chatConf.needPin) {
      var pin = $('cwPin').value.replace(/\s+/g, '');
      chatPost('check-pin', { pin: pin }, function (st, j) { if (st !== 200) return showErr(j.error || 'Wrong PIN'); lsSet('pin', pin); finish(); });
    } else finish();
  });
  // Send (Enter), or Alert: an urgent message that flashes the chat box on the pages showing the channel
  function sendChat(urgent) {
    var text = $('ccText').value.replace(/^\s+|\s+$/g, '');
    if (!text && urgent) text = 'Alert';
    if (!text) return;
    var me = lsGet('me', {}) || {}, ch = $('ccChannel').value || (pageChannels()[0] || {}).name;
    var err = $('ccErr');
    $('ccSend').disabled = true; $('ccAlert').disabled = true;
    chatPost('send', { channel: ch, name: me.name, position: me.position, text: text, urgent: urgent || $('ccUrgent').checked, pin: lsGet('pin', '') }, function (st, j) {
      $('ccSend').disabled = false; $('ccAlert').disabled = false;
      if (st === 200 && j.message) { urgentSeen[j.message.id] = 1; }   // your own urgent message doesn't flash your own screen
      if (st === 401) { lsSet('pin', ''); openWho(); $('cwErr').textContent = 'The chat PIN has changed. Enter the new one.'; toggleClass($('cwErr'), 'hidden', false); return; }
      if (st !== 200) { err.textContent = j.error || 'Could not send'; toggleClass(err, 'hidden', false); return; }
      toggleClass(err, 'hidden', true);
      lsSet('ccChannel.' + VIEW, ch);
      $('ccText').value = ''; $('ccUrgent').checked = false; $('ccText').focus();
    });
  }
  $('chatCompose').addEventListener('submit', function (e) { e.preventDefault(); sendChat(false); });
  $('ccAlert').addEventListener('click', function () { sendChat(true); });

  // ------------------------------------------------------------ keyword alerts
  // Flash a colored border with the alert's name at the top when an alert's keyword is in:
  //  - the item notes and/or item description of the NOW (or NEXT) item in Services Live, or
  //  - a chat message or finished ProdCom line from the last keywordChatSeconds (optionally only some channels).
  var ALERT_COLORS = { red: '#ff4d4f', amber: '#ffb020', orange: '#ff8a1f', yellow: '#ffd60a', green: '#34d17a',
                       blue: '#4ea1ff', purple: '#c77dff', white: '#ffffff' };
  var alertSig = '', alertSince = 0, alertTextSig = '';
  // From the server: when each item alert came up and which were dismissed (the same for every screen)
  var alertState = {}, alertSeenHere = {};
  function alertKeyOf(x) {
    var k = x.when === 'timer' || x.when === 'cue' ? x.key : x.when === 'chat' ? (x.msg.prodcom ? x.msg.id + (x.where || '') : 'chat' + x.msg.id) : x.when + x.item.id + (x.where || '');
    return x.a.name + '|' + k;
  }
  function alertGone(x) {
    var k = alertKeyOf(x), st = alertState || {};
    var d = st.dismissed && st.dismissed[k];
    if (d && (d.all || (d.pages && d.pages.indexOf(PAGE()) >= 0))) return true;
    if (x.when === 'chat' || x.when === 'timer' || x.when === 'cue') return false;   // these end on their own (time limit / timer reset / cue off)
    var secs = st.itemSeconds != null ? st.itemSeconds : (cfg.keywordItemSeconds || 0);
    var since = (st.seen && st.seen[k]) || alertSeenHere[k] || (alertSeenHere[k] = now());
    return secs > 0 && now() - since > secs * 1000;
  }
  // This screen's page, by its settings name (aliases like /production count as the page they stand for)
  function PAGE() { var n = (cfg.aliases && cfg.aliases[VIEW]) || VIEW; return cfg.views && cfg.views[n] ? n : 'worship'; }
  function dismissAlerts(keys) {
    var x = new XMLHttpRequest();
    x.open('POST', '/api/alerts/dismiss'); x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('X-Dashboard-Control', '1');
    x.send(JSON.stringify({ keys: keys, page: PAGE() }));
    // Hide it here straight away; the server tells the other screens showing this page (or every page)
    alertState = alertState || {}; alertState.dismissed = alertState.dismissed || {};
    keys.forEach(function (k) { var d = alertState.dismissed[k] || (alertState.dismissed[k] = { all: false, pages: [] }); if (d.pages.indexOf(PAGE()) < 0) d.pages.push(PAGE()); });
    renderAlerts();
  }
  function alertsForPage() {
    var want = lowerList(V().alerts == null ? ['*'] : V().alerts), all = want.indexOf('*') >= 0;
    return (cfg.keywordAlerts || []).filter(function (a) { return all || want.indexOf(key(a.name)) >= 0; });
  }
  function hasKeyword(text, a) {
    return !!text && !!window.keywordMatch && window.keywordMatch.hasAny(String(text), a.keywords);   // whole words; "word*" for partial
  }
  function looksIn(a, s) { return (a.sources || ['notes']).indexOf(s) >= 0; }
  function noteHits(item, a) {
    if (!item) return false;
    if (looksIn(a, 'notes') && item.notes) {
      var cats = lowerList(a.categories);
      var notes = item.notes.filter(function (n) { return !cats.length || cats.indexOf(key(n.category)) >= 0; })
        .map(function (n) { return n.content; }).join('\n');
      if (hasKeyword(notes, a)) return true;
    }
    return looksIn(a, 'description') && hasKeyword(item.details || item.description, a);
  }
  // The newest matching chat message from the last keywordChatSeconds
  function chatHit(a) {
    var urgentOnly = a.trigger === 'chat';   // Chat trigger: any urgent message; otherwise keywords
    if ((!urgentOnly && !looksIn(a, 'chat')) || !chat || !chat.messages) return null;
    var since = now() - (cfg.keywordChatSeconds || 30) * 1000, chans = lowerList(a.channels || a.chatChannels);
    for (var i = chat.messages.length - 1; i >= 0; i--) {
      var m = chat.messages[i];
      if (m.at < since) break;
      if (chans.length && chans.indexOf(key(m.channel)) < 0) continue;
      if (urgentOnly ? m.urgent : hasKeyword(m.text, a)) return m;
    }
    return null;
  }
  // The newest finished ProdCom line from the last keywordChatSeconds with a keyword.
  // pc: this campus's ProdCom, or the main campus's (lagMs = its delay, since those lines arrive late on purpose)
  function prodcomHit(a, pc, lagMs) {
    pc = pc === undefined ? prodcom : pc;
    if (!looksIn(a, 'prodcom') || !pc || !pc.entries) return null;
    var since = now() - (lagMs || 0) - (cfg.keywordChatSeconds || 30) * 1000, chans = lowerList(a.channels);
    for (var i = pc.entries.length - 1; i >= 0; i--) {
      var e = pc.entries[i], at = Date.parse(e.date);
      if (e.inProgress) continue;                 // still being recognized
      if (!isNaN(at) && at < since) break;
      if (chans.length && chans.indexOf(key(e.channel)) < 0 && chans.indexOf(key(e.channelId)) < 0) continue;
      if (hasKeyword(e.text, a)) return { id: 'pc' + e.id, name: e.channel || 'Transcript', text: e.text, prodcom: true };
    }
    return null;
  }
  // Where an alert looks: this campus, the main campus (its delayed feed), or both.
  // At the main campus itself (or with one campus) "main campus" simply means here.
  function alertSets(a) {
    var from = a.from || 'here', remote = !!cfg.mainCampus, out = [];
    if (from !== 'main' || !remote) out.push({ items: (pco && pco.items) || [], cur: live && live.currentItemId, pc: prodcom, lag: 0, where: '' });
    if (from !== 'here' && remote) out.push({ items: (mainPco && mainPco.items) || [], cur: mainLive && mainLive.currentItemId, pc: mainPC,
      lag: ((mainSt && mainSt.delaySeconds) || 0) * 1000, where: (mainSt && mainSt.name) || cfg.mainCampus.name });
    return out;
  }
  function renderAlerts() {
    var frame = $('alertFrame'), banner = $('alertBanner'), active = [];
    alertsForPage().forEach(function (a) {
      // Timer and cue alerts: the server says which are up (the same for every screen)
      if (a.trigger === 'timer' || a.trigger === 'cue') {
        var on = ((alertState && alertState.active) || []).filter(function (x) { return x.name === a.name; })[0];
        if (on) { var th = { a: a, when: on.kind, key: on.key, sub: on.sub, phase: on.phase }; if (!alertGone(th)) active.push(th); }
        return;
      }
      // Chat trigger: an urgent message (or the Alert button) on the alert's channels
      if (a.trigger === 'chat') { var um = chatHit(a); if (um) { var ch = { a: a, when: 'chat', msg: um }; if (!alertGone(ch)) active.push(ch); } return; }
      var sets = alertSets(a), hit = null, k;
      for (k = 0; k < sets.length && !hit; k++) {
        var S = sets[k], items = S.items, ci = -1, ni = -1, i;
        for (i = 0; i < items.length; i++) if (items[i].id === S.cur) ci = i;
        if (ci >= 0) for (i = ci + 1; i < items.length; i++) if (items[i].type !== 'header') { ni = i; break; }
        if (ci >= 0 && a.when !== 'next' && noteHits(items[ci], a)) hit = { a: a, when: 'now', item: items[ci], where: S.where };
        else if (ci >= 0 && a.when !== 'now' && ni >= 0 && noteHits(items[ni], a)) hit = { a: a, when: 'next', item: items[ni], where: S.where };
      }
      if (!hit) { var m = chatHit(a); if (m) hit = { a: a, when: 'chat', msg: m }; }
      for (k = 0; k < sets.length && !hit; k++) { var p = prodcomHit(a, sets[k].pc, sets[k].lag); if (p) hit = { a: a, when: 'chat', msg: p, where: sets[k].where }; }
      if (hit && !alertGone(hit)) active.push(hit);
    });
    // forget local start times of hits that are over, so the alert fires again if the item comes back
    var liveKeys = {}; active.forEach(function (x) { liveKeys[alertKeyOf(x)] = 1; });
    for (var lk in alertSeenHere) if (!liveKeys[lk] && !(alertState.seen && alertState.seen[lk])) delete alertSeenHere[lk];
    active.sort(function (x, y) { return (x.when === 'next') - (y.when === 'next'); });   // NOW and chat first, then NEXT
    // Which alerts are up (sig) decides when "Flash for" starts counting; a timer alert's text changes every
    // second ("1:58 left"), which only redraws the banner (textSig) and must not restart the flashing
    var sig = active.map(function (x) { return x.a.name + x.when + (x.where || '') + (x.item ? x.item.id : x.msg ? x.msg.id : x.key + (x.phase || '')); }).join('|');
    var textSig = sig + '#' + active.map(function (x) { return x.sub || ''; }).join('|');
    if (textSig === alertTextSig) return;
    alertTextSig = textSig;
    if (sig !== alertSig) { alertSig = sig; alertSince = Date.now(); }
    if (!active.length) { frame.className = 'alert-frame hidden'; banner.className = 'alert-banner hidden'; return; }
    // NOW and chat alerts flash fast; NEXT alone pulses gently
    var urgentOnes = active.filter(function (x) { return x.when !== 'next'; }), hasNow = urgentOnes.length > 0;
    var lead = hasNow ? urgentOnes[0] : active[0];
    var colorOf = function (a, phase) {   // a two-step cue's STANDBY and GO can each have their own color
      var c = phase === 'standby' && a.standbyColor ? a.standbyColor : phase === 'go' && a.goColor ? a.goColor : a.color;
      return ALERT_COLORS[String(c).toLowerCase()] || safeColor(c) || ALERT_COLORS.red; };
    var color = colorOf(lead.a, lead.phase);
    document.documentElement.style.setProperty('--alert', color);
    // Several alerts with different colors: the border is split between them (left to right), and each
    // alert in the banner sits on its own color
    var colors = [color];
    active.forEach(function (x) { var c = colorOf(x.a, x.phase); if (colors.indexOf(c) < 0) colors.push(c); });
    if (colors.length > 1) {
      var stops = colors.map(function (c, i) { return c + ' ' + (i * 100 / colors.length) + '% ' + ((i + 1) * 100 / colors.length) + '%'; }).join(', ');
      frame.style.borderImage = 'linear-gradient(90deg, ' + stops + ') 1';
      frame.style.boxShadow = 'inset 3rem 0 3rem -1.5rem ' + colors[0] + ', inset -3rem 0 3rem -1.5rem ' + colors[colors.length - 1];
    } else { frame.style.borderImage = ''; frame.style.boxShadow = ''; }
    var flashSecs = cfg.keywordFlashSeconds || 0;   // a redraw keeps the steady border once "Flash for" has passed
    frame.className = 'alert-frame ' + (hasNow ? 'now' : 'next') + (flashSecs > 0 && Date.now() - alertSince > flashSecs * 1000 ? ' steady' : '');
    banner.className = 'alert-banner ' + (hasNow ? 'now' : 'next') + (colors.length > 1 ? ' multi' : '');
    banner.innerHTML = '<div class="al-row">' + active.map(function (x) {
      var sub = x.when === 'timer' || x.when === 'cue' ? x.sub : x.when === 'chat'
        ? (x.msg.prodcom ? 'Transcript \u00b7 ' : 'Chat \u00b7 ') + x.msg.name + ': ' + (x.msg.text.length > 70 ? x.msg.text.slice(0, 68) + '\u2026' : x.msg.text)
        : (x.when === 'now' ? 'Now' : 'Next') + ': ' + x.item.title;
      if (x.where) sub = x.where + ' \u00b7 ' + sub;
      var big = x.when === 'cue' && x.phase === 'standby' ? 'Standby: ' + x.a.name : x.when === 'cue' && x.phase === 'go' ? 'GO: ' + x.a.name : x.a.name;
      return '<span class="al' + (x.phase ? ' cue-' + x.phase : '') + '" style="background:' + colorOf(x.a, x.phase) + '"><b>' + esc(big) + '</b><small>' + esc(sub) + '</small></span>';
    }).join(colors.length > 1 ? '' : '<span class="al-sep"></span>') + '</div>' +
      // Cues are answered, like a cue light: "Acknowledge" lets the producer see this page has it
      (active.every(function (x) { return x.when === 'cue' && x.phase !== 'go'; })
        ? '<button type="button" class="al-dismiss" title="Tell the producer this page has the cue (and clear it here)">Acknowledge</button>'
        : '<button type="button" class="al-dismiss" title="' + (V().alertDismissAll ? 'Clear this alert on every page' : 'Clear this alert on this page') + '">Dismiss' + (V().alertDismissAll ? ' for everyone' : '') + '</button>');
    var keys = active.map(alertKeyOf);
    banner.querySelector('.al-dismiss').onclick = function () { dismissAlerts(keys); };
  }
  // Chat alerts expire on their own, so check again every second
  setInterval(function () { if (cfg.keywordAlerts && cfg.keywordAlerts.length) renderAlerts(); }, 1000);
  // After keywordFlashSeconds, stop flashing and keep a steady border
  setInterval(function () {
    var secs = cfg.keywordFlashSeconds || 0, frame = $('alertFrame');
    if (secs > 0 && alertSig && Date.now() - alertSince > secs * 1000) toggleClass(frame, 'steady', true);
  }, 1000);

  // ------------------------------------------------------------ stage message
  // Short messages sit still and centered. Long ones scroll: pause at the start,
  // scroll to the end, pause, jump back, repeat.
  var smText = null, smInner = null, smPhase = 'hold', smPhaseAt = 0, smPos = 0, smLast = 0;
  function setStageMessage(msg) {
    msg = String(msg || '').replace(/\s+/g, ' ').trim();
    if (msg === smText) return;          // same message: don't restart the scroll
    smText = msg;
    var sm = $('stageMsg');
    if (!msg) { sm.className = 'stage-msg hidden'; sm.innerHTML = ''; smInner = null; return; }
    sm.className = 'stage-msg';
    sm.innerHTML = '<span class="stage-clip"><span class="stage-inner"></span></span>';
    smInner = sm.firstChild.firstChild;
    smInner.textContent = msg;
    smPhase = 'hold'; smPhaseAt = performance.now(); smPos = 0;
  }
  function stepStageMessage() {
    if (!smInner) return;
    var sm = $('stageMsg');
    var room = smInner.parentNode.clientWidth;
    var overflow = smInner.offsetWidth - room;
    var t = performance.now(), dt = Math.min((t - smLast) / 1000, 0.1);
    smLast = t;
    if (overflow <= 1) {
      if (sm.className !== 'stage-msg') { sm.className = 'stage-msg'; smInner.style.transform = ''; }
      return;
    }
    if (sm.className !== 'stage-msg scrolling') sm.className = 'stage-msg scrolling';
    var speed = sm.clientHeight * 2.2;   // pixels per second, scales with screen size
    if (smPhase === 'hold' && t - smPhaseAt > 2500) { smPhase = 'move'; }
    else if (smPhase === 'move') {
      smPos += speed * dt;
      if (smPos >= overflow) { smPos = overflow; smPhase = 'end'; smPhaseAt = t; }
    } else if (smPhase === 'end' && t - smPhaseAt > 2500) { smPos = 0; smPhase = 'hold'; smPhaseAt = t; }
    smInner.style.transform = 'translateX(' + (-smPos) + 'px)';
  }
  setInterval(stepStageMessage, 33);

  // Plan times in the header: rehearsals, services, other. Past = dimmed, happening now = NOW, next = NEXT
  var ptSig = '';
  // Header times (call, rehearsal, services): finished ones drop off; NOW and NEXT always show. Service times
  // always show too: other later times fold into "+N more" (hover for the list) first, and if the services still
  // don't fit one by one they share one chip ("Services 9:00 · 10:30 · 12:00 PM"). Nothing runs off the right.
  function renderPlanTimes() {
    var el = $('planTimes');
    var list = (V().showPlanTimes && pco && pco.planTimes) || [];
    var n = now(), today = new Date(n).toDateString(), nextIdx = -1, i;
    var state = list.map(function (t) {
      var s = Date.parse(t.startsAt), e = t.endsAt ? Date.parse(t.endsAt) : s + 60 * 60e3;
      return n >= e ? 'past' : n >= s ? 'now' : 'future';
    });
    list = list.filter(function (t, k) { return state[k] !== 'past'; });
    state = state.filter(function (x) { return x !== 'past'; });
    for (i = 0; i < list.length; i++) if (state[i] === 'future') { nextIdx = i; break; }
    var hm = function (d) { var hh = d.getHours() % 12 || 12; return hh + ':' + pad(d.getMinutes()); };
    var ap = function (d) { return d.getHours() >= 12 ? 'PM' : 'AM'; };
    var dayOf = function (d) { return d.toDateString() === today ? '' : d.toLocaleDateString(undefined, { weekday: 'short' }) + ' '; };
    var chips = list.map(function (t, idx) {
      var d = new Date(Date.parse(t.startsAt)), time = hm(d) + ' ' + ap(d), day = dayOf(d);
      var label = t.name || (t.type === 'rehearsal' ? 'Rehearsal' : t.type === 'service' ? 'Service' : 'Other');
      var st = state[idx] === 'now' ? 'now' : idx === nextIdx ? 'next' : 'future';
      var tag = st === 'now' ? '<span class="pt-tag">NOW</span>' : st === 'next' ? '<span class="pt-tag">NEXT</span>' : '';
      return { key: st === 'now' || st === 'next', svc: t.type === 'service', d: d, text: label + ' ' + day + time,
               html: '<span class="pt ' + esc(t.type) + ' ' + st + '" title="' + esc(label + ' \u00b7 ' + day + time) + '">' + tag + '<span class="pt-label">' + esc(label) + '</span>' +
                     '<span class="pt-time">' + esc(day + time) + '</span></span>' };
    });
    // The room the header gives this row: the left part of the header (.brand is at most 48% of it)
    var top = el.closest('.top');
    var avail = top ? Math.floor(top.clientWidth * 0.48) : el.clientWidth;
    var sig = chips.map(function (c) { return c.html; }).join('') + '|' + avail;
    if (sig === ptSig) return;
    ptSig = sig;
    // Later times other than services fold first (latest first); then later services share one chip
    var others = []; chips.forEach(function (c, k) { if (!c.key && !c.svc) others.push(k); });
    var laterSvc = []; chips.forEach(function (c, k) { if (!c.key && c.svc) laterSvc.push(k); });
    var hidden = {}, combine = false;
    var draw = function () {
      var out = [], rest = [], combinedDone = false;
      chips.forEach(function (c, k) {
        if (hidden[k]) { rest.push(c.text); return; }
        if (combine && laterSvc.indexOf(k) >= 0) {
          if (combinedDone) return;
          combinedDone = true;
          var ds = laterSvc.map(function (q) { return chips[q].d; }), sameDay = ds.every(function (x) { return x.toDateString() === ds[0].toDateString(); });
          // AM / PM only where it changes: "9:00 · 10:30 AM · 12:00 PM"
          var times = ds.map(function (x, q) {
            var nx = ds[q + 1], same = nx && nx.toDateString() === x.toDateString();
            var dayHere = !sameDay && (q === 0 || ds[q - 1].toDateString() !== x.toDateString()) ? dayOf(x) : '';   // the day where it changes
            return dayHere + hm(x) + (same && ap(nx) === ap(x) ? '' : ' ' + ap(x));
          }).join(' \u00b7 ');
          out.push('<span class="pt service future combined" title="' + esc(laterSvc.map(function (q) { return chips[q].text; }).join('\n')) + '"><span class="pt-label">' + (ds.length > 1 ? 'Services' : 'Service') + '</span>' +
                   '<span class="pt-time">' + esc((sameDay ? dayOf(ds[0]) : '') + times) + '</span></span>');
          return;
        }
        out.push(c.html);
      });
      el.innerHTML = out.join('') + (rest.length ? '<span class="pt more" title="' + esc(rest.join('\n')) + '">+' + rest.length + ' more</span>' : '');
    };
    var fits = function () { return el.scrollWidth <= avail + 1; };
    toggleClass(el, 'pt-fit', true);   // measure at full size, in the room the header gives
    el.style.width = avail + 'px';
    draw();
    for (var h = others.length - 1; h >= 0 && !fits(); h--) { hidden[others[h]] = true; draw(); }
    if (!fits() && laterSvc.length > 1) { combine = true; draw(); }
    el.style.width = '';
    toggleClass(el, 'pt-fit', false);   // NOW / NEXT (and the services chip) may now shorten with "…" if still needed
  }
  window.addEventListener('resize', function () { ptSig = ''; renderPlanTimes(); });
  setInterval(renderPlanTimes, 15000);   // keep NOW / NEXT current as the morning goes on

  function renderHeader() {
    // e.g. "Worship Dashboard \u2014 Campus A \u00b7 Sound" (the campus only shows once campuses are set up)
    var parts = [cfg.campus && cfg.campus.name, V().title].filter(Boolean);
    var ttl = parts.length ? cfg.title + ' \u2014 ' + parts.join(' \u00b7 ') : cfg.title;
    $('title').textContent = ttl;
    var lg = $('logo');
    if (lg) {
      if (cfg.logo && lg.getAttribute('src') !== cfg.logo) lg.setAttribute('src', cfg.logo);
      lg.className = 'logo' + (cfg.logoSize === 'small' || cfg.logoSize === 'large' ? ' ' + cfg.logoSize : '') + (cfg.logo ? '' : ' hidden');
    }
    document.title = POPOUT ? (POPOUT === 'cues' ? 'Cues' : 'Controls') + ' \u00b7 ' + ttl : ttl;
    var p = pco && pco.plan;
    var ptxt = p ? [p.serviceType, p.dates, p.series, p.title].filter(Boolean).join('  ·  ') : '';
    // A plan picked by hand (click the plan name): say so, and until when
    var man = p && p.manualUntil ? (p.manualScope === 'all' ? '<span class="manual-tag all" title="Picked for every screen; Services Live and the analytics stay on the scheduled plan">PLAN OVERRIDE - EVERY SCREEN - until ' : '<span class="manual-tag" title="Picked on this screen only; other screens show the scheduled plan">PLAN OVERRIDE - THIS SCREEN - until ') + new Date(p.manualUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '</span>' : '';
    var phtml = esc(ptxt) + man;
    if ($('planTitle').innerHTML !== phtml) $('planTitle').innerHTML = phtml;
    renderPlanTimes();
    setStageMessage(V().showStageMessage && pp && pp.connected && pp.stageMessage ? pp.stageMessage : '');
  }

  function renderStatus() {
    var srvOk = Date.now() - lastTick < 15000;
    $('stSrv').className = 'pill ' + (srvOk ? 'ok' : 'bad');
    $('stPP').className = 'pill ' + (pp ? (pp.connected ? 'ok' : 'bad') : '');
    $('stPCO').className = 'pill ' + (pco ? (pco.ok ? 'ok' : 'bad') : '');
    if (cfg.transcriptSource && $('stPC').textContent !== cfg.transcriptSource) $('stPC').textContent = cfg.transcriptSource;
    $('stPC').className = 'pill ' + (!txVisible() ? 'hidden' : prodcom ? (prodcom.connected ? 'ok' : 'bad') : '');
    $('stSPL').className = 'pill ' + (!splVisible() ? 'hidden' : spl ? (spl.ok ? 'ok' : 'bad') : '');
    var m = !srvOk ? 'Lost connection to dashboard server — reconnecting…'
          : pp && !pp.connected ? 'ProPresenter: ' + (pp.error || 'not reachable')
          : pco && !pco.ok ? (pco.error || 'Planning Center error') : '';
    $('stMsg').textContent = m;
  }

  // ------------------------------------------------------------ data in
  function onTick(d) {
    lastTick = Date.now();
    clockOffset = d.now - Date.now();
    if (build && d.build !== build) location.reload();   // server was updated
    build = d.build;
  }
  // The ProPresenter controls drawer (controls.js) gets its data through these events
  // (The latest of each is also kept in window.__dashLast, for a script that starts listening late.)
  window.__dashLast = {};
  function emit(name, detail) {
    window.__dashLast[name] = detail;
    try { document.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) { /* very old browser: no controls */ }
  }
  function onPP(d) { pp = d; ppRecv = performance.now(); renderHeader(); emit('dash:pp', d); }
  // A plan picked by hand on this screen (click the plan name): this screen and page only, until a set time.
  // The Controls (Services Live) always get the scheduled plan.
  var schedPco = null, pickData = null, pickTimer = null, PICK_KEY = 'planPick.' + VIEW;
  function loadPick() { try { var p = JSON.parse(localStorage.getItem(PICK_KEY) || 'null'); return p && p.until > Date.now() ? p : null; } catch (e) { return null; } }
  var pick = loadPick();
  function drawPlan() { renderHeader(); renderItems(); renderTeams(); renderMics(); renderAlerts(); if (typeof renderPlanTimes === 'function') renderPlanTimes(); }
  // Every screen: a plan the producer picked for all screens (from the server); this screen's own pick comes first
  var allPick = null;
  function effPick() {
    if (pick && pick.until > Date.now()) return { p: pick, scope: 'screen' };
    if (allPick && allPick.until > Date.now()) return { p: allPick, scope: 'all' };
    return null;
  }
  function usePick() {
    if (pick && pick.until <= Date.now()) { pick = null; try { localStorage.removeItem(PICK_KEY); } catch (e) {} }
    var e = effPick();
    if (!e) { pickData = null; if (schedPco) { pco = schedPco; drawPlan(); } return; }
    var want = e.p, x = new XMLHttpRequest();
    x.open('GET', '/api/plans/view?st=' + encodeURIComponent(want.stId) + '&plan=' + encodeURIComponent(want.planId));
    x.onload = function () {
      var now = effPick(); if (!now || now.p !== want) return;
      var d = null; try { d = JSON.parse(x.responseText); } catch (er) {}
      if (x.status !== 200 || !d || !d.ok) { if (x.status === 404 && e.scope === 'screen') setPick(null); return; }   // that plan is gone: back to the schedule
      d.plan.manualUntil = want.until; d.plan.manualScope = e.scope; pickData = d; pco = d; drawPlan();
    };
    x.send();
  }
  function onPlanOverride(d) { allPick = d && d.planId ? d : null; usePick(); }
  function setPick(p) {
    pick = p && p.until > Date.now() ? p : null;
    try { if (pick) localStorage.setItem(PICK_KEY, JSON.stringify(pick)); else localStorage.removeItem(PICK_KEY); } catch (e) { /* private mode */ }
    usePick();
  }
  window.__dashPick = function () { return pick; };
  window.__dashAllPick = function () { return allPick; };
  window.__dashPage = function () { return (cfg.aliases && cfg.aliases[VIEW]) || VIEW; };
  window.__dashSetPick = setPick;
  // Refresh the picked plan now and then, and go back to the schedule when its time is up
  setInterval(function () { if (effPick()) usePick(); }, 60e3);
  var pickWas = null;
  setInterval(function () { var e = effPick(), k = e ? e.scope + e.p.planId + e.p.until : ''; if (k !== pickWas) { pickWas = k; usePick(); } }, 5e3);
  if (pick) usePick();
  // ---- Off-hours signage (Settings → Pages → Off-hours signage): when nothing in the scheduled plan is within
  // signageHours (no call, rehearsal or service coming up or under way, and Services Live isn't running), this page
  // shows the signage tool's player (cfg.signageUrl + /signage; the tool is separate: signage-tool/) over the dashboard.
  // The player is only loaded while it shows, so it costs nothing during services. It never switches without a working
  // Planning Center plan to go by, or without the tool's address.
  // ?signage=1 shows it now (to try it), ?signage=0 never.
  var signageEl = null;
  function offHours() {
    if (!cfg.signageUrl) return false;
    if (QS.signage === '1') return true;
    if (QS.signage === '0' || !cfg.views || !V().signage || POPOUT) return false;
    if (!schedPco || !schedPco.ok || (live && live.currentItemId)) return false;
    var n = now(), H = (V().signageHours || 12) * 3600e3, times = schedPco.planTimes || [];
    for (var i = 0; i < times.length; i++) {
      var st = Date.parse(times[i].startsAt), en = times[i].endsAt ? Date.parse(times[i].endsAt) : st + 2 * 3600e3;
      if (!isNaN(st) && n >= st - H && n <= en) return false;    // something is coming up, or under way
    }
    return true;
  }
  // the tool's player, with this page's playlist if it has one (the tool's Screens and playlists)
  function signageSrc() { var p = V().signagePlaylist; return cfg.signageUrl + '/signage?embed=1' + (p ? '&p=' + encodeURIComponent(p) : ''); }
  function applySignage() {
    var on = offHours();
    if (on && !signageEl) {
      signageEl = document.createElement('iframe');
      signageEl.id = 'signageFrame'; signageEl.src = signageSrc(); signageEl.setAttribute('allow', 'autoplay; fullscreen');
      signageEl.title = 'Signage';
      document.body.appendChild(signageEl);
      toggleClass(document.body, 'signage-on', true); renderEmergency();
    } else if (on && signageEl && signageEl.getAttribute('src') !== signageSrc()) {
      signageEl.src = signageSrc();                                             // the tool's address or the playlist changed in Settings
    } else if (!on && signageEl) {
      signageEl.parentNode.removeChild(signageEl); signageEl = null;          // back to the dashboard; the player is gone
      toggleClass(document.body, 'signage-on', false); renderEmergency();
    }
  }
  setInterval(applySignage, 30e3);
  document.addEventListener('dash:config', function () { setTimeout(applySignage, 0); });
  // Band director: a button that opens /band in a window of its own
  document.addEventListener('dash:config', function () {
    var b = document.getElementById('bandOpen'); if (!b) return;
    b.classList.toggle('hidden', !(cfg.bandEnabled && V().bandButton));
    b.onclick = function () { var w = window.open('/band', 'dashboard-band', 'width=520,height=900'); if (w) w.focus(); };
  });
  function onPCO(d) {
    schedPco = d;
    setTimeout(applySignage, 0);
    if (!effPick()) { pco = d; drawPlan(); }
    emit('dash:pco', d);
  }
  function onLive(d) { live = d; setTimeout(applySignage, 0); renderItems(); renderAlerts(); emit('dash:live', d); }
  function onShure(d) { shure = d; renderMics(); }
  function onProdcom(d) { prodcom = d; renderTranscript(); renderAlerts(); }
  function onSpl(d) { spl = d; renderSpl(); }
  function onMain(kind, d) {
    if (kind === 'pp') { mainPP = d; mainRecv = performance.now(); }
    else if (kind === 'live') mainLive = d;
    else if (kind === 'pco') mainPco = d;
    else if (kind === 'pc') mainPC = d;
    else if (kind === 'st') mainSt = d;
    renderMain();
    if (kind !== 'pp') renderAlerts();
  }
  function onChat(d) { chat = d; renderChat(); renderCompose(); renderAlerts(); }

  // ------------------------------------------------------------ text size per box (Settings → Pages)
  // Page size: the page's own (Settings → Pages → Layout) times this screen's. On a dashboard page, ⌘− / ⌘+ / ⌘0
  // (Ctrl on Windows) change this screen's size instead of the browser's zoom, which would also shrink Settings
  // and every other page on this address. ⌘0 at 100% is left to the browser, so it also resets its zoom.
  var SIZE_KEY = 'dash.pageSize.' + location.pathname.replace(/\/+$/, '').toLowerCase();
  function screenSize() { try { var n = Number(localStorage.getItem(SIZE_KEY)); return n >= 0.5 && n <= 2 ? n : 1; } catch (e) { return 1; } }
  function applyPageSize() {
    var k = (Number(V().pageSize) || 100) / 100 * screenSize();
    if (Math.abs(k - 1) < 0.001) document.documentElement.style.removeProperty('--page-k');
    else document.documentElement.style.setProperty('--page-k', String(Math.round(k * 1000) / 1000));
  }
  var sizeToastT = null;
  function sizeToast(n) {
    var t = document.getElementById('sizeToast');
    if (!t) { t = document.createElement('div'); t.id = 'sizeToast'; t.className = 'size-toast'; document.body.appendChild(t); }
    t.textContent = 'This screen: ' + Math.round(n * 100) + '%' + (n === 1 ? '' : '  ·  ⌘0 resets');
    t.classList.remove('hidden');
    clearTimeout(sizeToastT); sizeToastT = setTimeout(function () { t.classList.add('hidden'); }, 1800);
  }
  document.addEventListener('keydown', function (e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    var k = e.key, cur = screenSize(), next;
    if (k === '-' || k === '_') next = Math.max(0.5, Math.round((cur - 0.05) * 100) / 100);
    else if (k === '=' || k === '+') next = Math.min(2, Math.round((cur + 0.05) * 100) / 100);
    else if (k === '0') { if (cur === 1) return; next = 1; }
    else return;
    e.preventDefault();
    try { if (next === 1) localStorage.removeItem(SIZE_KEY); else localStorage.setItem(SIZE_KEY, String(next)); } catch (err) { /* private mode */ }
    applyPageSize(); sizeToast(next);
    setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 50);
  });

  function applyTextSize() {
    var t = V().textSize || {}, boxes = ['order', 'notes', 'team', 'transcript', 'chat', 'mics', 'timers'];
    for (var i = 0; i < boxes.length; i++) {
      var n = Number(t[boxes[i]]);
      if (n > 0 && n !== 100) document.body.style.setProperty('--k-' + boxes[i], String(n / 100));
      else document.body.style.removeProperty('--k-' + boxes[i]);
    }
  }

  // ------------------------------------------------------------ emergency alerts (from the signage tool)
  // Settings → Pages → Emergency alerts: "strip" puts every alert in a strip along the top; "full" also fills the
  // screen for the ones the signage tool fills its screens with (warnings happening now, the tool's "always" list,
  // SRP actions). While the page shows off-hours signage, the signage player shows them instead.
  var em = { alerts: [], srp: null, base: '' }, emSig = '', emBig = 0, emSmall = 0, emHidden = {};
  var SRP_NAMES = { hold: 'Hold', secure: 'Secure', lockdown: 'Lockdown', evacuate: 'Evacuate', shelter: 'Shelter' };
  function emMode() { var m = V().emergencyAlerts; return m === 'strip' || m === 'full' ? m : 'off'; }
  function emList() { var n = now(); return (em.alerts || []).filter(function (a) { return !a.expires || a.expires > n; }); }
  function emUntil(a) {
    if (!a.expires) return '';
    var d = new Date(a.expires), h = d.getHours() % 12 || 12, m = d.getMinutes();
    return 'Until ' + h + ':' + (m < 10 ? '0' : '') + m + ' ' + (d.getHours() >= 12 ? 'PM' : 'AM');
  }
  function emFlow(t) { return String(t || '').replace(/\n{2,}/g, '\u2029').replace(/\n/g, ' ').replace(/\u2029/g, '\n').replace(/ {2,}/g, ' ').trim(); }
  function emEl(id, cls, first) {
    var el = $(id);
    if (!el) { el = document.createElement('div'); el.id = id; el.className = cls; if (first) document.body.insertBefore(el, document.body.firstChild); else document.body.appendChild(el); }
    return el;
  }
  function renderEmergency() {
    var mode = emMode(), list = mode === 'off' || document.body.className.indexOf('signage-on') >= 0 ? [] : emList();
    var big = mode === 'full' ? list.filter(function (a) { return a.takeover && !emHidden[a.id]; }) : [];
    var small = list.filter(function (a) { return big.indexOf(a) < 0; });
    var S = emEl('emStrip', 'em-strip hidden', true), F = emEl('emFull', 'em-full hidden');
    // the whole screen
    if (big.length) {
      var a = big[emBig % big.length], sf = a.srp && em.srp && em.srp[a.srp], html;
      if (a.srp) {
        var icon = sf && sf.icon === 'none' ? '' : !sf || !sf.icon || sf.icon === 'official' ? em.base + '/signage/srp/' + a.srp + '.png' : em.base + '/signage/media/' + encodeURIComponent(sf.icon);
        html = '<div class="em-srp" style="--srp:' + esc((sf && sf.color) || '#c62828') + '">' +
          '<div class="em-top">' + (a.test ? '<span class="em-tag">TEST</span>' : '') + (big.length > 1 ? '<span>' + (emBig % big.length + 1) + ' of ' + big.length + '</span>' : '') + '</div>' +
          '<div class="em-srp-main">' + (icon && em.base ? '<img src="' + esc(icon) + '" alt="" onerror="this.remove()">' : '') + '<div><h1>' + esc(SRP_NAMES[a.srp] || a.srp) + '</h1>' +
          (sf && sf.text ? '<p class="em-dir">' + esc(sf.text) + '</p>' : '') + (sf && sf.local ? '<p class="em-local">' + esc(sf.local) + '</p>' : '') + '</div></div>' +
          '<div class="em-foot">' + esc([a.area, a.sender].filter(Boolean).join(' · ')) + '</div></div>';
      } else {
        var text = (a.instruction || '') + (a.description || '');
        html = '<div class="em-box sev-' + esc(a.severity) + (text.length > 700 ? ' long' : '') + '">' +
          '<div class="em-head"><span class="em-tag">' + (a.test ? 'TEST' : '\u26a0 ALERT') + '</span><h1>' + esc(a.event) + '</h1>' +
          (big.length > 1 ? '<span class="em-cnt">' + (emBig % big.length + 1) + ' of ' + big.length + '</span>' : '') + '</div>' +
          '<div class="em-body">' + (a.instruction ? '<p class="em-ins">' + esc(emFlow(a.instruction)) + '</p>' : '') +
          (a.headline ? '<h2>' + esc(a.headline) + '</h2>' : '') +
          '<div class="em-meta">' + (a.area ? '<span><b>Area:</b> ' + esc(a.area.length > 200 ? a.area.slice(0, 200) + '\u2026' : a.area) + '</span>' : '') +
          (a.expires ? '<span><b>' + esc(emUntil(a)) + '</b></span>' : '') + '</div>' +
          (a.description ? '<p class="em-desc">' + esc(emFlow(a.description)) + '</p>' : '') + '</div>' +
          '<div class="em-foot">' + esc(a.sender || '') + '</div></div>';
      }
      html += '<button type="button" class="em-min" data-em-min="' + esc(a.id) + '" title="Show the page; the alert stays in the strip along the top">Show the page</button>';
      if (F.innerHTML !== html) F.innerHTML = html;
      F.className = 'em-full';
    } else { F.className = 'em-full hidden'; F.innerHTML = ''; }
    // the strip along the top
    if (small.length) {
      var b = small[emSmall % small.length];
      var line = '<b>' + esc(String(b.event || '').toUpperCase()) + '</b>' + (b.srp ? ' \u2014 ' + esc(SRP_NAMES[b.srp] || '') : b.headline ? ' \u2014 ' + esc(b.headline) : '') +
        (b.expires ? ' \u00b7 ' + esc(emUntil(b)) : '') + (b.area ? ' \u00b7 ' + esc(b.area) : '');
      var sig = b.id + '|' + line + '|' + small.length + '|' + emSmall;
      if (sig !== emSig) {
        emSig = sig;
        S.className = 'em-strip sev-' + (b.srp ? 'Extreme' : b.severity);
        S.innerHTML = '<span class="em-ico">' + (b.test ? 'TEST' : '\u26a0') + '</span><div class="em-run"><span>' + line + '</span></div>' +
          (small.length > 1 ? '<span class="em-cnt">' + (emSmall % small.length + 1) + '/' + small.length + '</span>' : '');
        var run = S.querySelector('.em-run'), sp = run.firstChild;
        if (sp.offsetWidth > run.clientWidth) {      // too long: crawl (two copies, so it loops)
          sp.innerHTML = line + '<span class="em-gap"></span>' + line; sp.className = 'em-move';
          sp.style.animationDuration = Math.max(12, sp.offsetWidth / 2 / (window.innerWidth / 14)) + 's';
        }
      }
    } else if (S.className.indexOf('hidden') < 0) { S.className = 'em-strip hidden'; S.innerHTML = ''; emSig = ''; }
  }
  function onEmergency(d) {
    var before = (em.alerts || []).map(function (a) { return a.id; }).join('|');
    em = d || { alerts: [] };
    if ((em.alerts || []).map(function (a) { return a.id; }).join('|') !== before) { emBig = 0; emSmall = 0; }
    renderEmergency();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-em-min]');
    if (b) { emHidden[b.getAttribute('data-em-min')] = true; renderEmergency(); }
  });
  setInterval(function () {   // several at once: take turns; drop the ones that have ended
    var l = emList(), big = 0, small = 0;
    for (var i = 0; i < l.length; i++) { if (l[i].takeover && emMode() === 'full' && !emHidden[l[i].id]) big++; else small++; }
    if (big > 1) emBig++;
    if (small > 1) emSmall++;
    renderEmergency();
  }, 12000);
  document.addEventListener('dash:config', function () { setTimeout(renderEmergency, 0); });

  function connect() {
    if (window.EventSource) {
      var es = new EventSource('/events');
      es.addEventListener('tick', function (e) { onTick(JSON.parse(e.data)); });
      es.addEventListener('pp', function (e) { onPP(JSON.parse(e.data)); });
      es.addEventListener('pco', function (e) { onPCO(JSON.parse(e.data)); });
      es.addEventListener('live', function (e) { onLive(JSON.parse(e.data)); });
      es.addEventListener('planOverride', function (e) { onPlanOverride(JSON.parse(e.data)); });
      es.addEventListener('emergency', function (e) { onEmergency(JSON.parse(e.data)); });
      es.addEventListener('alertState', function (e) { alertState = JSON.parse(e.data) || {}; renderAlerts(); emit('dash:alertState', alertState); });
      es.addEventListener('shure', function (e) { onShure(JSON.parse(e.data)); });
      es.addEventListener('prodcom', function (e) { onProdcom(JSON.parse(e.data)); });
      es.addEventListener('spl', function (e) { onSpl(JSON.parse(e.data)); });
      es.addEventListener('chat', function (e) { onChat(JSON.parse(e.data)); });
      es.addEventListener('ppctl', function (e) { emit('dash:ppctl', JSON.parse(e.data)); });
      es.addEventListener('mainpp', function (e) { onMain('pp', JSON.parse(e.data)); });
      es.addEventListener('mainlive', function (e) { onMain('live', JSON.parse(e.data)); });
      es.addEventListener('mainpco', function (e) { onMain('pco', JSON.parse(e.data)); });
      es.addEventListener('mainprodcom', function (e) { onMain('pc', JSON.parse(e.data)); });
      es.addEventListener('mainstatus', function (e) { onMain('st', JSON.parse(e.data)); });
    } else {
      // Very old browsers: poll instead
      var lastPP = '', lastPCO = '', lastLive = '', lastShure = '', lastPC = '', lastSpl = '', lastChat = '', lastEm = '';
      setInterval(function () {
        var x = new XMLHttpRequest();
        x.open('GET', '/api/state');
        x.onload = function () {
          var s = JSON.parse(x.responseText);
          onTick(s.tick);
          var a = JSON.stringify(s.pp); if (s.pp && a !== lastPP) { lastPP = a; onPP(s.pp); }
          var b = JSON.stringify(s.pco); if (s.pco && b !== lastPCO) { lastPCO = b; onPCO(s.pco); }
          var c = JSON.stringify(s.live); if (s.live && c !== lastLive) { lastLive = c; onLive(s.live); }
          var d = JSON.stringify(s.shure); if (s.shure && d !== lastShure) { lastShure = d; onShure(s.shure); }
          var f = JSON.stringify(s.prodcom); if (s.prodcom && f !== lastPC) { lastPC = f; onProdcom(s.prodcom); }
          var g = JSON.stringify(s.spl); if (s.spl && g !== lastSpl) { lastSpl = g; onSpl(s.spl); }
          var hc = JSON.stringify(s.chat); if (s.chat && hc !== lastChat) { lastChat = hc; onChat(s.chat); }
          var he = JSON.stringify(s.emergency); if (s.emergency && he !== lastEm) { lastEm = he; onEmergency(s.emergency); }
          if (s.mainpp) onMain('pp', s.mainpp); if (s.mainlive) mainLive = s.mainlive; if (s.mainpco) mainPco = s.mainpco;
          if (s.mainprodcom) mainPC = s.mainprodcom; if (s.mainstatus) mainSt = s.mainstatus;
        };
        x.send();
      }, 500);
    }
  }

  var x = new XMLHttpRequest();
  x.open('GET', '/api/config');
  x.onload = function () { try { var c = JSON.parse(x.responseText); for (var k in c) cfg[k] = c[k]; } catch (e) {} layoutSig = ''; timerSig = ''; applyMobile(); applyLayout(); renderHeader(); renderItems(); renderTeams(); renderMics(); renderTranscript(); renderSpl(); renderAlerts(); renderChat(); renderCompose(); renderMain(); applyTextSize(); applyPageSize(); emit('dash:config', { cfg: cfg, view: V() }); };
  x.send();

  connect();
  // When Services Live isn't running, each page chooses how the order of service scrolls
  // Settings → Pages → Scroll speed (pixels per 40 ms; pauses in 40 ms ticks: 200 = 8 s)
  var SPEEDS = { slow: { step: 0.5, top: 200, bottom: 160 }, normal: { step: 1, top: 200, bottom: 160 },
                 fast: { step: 2, top: 125, bottom: 100 }, faster: { step: 3, top: 75, bottom: 60 } };
  function orderSpeed() { return SPEEDS[V().orderScrollSpeed] || SPEEDS.normal; }
  function speedOf(k) { return function () { return SPEEDS[V()[k]] || SPEEDS.normal; }; }
  function orderScroll() { var m = V().orderScroll; return m === 'loop' || m === 'manual' ? m : 'bounce'; }
  autoScroll($('itemsWrap'), { enabled: function () { return !itemsLive; }, upSpeed: 6, mode: orderScroll, speed: orderSpeed });
  autoScroll($('teamsWrap'), { mode: function () { return scrollModeOf('teamScroll'); }, speed: speedOf('teamScrollSpeed') });
  autoScroll($('camWrap'), { mode: function () { return scrollModeOf('notesScroll'); }, speed: speedOf('notesScrollSpeed') });
  autoScroll($('micsWrap'));
  setInterval(function () { renderClock(); renderTimers(); renderStatus(); renderMain(); }, 200);
  applyLayout(); renderClock(); renderTimers(); renderItems();

  // The dashboard is a fixed, full-screen layout: undo any scroll the browser makes (e.g. when a chat box gets focus)
  window.addEventListener('scroll', function () { if (/ mobile( |$)/.test(' ' + document.documentElement.className + ' ')) return; if (window.scrollX || window.scrollY) window.scrollTo(0, 0); });

  // Mouse pointer: visible while it moves, hidden after 3 seconds without movement
  var idleTimer = null;
  function wakeCursor() {
    toggleClass(document.body, 'idle-cursor', false);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { toggleClass(document.body, 'idle-cursor', true); }, 3000);
  }
  ['mousemove', 'mousedown', 'wheel', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, wakeCursor, { passive: true }); });
  wakeCursor();

  // Fresh page every night at 3am keeps long-running TV browsers healthy
  var loadedAt = Date.now();
  setInterval(function () { var d = new Date(); if (d.getHours() === 3 && Date.now() - loadedAt > 3600e3) location.reload(); }, 60000);
})();

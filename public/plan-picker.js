/* Show a different plan on this screen for a while: click the plan name in the header. Only this screen (and page)
   changes; other screens, Services Live and the analytics keep the scheduled plan. Asks for the Controls PIN, if one is set. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var box = null;
  function close() { if (box) { box.parentNode.removeChild(box); box = null; } }
  function send(body, done) {
    var x = new XMLHttpRequest();
    x.open('POST', '/api/plans/pick'); x.setRequestHeader('Content-Type', 'application/json'); x.setRequestHeader('X-Dashboard-Control', '1');
    x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} done(x.status, j); };
    x.onerror = function () { done(0, { error: 'Can’t reach the dashboard server' }); };
    x.send(JSON.stringify(body));
  }
  function open() {
    close();
    box = document.createElement('div'); box.className = 'pp-back';
    box.innerHTML = '<div class="pp" role="dialog" aria-label="Show a different plan"><header><span>Show a different plan on this screen</span><button type="button" data-close>✕</button></header><div class="pp-body">Loading…</div></div>';
    document.body.appendChild(box);
    box.addEventListener('click', function (e) { if (e.target === box || e.target.closest('[data-close]')) close(); });
    var body = box.querySelector('.pp-body');
    var x = new XMLHttpRequest(); x.open('GET', '/api/plans');
    x.onload = function () {
      var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
      if (x.status !== 200) { body.innerHTML = '<div class="pp-msg">' + esc(j.error || 'Planning Center isn’t connected') + '</div>'; return; }
      var hours = [1, 2, 4, 8], def = j.defaultHours || 4;
      if (hours.indexOf(def) < 0) hours.push(def);
      var html = '';
      var mine = window.__dashPick ? window.__dashPick() : null, cur = mine ? mine.planId : j.current;
      html += '<div class="pp-note">Only this screen changes. Other screens, Services Live and the service analytics stay on the scheduled plan.</div>';
      if (mine) html += '<div class="pp-note">This screen shows a plan picked by hand until ' + esc(new Date(mine.until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })) + '.</div>' +
        '<div class="pp-row"><button type="button" data-clear>Back to the scheduled plan now</button></div>';
      html += '<div class="pp-row"><span>Show the plan I pick for</span><select data-for>' + hours.sort(function (a, b) { return a - b; }).map(function (h) {
        return '<option value="' + h + '"' + (h === def ? ' selected' : '') + '>' + h + ' hour' + (h === 1 ? '' : 's') + '</option>'; }).join('') +
        '<option value="midnight">until midnight</option></select><span>then back to the schedule.</span></div>';
      if (j.needPin) html += '<div class="pp-row"><span>Controls PIN</span><input type="password" inputmode="numeric" autocomplete="off" placeholder="Controls PIN" data-pin></div>';
      html += '<div class="pp-msg" data-msg></div>';
      var last = null;
      j.plans.forEach(function (p) {
        if (p.serviceType !== last) { html += '<div class="pp-st">' + esc(p.serviceType || 'Service type ' + p.stId) + '</div>'; last = p.serviceType; }
        var d = p.sortDate ? new Date(p.sortDate) : null;
        html += '<button type="button" class="pp-plan' + (String(p.planId) === String(cur) ? ' cur' : '') + (p.past ? ' past' : '') + '" data-plan="' + esc(p.planId) + '" data-st="' + esc(p.stId) + '">' +
          '<span>' + esc([p.dates, p.series, p.title].filter(Boolean).join(' · ') || 'Plan ' + p.planId) + '</span>' +
          '<small>' + (String(p.planId) === String(cur) ? 'showing now' : String(p.planId) === String(j.current) ? 'scheduled' : d ? esc(d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : '') + '</small></button>';
      });
      if (!j.plans.length) html += '<div class="muted">No plans found in the watched service types.</div>';
      body.innerHTML = html;
      var msg = body.querySelector('[data-msg]');
      var go = function (req) {
        var pin = body.querySelector('[data-pin]');
        if (pin && !pin.value) { msg.textContent = 'Enter the Controls PIN first'; pin.focus(); return; }
        req.pin = pin ? pin.value : '';
        send(req, function (st, r) {
          if (st === 200) { if (window.__dashSetPick) window.__dashSetPick(req.clear ? null : r.pick); close(); return; }
          if (r.needPin && !body.querySelector('[data-pin]')) msg.insertAdjacentHTML('beforebegin', '<div class="pp-row"><span>Controls PIN</span><input type="password" inputmode="numeric" autocomplete="off" placeholder="Controls PIN" data-pin></div>');
          if (r.needPin) { var p2 = body.querySelector('[data-pin]'); p2.value = ''; p2.focus(); }
          msg.textContent = r.error || ('Error ' + st);
        });
      };
      body.addEventListener('click', function (e) {
        if (e.target.closest('[data-clear]')) return go({ clear: true });
        var b = e.target.closest('[data-plan]'); if (!b) return;
        var f = body.querySelector('[data-for]').value;
        go(f === 'midnight' ? { planId: b.getAttribute('data-plan'), stId: b.getAttribute('data-st'), until: 'midnight' } : { planId: b.getAttribute('data-plan'), stId: b.getAttribute('data-st'), hours: Number(f) });
      });
    };
    x.send();
  }
  $('planTitle').addEventListener('click', open);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
})();

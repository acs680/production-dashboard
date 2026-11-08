/* Crew Chat page: pick your name and position once, then read and send messages by channel. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const COLORS = { red: '#ff4d4f', amber: '#ffb020', orange: '#ff8a1f', yellow: '#ffd60a', green: '#34d17a',
                   blue: '#4ea1ff', purple: '#c77dff', white: '#ffffff', pink: '#ff6fb5', teal: '#2dd4bf' };
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem('chat.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem('chat.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const key = s => String(s == null ? '' : s).trim().toLowerCase();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const color = c => COLORS[key(c)] || (/^#[0-9a-f]{3,8}$/i.test(c) ? c : COLORS.blue);

  let conf = null, data = { channels: [], messages: [] }, me = store.get('me', null), pin = store.get('pin', '');
  let tab = store.get('tab', null), seen = store.get('seen', {});
  const myIds = new Set(store.get('mine', []));

  // ------------------------------------------------------------ who are you
  function showWho(err) {
    $('app').classList.add('hidden'); $('who').classList.remove('hidden');
    $('whoName').value = (me && me.name) || '';
    const pos = conf.positions || [];
    $('whoPos').innerHTML = ['<option value="">Choose…</option>', ...pos.map(p => `<option>${esc(p)}</option>`), '<option value="__other">Other…</option>'].join('');
    if (me && me.position) {
      if (pos.includes(me.position)) $('whoPos').value = me.position;
      else { $('whoPos').value = '__other'; $('whoPosOther').value = me.position; }
    }
    $('whoPosOtherWrap').classList.toggle('hidden', $('whoPos').value !== '__other');
    $('whoPinWrap').classList.toggle('hidden', !conf.needPin);
    $('whoPin').value = pin || '';
    $('whoErr').textContent = err || '';
    $('whoName').focus();
  }
  $('whoPos').addEventListener('change', () => $('whoPosOtherWrap').classList.toggle('hidden', $('whoPos').value !== '__other'));
  $('who').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('whoName').value.trim();
    const position = $('whoPos').value === '__other' ? $('whoPosOther').value.trim() : $('whoPos').value;
    if (!name) return ($('whoErr').textContent = 'Enter your name');
    if (conf.needPin) {
      const r = await post('check-pin', { pin: $('whoPin').value.trim() });
      if (!r.ok) return ($('whoErr').textContent = r.error || 'Wrong PIN');
      pin = $('whoPin').value.trim(); store.set('pin', pin);
    }
    me = { name, position }; store.set('me', me);
    showApp();
  });
  $('change').addEventListener('click', () => showWho());

  // ------------------------------------------------------------ chat
  async function post(route, body) {
    try {
      const r = await fetch('/api/chat/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard-Chat': '1' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      return r.ok ? { ok: true, ...j } : { ok: false, status: r.status, error: j.error || `Error ${r.status}` };
    } catch { return { ok: false, error: 'Can’t reach the dashboard. Are you on the church network?' }; }
  }
  function showApp() {
    $('who').classList.add('hidden'); $('app').classList.remove('hidden');
    $('meName').textContent = me.name; $('mePos').textContent = me.position || '';
    render(); $('text').focus();
  }
  function channelsList() { return data.channels.length ? data.channels : conf.channels; }
  function render() {
    const chans = channelsList();
    if (!tab || !chans.some(c => key(c.name) === key(tab))) tab = chans[0] && chans[0].name;
    // Tabs with unread counts
    $('tabs').innerHTML = chans.map(c => {
      const unread = key(c.name) === key(tab) ? 0 : data.messages.filter(m => key(m.channel) === key(c.name) && m.at > (seen[key(c.name)] || 0) && !myIds.has(m.id)).length;
      const on = key(c.name) === key(tab);
      return `<button type="button" data-ch="${esc(c.name)}" class="${on ? 'on' : ''}" style="${on ? `background:${color(c.color)}` : `border-color:${color(c.color)}55`}">` +
             `${esc(c.name)}${unread ? `<span class="badge">${unread}</span>` : ''}</button>`;
    }).join('');
    const msgs = data.messages.filter(m => key(m.channel) === key(tab));
    const list = $('list'), atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.innerHTML = msgs.length ? msgs.map(m => {
      const d = new Date(m.at), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return `<div class="msg${myIds.has(m.id) ? ' mine' : ''}${m.urgent ? ' urgent' : ''}"><div class="who">${esc(m.name)}${m.position ? ` <i>${esc(m.position)}</i>` : ''}${m.campus && m.campus !== conf.campus ? ` <i class="campus">${esc(m.campus)}</i>` : ''}<time>${t}</time></div>` +
             `<div class="txt">${m.urgent ? '<span class="tag">URGENT</span> ' : ''}${esc(m.text)}</div></div>`;
    }).join('') : `<div class="empty">No messages in ${esc(tab || 'this channel')} yet.</div>`;
    if (atBottom || !render.done) list.scrollTop = list.scrollHeight;
    render.done = true;
    if (tab) { seen[key(tab)] = Date.now(); store.set('seen', seen); }
    store.set('tab', tab);
  }
  $('tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-ch]'); if (!b) return;
    tab = b.dataset.ch; render.done = false; render(); $('text').focus();
  });
  $('compose').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('text').value.trim(); if (!text) return;
    $('send').disabled = true;
    const r = await post('send', { channel: tab, name: me.name, position: me.position, text, urgent: $('urgent').checked, pin });
    $('send').disabled = false;
    if (!r.ok) {
      if (r.status === 401) { pin = ''; store.set('pin', ''); return showWho('The chat PIN has changed. Enter the new one.'); }
      $('sendErr').textContent = r.error; $('sendErr').classList.remove('hidden');
      return;
    }
    $('sendErr').classList.add('hidden');
    myIds.add(r.message.id); store.set('mine', [...myIds].slice(-200));
    $('text').value = ''; $('urgent').checked = false; $('text').focus();
    render();   // the message may have arrived before this reply; show it as yours
  });

  // Live updates: only chat (and the server's heartbeat), not every dashboard update
  function connect() {
    const es = new EventSource('/events?only=chat,tick');
    es.addEventListener('chat', e => {
      data = JSON.parse(e.data);
      if (!data.enabled) { $('app').classList.add('hidden'); $('who').classList.add('hidden'); $('off').classList.remove('hidden'); return; }
      $('off').classList.add('hidden');
      if (me && !$('app').classList.contains('hidden')) render();
    });
    es.addEventListener('tick', () => { $('conn').className = 'conn ok'; });
    es.onerror = () => { $('conn').className = 'conn bad'; };
  }

  fetch('/api/chat/config').then(r => r.json()).then(c => {
    conf = c;
    if (!c.enabled) { $('off').classList.remove('hidden'); connect(); return; }
    if (me && (!c.needPin || pin)) showApp(); else showWho();
    connect();
  }).catch(() => { document.body.innerHTML = '<div class="center"><div class="card"><h1>Crew Chat</h1><p class="err">Can’t reach the dashboard. Are you on the church network?</p></div></div>'; });
})();

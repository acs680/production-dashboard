/*
 * Sennheiser EW-DX receivers (EM 2, EM 2 Dante, EM 4 Dante) over Sennheiser Sound Control Protocol v2 (SSCv2):
 * HTTPS + JSON on port 443, HTTP basic auth with the user "api" and the 3rd-party password set in Sennheiser
 * Control Cockpit or WSM (Access → 3rd party access → Secure (SSCv2)). Paths from Sennheiser's EW-DX OpenAPI 1.7:
 *   /api/device/identity                      { product, serial, ... }
 *   /api/channel/{n}                          { name, mute, ... }               n = 0..3 (404 past the last channel)
 *   /api/channel/{n}/signalStrengthIndicator  { value }  RSSI in dBm (-107..0)
 *   /api/transmitters                         [{ id, transmitter }]           the channels with a transmitter linked
 *   /api/transmitters/{n}/battery             { type, lifetime (minutes), gauge (%) }   422 when none is linked
 * The receivers use their own self-signed certificate, so it isn't checked (only for these receivers).
 * Readings are polled (like the Shure ones) and handed to the dashboard in the same shape as Shure channels.
 */
'use strict';
const https = require('https');

function createSennheiser(o) {
  // o: { receivers: () => [{ host }], password: () => string, pollMs, onChange(), log(msg) }
  const agent = new https.Agent({ keepAlive: true, maxSockets: 4, rejectUnauthorized: false });
  const rx = new Map();   // host -> { host, ok, error, product, serial, chans: Map(n -> {...}), namesAt, busy }

  function get(host, path, password, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      const req = https.request({ host, port: 443, path, method: 'GET', agent, timeout: timeoutMs,
        headers: { Accept: 'application/json', Authorization: 'Basic ' + Buffer.from('api:' + (password || '')).toString('base64') } }, res => {
        let b = '';
        res.on('data', d => { b += d; if (b.length > 200000) req.destroy(); });
        res.on('end', () => {
          if (res.statusCode === 200) { try { resolve(b ? JSON.parse(b) : null); } catch { reject(new Error('the receiver sent something that isn’t JSON')); } }
          else { const e = new Error(`HTTP ${res.statusCode}`); e.status = res.statusCode; reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('no answer within ' + timeoutMs / 1000 + ' seconds'), { code: 'TIMEOUT' })));
      req.on('error', reject);
      req.end();
    });
  }
  // Plain-English reasons
  function why(e) {
    if (e.status === 401) return 'wrong 3rd-party password (user "api")';
    if (e.status === 403) return 'the receiver refused: use the 3rd-party ("api") password, not the device password';
    if (e.code === 'ECONNREFUSED') return 'nothing answers on port 443: check the IP address, and that Access → 3rd party access → Secure (SSCv2) is on (Control Cockpit or WSM)';
    if (e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' || e.code === 'TIMEOUT' || e.code === 'ETIMEDOUT') return 'can’t reach it (check the IP address and network)';
    return e.message;
  }

  async function pollOne(r) {
    if (r.busy) return;
    r.busy = true;
    const pw = o.password();
    try {
      if (!r.product) { const id = await get(r.host, '/api/device/identity', pw); r.product = (id && id.product) || 'EW-DX'; r.serial = (id && id.serial) || ''; }
      // Channels and their names: found once, names refreshed every 15 s
      if (!r.namesAt || Date.now() - r.namesAt > 15e3) {
        for (let n = 0; n < 4; n++) {
          try { const c = await get(r.host, `/api/channel/${n}`, pw); const ch = r.chans.get(n) || {}; ch.name = (c && c.name) || ''; r.chans.set(n, ch); }
          catch (e) { if (e.status === 404 || e.status === 422) { for (let m = n; m < 4; m++) r.chans.delete(m); break; } throw e; }
        }
        r.namesAt = Date.now();
      }
      let linked = null;
      try { const t = await get(r.host, '/api/transmitters', pw); linked = new Set((Array.isArray(t) ? t : []).filter(x => x && x.transmitter).map(x => Number(x.id))); }
      catch (e) { if (e.status !== 404) throw e; }
      for (const [n, ch] of r.chans) {
        try { ch.rssi = Number((await get(r.host, `/api/channel/${n}/signalStrengthIndicator`, pw) || {}).value); } catch { ch.rssi = null; }
        ch.linked = linked ? linked.has(n) : true;
        if (ch.linked) {
          try { const b = await get(r.host, `/api/transmitters/${n}/battery`, pw) || {}; ch.battery = { gauge: b.gauge, lifetime: b.lifetime, type: b.type }; }
          catch (e) { if (e.status === 422) { ch.linked = false; ch.battery = null; } else throw e; }
        } else ch.battery = null;
        ch.at = Date.now();
      }
      if (!r.ok) o.log(`Sennheiser receiver connected: ${r.host} (${r.product}${r.serial ? ' ' + r.serial : ''}, ${r.chans.size} channel${r.chans.size === 1 ? '' : 's'})`);
      r.ok = true; r.error = '';
    } catch (e) {
      const msg = why(e);
      if (r.ok !== false || r.error !== msg) o.log(`Sennheiser receiver ${r.host}: ${msg}`);
      r.ok = false; r.error = msg; r.product = r.product || '';
      if (e.status === 401 || e.status === 403) r.product = '';   // try identity again once the password is fixed
    } finally { r.busy = false; o.onChange(); }
  }

  function sync() {   // follow the receiver list in the settings
    const want = new Set(o.receivers().map(x => String(x.host || '').trim()).filter(Boolean));
    for (const h of [...rx.keys()]) if (!want.has(h)) rx.delete(h);
    for (const h of want) if (!rx.has(h)) rx.set(h, { host: h, ok: null, error: '', product: '', serial: '', chans: new Map(), namesAt: 0, busy: false });
  }
  let timer = null;
  function start() {
    sync();
    if (!rx.size) return;
    const tick = () => { sync(); for (const r of rx.values()) pollOne(r); };
    tick();
    timer = setInterval(tick, Math.max(1000, o.pollMs || 2000));
  }

  // In the dashboard's wireless shape (the same as Shure channels)
  function channels() {
    const out = [];
    for (const r of rx.values()) for (const [n, ch] of r.chans) {
      const fresh = r.ok && ch.at && Date.now() - ch.at < 20e3, on = !!(fresh && ch.linked);
      const g = ch.battery && Number(ch.battery.gauge);
      out.push({ id: `${r.host}:${n + 1}`, host: r.host, channel: n + 1, model: r.product || 'EW-DX', vendor: 'Sennheiser',
        name: ch.name || `${r.host} ch ${n + 1}`, online: !!fresh, txOn: on,
        battBars: on && Number.isFinite(g) ? Math.max(0, Math.min(5, Math.ceil(g / 20))) : null,
        battMinutes: on && ch.battery && Number.isFinite(Number(ch.battery.lifetime)) && Number(ch.battery.lifetime) > 0 ? Math.round(Number(ch.battery.lifetime)) : null,
        battCharge: on && Number.isFinite(g) ? Math.round(g) : null, battType: on && ch.battery ? ch.battery.type || '' : '',
        rfDbm: on && Number.isFinite(ch.rssi) ? ch.rssi : null });
    }
    return out;
  }
  function receivers() { return [...rx.values()].map(r => ({ host: r.host, connected: !!r.ok, model: r.product || 'EW-DX', vendor: 'Sennheiser', error: r.error || '' })); }

  // Settings → Test: who is it, and how many channels / transmitters
  async function test(host, password) {
    try {
      const id = await get(host, '/api/device/identity', password, 4000);
      let n = 0, names = [];
      for (; n < 4; n++) { try { const c = await get(host, `/api/channel/${n}`, password, 4000); names.push((c && c.name) || `ch ${n + 1}`); } catch { break; } }
      return { ok: true, model: (id && id.product) || 'EW-DX', message: `Reachable: ${(id && id.product) || 'EW-DX receiver'}${id && id.serial ? ' (' + id.serial + ')' : ''}. Channels: ${names.join(', ') || 'none'}` };
    } catch (e) { return { ok: false, message: `${host}: ${why(e)}` }; }
  }

  return { start, channels, receivers, test, stop: () => clearInterval(timer) };
}

module.exports = { createSennheiser };

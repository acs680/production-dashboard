/*
 * Weather for weather layers: current conditions and a daily forecast, from the National Weather Service
 * (api.weather.gov: free, no key, United States). The location is a latitude,longitude set in the content area.
 *
 * - Read only while a screen shows a weather layer (screens ask /api/signage/weather), every 30 minutes at most;
 *   the last good forecast is kept if a refresh fails.
 * - points/{lat},{lon} gives the forecast addresses (kept); forecast gives day/night periods (-> days with high and
 *   low), forecast/hourly the current hour (-> now). Each gets a simple kind for the icon (design.js draws them).
 */
'use strict';
const UA = 'WorshipDashboard-signage/1.0 (information display weather)';
const EVERY = 30 * 60e3;
const BASE = process.env.SIGNAGE_NWS_BASE || 'https://api.weather.gov';   // (a stand-in in tests)

// "Chance Rain Showers" -> 'rain'; icons: sun, moon, partly, partly-night, cloud, rain, storm, snow, fog, wind
function kindOf(text, day) {
  const t = String(text || '').toLowerCase();
  if (/thunder|t-storm|tstorm/.test(t)) return 'storm';
  if (/snow|flurr|sleet|ice|freezing|wintry|blizzard/.test(t)) return 'snow';
  if (/rain|shower|drizzle/.test(t)) return 'rain';
  if (/fog|haze|smoke|mist|dust/.test(t)) return 'fog';
  if (/wind|breez|blustery/.test(t) && !/cloud|sun|clear/.test(t)) return 'wind';
  if (/partly|mostly sunny|mostly clear|few clouds|partly cloudy|mostly cloudy/.test(t)) return day === false ? 'partly-night' : 'partly';
  if (/cloud|overcast/.test(t)) return 'cloud';
  return day === false ? 'moon' : 'sun';
}

function createWeather(o) {
  // o: { config: () => content.weather ({ lat, lon }), fetchWithTimeout, log }
  let data = null, at = 0, error = '', busy = null, urls = null, urlsFor = '';
  const where = () => { const c = o.config() || {}, lat = Number(c.lat), lon = Number(c.lon); return Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? `${lat.toFixed(4)},${lon.toFixed(4)}` : ''; };
  const get = async u => {
    const r = await o.fetchWithTimeout(u, { headers: { 'User-Agent': UA, Accept: 'application/geo+json' } }, 15000);
    if (r.status === 404) throw new Error('the National Weather Service has no forecast for that place (it covers the United States)');
    if (!r.ok) throw new Error('the National Weather Service answered HTTP ' + r.status);
    return r.json();
  };
  async function refresh(force) {
    const w = where();
    if (!w) { data = null; error = ''; return; }
    if (!force && data && data.where === w && Date.now() - at < EVERY) return;
    if (busy) return busy;
    busy = (async () => {
      try {
        if (!urls || urlsFor !== w) {
          const p = (await get(BASE + '/points/' + w)).properties || {};
          if (!p.forecast) throw new Error('no forecast for that place');
          const rl = (p.relativeLocation && p.relativeLocation.properties) || {};
          urls = { forecast: p.forecast, hourly: p.forecastHourly, place: [rl.city, rl.state].filter(Boolean).join(', ') }; urlsFor = w;
        }
        const [f, h] = await Promise.all([get(urls.forecast), urls.hourly ? get(urls.hourly).catch(() => null) : null]);
        const periods = (f.properties && f.properties.periods) || [];
        const days = [];
        for (let i = 0; i < periods.length && days.length < 7; i++) {
          const pd = periods[i];
          if (!pd.isDaytime) { if (i === 0) days.push({ date: pd.startTime, hi: null, lo: pd.temperature, text: pd.shortForecast, kind: kindOf(pd.shortForecast, false), night: true }); continue; }
          const nt = periods[i + 1] && !periods[i + 1].isDaytime ? periods[i + 1] : null;
          days.push({ date: pd.startTime, hi: pd.temperature, lo: nt ? nt.temperature : null, text: pd.shortForecast, kind: kindOf(pd.shortForecast, true), pop: (pd.probabilityOfPrecipitation || {}).value ?? null });
        }
        const hp = h && h.properties && h.properties.periods && h.properties.periods[0];
        const nowP = hp || periods[0];
        data = { where: w, place: urls.place, unit: (nowP && nowP.temperatureUnit) || 'F', at: Date.now(),
          now: nowP ? { temp: nowP.temperature, text: nowP.shortForecast, kind: kindOf(nowP.shortForecast, nowP.isDaytime), wind: [nowP.windSpeed, nowP.windDirection].filter(Boolean).join(' ') } : null,
          days };
        at = Date.now();
        if (error) o.log('Weather: working again');
        error = '';
      } catch (e) {
        if (error !== e.message) o.log('Weather: ' + e.message);
        error = e.message; at = Date.now() - EVERY + 5 * 60e3;   // try again in 5 minutes; keep the last good data
        if (/no forecast|404/.test(e.message)) urls = null;
      } finally { busy = null; }
    })();
    return busy;
  }
  // For screens: what we have now (and a refresh in the background when it's old)
  async function forScreens() {
    const first = refresh(false).catch(() => {});
    if (!data && where()) await Promise.race([first, new Promise(r => setTimeout(r, 8000))]);   // the first time: wait for it (a little)
    return data && data.where === where() ? { ok: true, place: data.place, unit: data.unit, at: data.at, now: data.now, days: data.days } : { ok: false, error: error || (where() ? 'loading' : 'no location set') };
  }
  async function test(lat, lon) {
    const saved = o.config, w = { lat, lon };
    o.config = () => w; urls = null; data = null;
    try { await refresh(true); return data ? { ok: true, message: `Works: ${data.place || 'that place'}, now ${data.now ? data.now.temp + '°' + data.unit + ' ' + data.now.text : '?'}` } : { ok: false, message: error || 'no forecast' }; }
    finally { o.config = saved; urls = null; data = null; at = 0; }
  }
  return { forScreens, refresh, test };
}

module.exports = { createWeather, kindOf };

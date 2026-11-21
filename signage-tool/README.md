# Signage tool

Digital signage and emergency alerts for information screens: pictures, videos, announcements, web pages,
upcoming calendar events, a clock with the next service and rehearsal times, and emergency alerts (National
Weather Service, any CAP feed, or alerting platforms that push webhooks, such as Emergent).

It's its own program, separate from the production dashboard. It can run on the dashboard's computer or another
one. The dashboard (optional) shows its player on its pages during off-hours and gives it the next service times.

```
signage TVs ───────────────► signage tool  :8090/signage          (always signage)
dashboard TVs ─ off-hours ─► signage tool  :8090/signage          (in a frame over the dashboard page)
signage tool ── every minute ─► production dashboard /api/dashboard/plan-times   (next service times)
alert feeds / webhooks ────► signage tool
```

## 1. Install and run
1. Install **Node.js 18 or newer** (LTS) from https://nodejs.org. No other packages are needed.
2. Copy this `signage-tool` folder to the computer that will run it (or leave it inside the dashboard's folder).
3. Start it:
   - Windows: double-click `start-windows.bat`. To start it at boot, add a shortcut to it in `shell:startup`.
   - Mac: double-click `start-mac.command`. To start it at login, add it under System Settings → General → Login Items.
   - Or run `node server.js` (`--port=8091` for another port).
4. Open `http://<this computer's IP>:8090/signage/admin`. The first visit creates the content area's password
   (its own, not the dashboard's).
5. Under **This signage tool**, enter the **production dashboard address** (e.g. `http://192.168.1.10:8080`) and press
   Test. This only gives the bottom bar the next service and rehearsal times; leave it empty without a dashboard.
6. In the dashboard: Settings → Pages → *Off-hours signage* → **Signage tool address**:
   `http://<this computer's IP>:8090` (an address the TVs can open, not localhost), then turn it on per page.

Settings are in `config.json` next to `server.js` (port, dashboard address, hashed password; made on the first run,
see `config.example.json`). Content, pictures, videos and webhook secrets are in `data/`. Neither is in git: back up
`config.json` and `data/` to move the tool to another computer.

**Moving from the built-in signage** (dashboards before the split kept it in their `signage/` folder): start this
tool once from the `signage-tool` folder inside the dashboard's folder and it copies `../signage` into `data/` (the
old folder is left as it was). On another computer, copy the dashboard's `signage/` folder's contents into `data/`
before the first start. Then set the password, and the Signage tool address in the dashboard. Old addresses keep
working: the dashboard sends `/signage` and `/signage/admin` on to the tool.

## 2. Content and scheduling
`http://<this computer's IP>:8090/signage/admin`
  - **Slides:** picture, video, announcement (heading + text, colors), web page, calendar list, or
    "clock + next services". Each slide can have its own length, days of the week, a time window
    (e.g. 07:00–21:00) and first/last dates. Videos play to the end unless a length is set.
  - **Pictures and videos:** drag files in (PNG, JPG, GIF, WebP, MP4, WebM; up to 2 GB each). They are kept
    in the tool's `data/` folder (not in git).
  - **Calendars:** paste an iCal (.ics) address and press Test.
    - Google Calendar: calendar settings → *Integrate calendar* → *Secret address in iCal format*
      (or the public address for a public calendar).
    - Planning Center Calendar: *Feeds* / subscribe → copy the iCal link.
    The addresses stay on the server; TVs only get the event names and times. Feeds are read every 15 minutes.
  - **Display:** default slide length, fade or cut, and what the bottom bar shows.

## 3. Screens
- **A dedicated signage TV:** open `http://<this computer's IP>:8090/signage` (always signage).
- **Dashboard pages:** the dashboard's Settings → Pages → a page → *Off-hours signage*, and how many hours before a
  service it gives the screen back (default 12). It also stays off while Services Live is running. To test a page,
  add `?signage=1` to its address (`?signage=0` turns it off).
- If the dashboard pages are opened over https, give the tool an https address too (browsers won't show an http
  page inside an https one).

## 4. Emergency alerts
In the content area, *Emergency alerts* → On, then add sources:

- *National Weather Service* (free, no key): a state (`TN`), county/zone codes (`TNC001`, `TNZ062`, from
  alerts.weather.gov), or the building's `latitude,longitude`.
- *Other CAP feed*: any CAP 1.2 address (county EMA, IPAWS public feed, ATOM or GeoJSON). For statewide or national
  feeds, *Only areas containing* keeps alerts whose area or SAME/FIPS code matches (e.g. `Anderson, 047001`).
- Choose the lowest level to show, and which alerts fill the whole screen (default: severe or extreme happening
  now, i.e. warnings); you can also list events that always fill the screen, and events never to show.
  Everything else runs in a strip along the top. Cancelled, expired, test and exercise messages are left out.
- *Webhook*: for alerting systems that only **push** (a school or district mass-notification platform with a
  "webhook" or "CAP endpoint" setting) instead of publishing a feed. Add *Webhook*, Save, and copy the address
  it shows (`…/api/signage/cap-webhook/<secret>`) into the platform's webhook setting. Choose **CAP** as the
  format if the platform offers it; its own JSON or form fields work too (title / message / severity / location
  and similar names are found automatically; *Its own JSON fields* maps any others, e.g.
  `event=alert.type, description=alert.body`). Instead of the secret in the address, the platform may send it
  as an `X-Webhook-Token` or `Authorization: Bearer` header to `…/api/signage/cap-webhook`.
  - An **all clear** or cancel message takes the alert down (a CAP Cancel, or the platform's own message
    saying cancel / all clear / ended / resolved). Otherwise it shows until it expires, or for *Show an alert with
    no end time for* (60 minutes by default). *Take down what it sent* clears it by hand.
  - A message with no level counts as *No level given* (Severe by default, which fills the screen).
  - Test and drill messages are left out unless *Test and drill messages → Show, marked TEST*: turn that on
    while setting up, send a test from the platform, and press *Check* (or watch *Right now*).
  - Pushed alerts are kept in `data/pushed-alerts.json`, so a restart doesn't lose one mid-emergency.
  - *New secret* changes the address (the old one stops working); give the platform the new one.
  - *Only these alert types* limits what this webhook shows. Use it whenever the platform has silent alerts:
    a webhook doesn't say whether an alert is silent, and a silent alert must never appear on a public screen.
  - **The platform has to be able to reach this computer from the internet.** Don't port-forward 8090: that
    would put the whole content area on the internet. Open only the webhook path, over https:
    - **A Cloudflare Tunnel you already have** (e.g. the one the paging bridge uses for Emergent): the tunnel
    can send to any computer on the network, not just the one it runs on. In Cloudflare Zero Trust →
    Networks → Tunnels → that tunnel → *Public hostnames*, add a hostname (e.g. `signage-alerts.<domain>`)
    with **Path** `^/api/signage/cap-webhook/` and **Service** `http://<this computer's IP>:8090`. Give this
    computer a reserved IP address. If a WAF / custom rule only lets webhook POSTs through, add this path to it.
    Put `https://signage-alerts.<domain>` in *This signage tool's public address*.
    - Tailscale Funnel: turn on Funnel for the tailnet in the Tailscale admin console, then on this computer run
    `tailscale funnel --bg --set-path /api/signage/cap-webhook http://127.0.0.1:8090/api/signage/cap-webhook`
    and put `https://<computer-name>.<tailnet>.ts.net` in *This signage tool's public address*.
    Then open the webhook address in a browser from a phone off the network: it should say
    "Signage alert webhook". Any other address on that hostname should not reach the signage tool.
- **Emergent (E3)**: both of its webhook formats are understood. Add a second webhook in Emergent's *Webhook*
  Power-Up next to any existing one (e.g. the paging bridge's), with:
  - the URL: the webhook address from the content area;
  - format **E3 Standard** (or CAP Standard: both work);
  - **Notify on alert** and **Notify on end** both on. The alert stays on screen until Emergent says it has
    ended (24 hours at most; *Take down what it sent* clears it sooner). A type change replaces it, and late
    or repeated webhooks are ignored;
  - *Groups & alerts*: only the alert types meant for everyone to see, never silent ones. Also list those
    types in *Only these alert types*;
  - the username / password / extra header fields can stay empty: the secret is in the address (filling them
    in does no harm).
  Emergent's messages carry the alert type and group but no text or level: the screen shows the type (e.g.
  *Lockdown*) and the group as the area, at *No level given* (Severe fills the screen). Drills show only with
  *Test and drill messages → Show, marked TEST*.
- *Test: strip* / *Test: whole screen* puts a clearly marked test on every signage screen for 2 minutes.
- Screens check every 15 seconds. Alerts appear on `/signage` and on dashboard pages while they're showing
  signage (not over the production dashboard during a service). The feed addresses and webhook secrets stay on the server.

## 5. Light on the computer
The TVs ask for the slide list once a minute and alerts every 15 seconds; pictures and videos are plain files.
Nothing is fetched when no calendars or alert feeds are added. `GET /health` answers `{"ok":true}` for monitoring.

## Testing
```bash
node test/run.js
```
Runs the tool on a spare port against temporary data and checks sign-in, content, the player's data, the dashboard
service times, and the alert webhooks (CAP, Emergent, the platform's own JSON, all clears, drills, restarts).

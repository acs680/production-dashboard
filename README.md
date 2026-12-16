# Worship Dashboard

One full-screen page for the TVs. It replaces the separate browser windows and the NDI clock feed:

- **Countdown clocks** come straight from ProPresenter's network API. The TV draws the numbers itself,
  so there is no video stream over wifi. If wifi drops for a few seconds, the clocks keep counting on
  their own and show a "signal lost" note.
- **Order of service** comes from Planning Center Services, with the live item highlighted (NOW / NEXT)
  from PCO Live.
- **Scheduled positions** come from the plan's team members, grouped by team. Unconfirmed people show in
  italics with a `?`. People who declined are hidden.
- **Mic assignments** come from Planning Center (see step 4).
- The **ProPresenter stage message** shows as a banner across the top.
- A **"Service starts in"** clock is computed from the plan's service time in Planning Center. It keeps
  working even when ProPresenter is offline.

```
 TVs (wifi, any browser) ──►  this server  ──►  ProPresenter API (LAN)
                                           └──►  Planning Center API (internet)
```

## Settings page (no file editing needed)
Open `http://<server-IP>:8080/settings` in a browser on a laptop, phone or tablet on the church network.
Every option in this README can be changed there with switches, lists and dropdowns. The dropdowns are
filled from your real Planning Center, ProPresenter, ProdCom and audio devices.

- **First visit:** you create the settings password. Anyone on the network can open the page, so pick
  something only your team knows. Forgot it? Remove the `"admin"` section from `config.json` and open
  the page again.
- **Save & apply** writes `config.json` and restarts the dashboard in about a second. The TVs update by themselves.
- **Test connection** buttons check ProPresenter, Planning Center, ProdCom, each Shure receiver and ffmpeg.
- **Logo:** under **General**, choose a picture (PNG with a transparent background looks best; JPEG, WebP
  and SVG work too). It shows to the left of the dashboard name on every page, in a small, medium or
  large size. Big pictures are shrunk when you choose them. Other campuses get it with the rest of the settings.
- **SPL calibration:** type what your reference meter reads and click Set.
- **Backups:** every save keeps the previous settings (the 30 most recent) in `config-backups/`.
  Restore any of them under **Password & backups**.
- Secrets (the Planning Center secret, the ProdCom key) are never shown again once saved. Leave the box
  blank to keep the saved one.
- Turn on **Show advanced settings** for rarely needed options such as polling intervals and ports.

You can still edit `config.json` by hand if you prefer; the rest of this README describes each setting.

## 1. Install
1. Choose an always-on computer on the church network. The ProPresenter computer works well.
2. Install **Node.js LTS** from https://nodejs.org. No other packages are needed.
3. Copy this folder onto that computer, then copy `config.example.json` to `config.json`.

To preview the dashboard with sample data before setting anything up, run `node server.js --demo`
and open http://localhost:8080.

## 2. Turn on the ProPresenter API
1. In ProPresenter (7.9 or later), open **Settings → Network** and check **Enable Network**.
2. Note the **Port** number and put it in `config.json` under `propresenter.port`.
3. If the dashboard runs on a different computer from ProPresenter, set `propresenter.host` to the
   ProPresenter computer's IP address. Give that computer a reserved or static IP.

`propresenter.timers` chooses which clocks to show and in what order. Leave it as `[]` to show every
timer. You can also list names and rename them:
```json
"timers": ["Service Countdown", { "name": "Countdown 2", "label": "Sermon" }]
```

## 3. Connect Planning Center
1. Go to https://api.planningcenteronline.com/oauth/applications and choose **Personal Access Tokens → New**.
   Use an account that can see Services.
2. Paste the Application ID and Secret into `pco.appId` and `pco.secret`.
3. Run `node server.js --list-service-types`, then copy the right ID into `pco.serviceTypeId`.

The dashboard picks the next upcoming plan by itself. After the last service time it keeps showing that
plan for `holdHours`. Set `pco.teams` (for example `["Band", "Production"]`) to limit which teams appear.

**Several service types and specific plans:** the dashboard can choose from more than one service type,
and from specific plans you list by ID. It always shows whichever has the next scheduled service.
```json
"serviceTypeIds": ["1652030", "1652044"],
"planIds": ["81234567"]
```
- `serviceTypeIds`: for each one, the dashboard looks at its next upcoming plans. `serviceTypeId` still
  works and counts as one more. Run `node server.js --list-service-types` to see the IDs.
- `planIds`: specific plans, such as a special event. A plan's ID is the number at the end of its address
  in Planning Center, e.g. `.../plans/81234567`. Plans can be in any service type; the dashboard finds which
  one by itself.

It checks all of them every `planPollMinutes` (default 60), and re-picks every minute from what it already
has, so it switches on time. While a service is under way, and for `holdHours` after that plan's last
service time, it stays on that plan before moving to the next one. With only one service type and no plan
IDs, the dashboard picks that type's next plan the same way as before.

**Showing a different plan for a while:** click the plan name in a page's header. A list of recent
and upcoming plans from the watched service types opens. Pick one, and how long to show it (1 to 8
hours, or until midnight). Only **that screen and page** changes: the header shows **PLAN OVERRIDE - THIS SCREEN - until
…**, and every other TV, Services Live, the Controls, keyword alerts and the service analytics stay on the
scheduled plan. When the time is up, that screen goes back to the scheduled plan by itself; to go back
sooner, click the plan name again and choose **Back to the scheduled plan now**. If a Controls PIN is set,
picking a plan or going back asks for it every time. The default length is `pco.manualPlanHours` (4),
under Settings → Planning Center. The choice is kept in that browser, so it survives a reload.

**Every screen (Producer):** on a page with **Plan override on every screen** turned on (Settings → Pages;
the Producer page has it on), the picker also offers **every screen**. Every screen that hasn't picked its
own plan then shows it, with **PLAN OVERRIDE - EVERY SCREEN - until …** in the header, until the time is
up or the producer chooses **Back to the scheduled plan on every screen**. Screens with their own pick
keep it. Services Live, the Controls, keyword alerts and the service analytics still stay on the scheduled
plan. It's kept in `plan-override-all.json`, so it survives a restart.

To see the exact plan note and item note category names for your service types, run
`node server.js --list-note-categories`.

**Item notes:** any item note in the plan shows under its item in the Order of Service, with the note's
category as a small amber tag. Items without notes look the same as before. To show only some
categories, list them in the order you want:
`"itemNoteCategories": ["Audio", "Lighting"]`. To turn item notes off, set `"showItemNotes": false`.

The token stays on the server. It is never sent to the TVs.

## 4. Mic assignments
Set `mics.source` to match how your church enters mic assignments in Planning Center:

| source | How it reads them |
|---|---|
| `team` (default) | Everyone on the team named in `mics.team`. The position is the mic name, e.g. *HH 1 → Hannah*. |
| `positions` | Any position, on any team, whose name matches `mics.positionPattern`. |
| `note` | A plan note in the category `mics.noteCategory`, with one mic per line, like `HH 1 - Hannah`. |
| `none` | Hides the panel. |

## 4a. Team pages
Each team has its own page. Open the right address on each team's TV:

| Page | Address | Out of the box it shows |
|---|---|---|
| Worship | `http://<server-IP>:8080/` | Everything, using the older `pco` settings (`itemNoteCategories`, `teams`), plus every plan note. |
| Sound | `/sound` | Audio/Sound item and plan notes, Band + Audio teams, mics with Shure, SPL meter. |
| Media | `/media` | Media/Slides/Lyrics notes, Media team. |
| Lighting | `/lighting` | Lighting notes, Lighting team. |
| Video | `/video` | Cameras notes, Video team, Camera Notes panel. |
| Producer | `/producer` (or `/production`) | Big ProdCom transcript, every note, mics, SPL meter. |

Each page has its own settings in the `"views"` section of `config.json`. Leave a setting out and the page
uses its default.

| Setting | What it does |
|---|---|
| `title` | Text after the dashboard name in the header, e.g. `"Sound"`. |
| `itemNotes` | `false` hides item notes on this page. |
| `itemNoteCategories` | Item note categories to show, in this order. `[]` or `["*"]` = all. |
| `showTeam`, `teams`, `teamTitle` | The team panel: whether to show it, which teams (`[]` = all), and its heading. |
| `planNoteCategories`, `planNotesTitle` | Plan notes shown above the team. `[]` = none, `["*"]` = all. The panel only appears when the plan has a matching note. |
| `showOrder` | `false` hides the Order of Service. |
| `showMics` | Show the Mic Assignments panel (with Shure battery and signal). |
| `spl` | Show the SPL meter. |
| `splBoxes` | This page's own SPL boxes, same format as `spl.boxes`. Leave it out to use `spl.boxes`. |
| `transcript` | ProdCom transcript: `false`, `"strip"` (along the bottom) or `"panel"` (big left column). |
| `transcriptChannels`, `transcriptLines` | Which ProdCom channels (`[]` = all) and how many lines. |
| `timers` | ProPresenter timers to show, by name, in this order. `[]` = all. |
| `showVideoCountdown`, `showServiceCountdown` | The Video Remaining and "Service in" clocks. Setting `"showServiceCountdown": false` at the top of `config.json` turns the built-in service clock off on every page. The service clock counts down to each service time in Planning Center, then up while the service is on, then down to the next one. A service ends at its end time in Planning Center; without one, after `serviceLength` minutes (75), but always `serviceLead` minutes (15) before the next service so its countdown shows. With Services Live, End of Service ends it right away, and while Live is still running it keeps counting up. Both are under Settings → General. |
| `showStageMessage`, `showPlanTimes` | The stage message banner and the plan times in the header (call times, rehearsals, services: finished ones drop off and NOW and NEXT always show. Service times always show too: later call times and rehearsals that don't fit fold into "+N more", which lists them on hover, and if the services still don't fit one by one they share one chip, e.g. "Services Sun 9:00 · 10:30 AM · 12:00 PM"). |

Example: a Sound page with its own SPL boxes, only the Audio and Stage ProdCom channels, and just the
Sermon timer:
```json
"views": {
  "sound": {
    "itemNoteCategories": ["Audio"],
    "teams": ["Band", "Audio"],
    "spl": true,
    "splBoxes": [
      { "type": "slow", "weighting": "C", "limit": 95, "label": "Mains" },
      { "type": "leq", "weighting": "A", "minutes": 15, "limit": 92 }
    ],
    "transcript": "strip",
    "transcriptChannels": ["Audio", "Stage"],
    "timers": ["Sermon"]
  }
}
```
**Plan notes on the worship dashboard:** they're on by default (`"planNoteCategories": ["*"]`). To pick
categories, list them in the order you want, e.g. `"worship": { "planNoteCategories": ["Service Notes", "Cameras"] }`.
`[]` turns the panel off. With `"*"`, the Mic Assignments note is left out because it already has its own panel.

**Adding your own page:** add a section with any name, e.g. `"kids": { "title": "Kids", "teams": ["Kids"] }`,
and open `/kids`.

**One TV only:** `?spl=1` / `?spl=0` and `?transcript=1` / `?transcript=0` at the end of an address still
override that page's settings for that TV.

Category and team names must match Planning Center (capital letters don't matter). The older top-level
`"video"` section still works if it's in your file, but `views.video` takes priority.

## 4a-0. Order of service details

Each page's **Item details** (Settings → Pages → Order of service) chooses what each item shows:
**Description**, **Key** and **Length** (on by default), plus, for songs, from the song's arrangement in
Planning Center: **BPM**, **Meter** (e.g. 6/8), **Arrangement** name, **Sequence** (e.g. V1 C V2 C B C;
the item's own sequence if it was changed for this service), **Author** and **CCLI number**. For
example: BPM, meter and sequence on the Sound page; author and CCLI on the Media page.

Each page also chooses how a long order of service **scrolls when Services Live isn't running**
(Pages → Order of service → Scrolling): **Down and back** (the default), **Continuously** (a seamless
loop: the top comes around again after the last item), or **By hand** (no automatic scrolling; scroll
with a mouse, trackpad or touch). While Live runs, the list always follows the live item. The **Team** and
**Plan notes** boxes have the same three choices (under their own cards on the Pages tab).
**Scroll speed** (just under Scrolling) sets how fast the order of service moves on that page: **Slow**,
**Normal** (the default), **Fast** (twice as fast) or **Faster** (three times). Fast and Faster also shorten
the pause at the top and bottom, so a long plan comes around sooner. The **Team** and **Plan notes** cards
have their own **Scroll speed** too (hidden when that box scrolls by hand).

**Text size:** each box has its own **Text size** on its card (Settings → Pages): Order of service, Team,
Plan notes, Mics, Comms transcript and Chat, plus **Timers text size** under *Header & clocks*. Choose 75% to
200%; 100% is the normal size. It changes that box only, on that page only, so the transcript can be larger
without changing the order of service. In `config.json` it's the page's `"textSize"`, e.g.
`{ "transcript": 150, "order": 90 }` (missing boxes are 100).

## 4a-1a. Page layout

Each page's **Layout** card (Settings → Pages) is **Automatic** (the columns pages have always had) or
**Custom columns**: list the columns left to right, tick the panels each one holds (stacked top to
bottom: Order of service, Plan notes, Team, Mics, Transcript, Chat, Comms, Controls) and give each a
width (relative: 2 is twice as wide as 1). Switching to Custom starts from what the page shows now.

**Comms** and **Controls** placed in a column are always open there instead of being buttons, e.g. a
producer page with the order of service, Comms, and Controls stacked over Mics. (They still need the
page's intercom station and Controls button turned on.) Panels with nothing to show, like Plan notes
when the plan has none, step aside for the others. Clocks, the main campus strip, the SPL meter and a
transcript or chat strip along the bottom keep their own settings.

**Rows:** click **+ Add row** for up to three rows, each with its own columns, e.g. the order of service
and team on top, with Mics, Comms and Controls along the bottom. Each row has a **Height** (relative, like
width), and each column a **Row** choice to move it between rows. In `config.json`, a column's `"row"`
(1-3) picks its row and the page's `"layoutRows"` (e.g. `[1, 0.6]`) sets the heights.

**Mobile friendly:** turn on **Mobile friendly** in a page's Layout card. On a phone (any screen narrower
than 900 pixels), that page becomes one column that scrolls up and down: the clocks two across, then each
panel at its full length, in the layout's order. TVs and computers are unchanged. Add `?mobile=1` to an
address to see it on any screen, or `?mobile=0` to turn it off for one screen.

**Fits the window:** a page sizes itself from the screen's width, or from its height when the window is wider
than a TV (a browser window with its tabs, address bar and bookmarks), so everything fits without zooming. A chat
strip with no messages takes one line. **Page size** in a page's Layout card makes everything on that page larger or
smaller (e.g. a TV far away). On a screen with a keyboard, **⌘− / ⌘+** (Ctrl on Windows) on a dashboard page changes
that page's size on that screen only, and **⌘0** puts it back. Use these instead of the browser's zoom: Chrome zooms
every page on the same address together, so zooming a dashboard out also shrinks Settings. (If a page or Settings
looks tiny, press ⌘0 on it to reset Chrome's zoom.)

**Small screens:** a column never gets narrower than about 220 pixels. When a row's columns don't fit
(a phone or small laptop), that row scrolls left and right. On a TV, the columns fit as before.

## 4a-1b. Controls (ProPresenter and Services Live)

Pages can have a **Controls** button (bottom right) that opens controls in a side drawer:

- **Services Live** (Planning Center): previous / next item, or tap an item to go to it. Shows who is
  controlling Live; **Take control** (it asks first if someone else has it) and **Release control**.
  Optionally (per page, **Item notes in Services Live**), each item shows its Planning Center notes
  under it, for all note categories or only the ones you pick.
  **End of Service** is the last row, as in Live: tapping it (or Next on the last item) asks first, then
  ends the service in Live, which records its end time. It's highlighted once the service has ended, whether
  that happened here or in Live itself. Previous item from there goes back to the last item.

- **Timers**: start, stop, reset, −1 / +1 minute, and set a countdown's length (type `25` or `25:00`).
- **Stage message**: type a message and show it on the stage display, or clear it.
- **Stage layouts**: change what each stage screen shows (the layout showing now is highlighted),
  or switch every stage screen at once.
- **Slides**: previous / next, and the current presentation's slides (with pictures) to jump to.
- **Folding sections**: tap a section's title (Timers, Slides...) to fold it away; each screen remembers
  which are folded, per page.
- **Macros** and **Looks**: one tap to trigger. The live look is named above the buttons and highlighted, even when it was picked in ProPresenter itself (if it was changed there after picking, none is highlighted).
- **Props**: tap a prop to show it; it's highlighted while it's showing, and a second tap takes it off.
  **Clear all props** takes them all off.
- **Stage message presets**: one-tap stage messages (e.g. "Wrap up", "2 minutes"), set under Settings →
  ProPresenter → Controls → Stage message presets. The one showing is highlighted.
- **Messages**: ProPresenter's saved audience messages (made in ProPresenter's Messages window). Each one has a
  box for each of its text fields (e.g. {Child} in "Parent of {Child}"); type, then **Show** (or Enter).
  **Hide** takes it off. Timer and clock fields keep what's set up in ProPresenter.
- **Groups**: each section of the current song (Verse 1, Chorus, Bridge...) in order, in its color; a tap
  goes to that section's first slide. The section showing now is highlighted.
- **Video & media**: what's playing on the presentation layer with its time left, ⏪ 10 s, play / pause,
  10 s ⏩ and jump to the end.
- **Audio**: what's playing in ProPresenter's audio playlist, previous / play-pause / next, and the playlist's
  tracks to tap (the one playing is highlighted).
- **Clear**: slide, media, video input, props, messages, announcements, audio, or everything.

To turn them on:

1. **Settings → ProPresenter → Controls**: set a **Controls PIN** (at least 4 characters). With no PIN,
   controls are off everywhere.
2. **Settings → Pages**: pick a page (e.g. Producer) and turn on **Controls button**. Optionally limit
   which controls and which macros that page shows.
3. On that screen, click **Controls** and enter the PIN once. The screen remembers it until
   someone clicks **Lock this screen** or the PIN is changed.

The controls are best on a screen with a mouse or touch (the producer's computer, an iPad). Each
campus's controls run its own ProPresenter. Every action is written to the dashboard's log.

About Services Live: Planning Center lets one person control Live at a time, and the dashboard acts as
the Planning Center person whose Application ID and Secret are in Settings. That person needs
permission to control Live for the service type (in Planning Center, the same permission you'd need
to run Live yourself). Tapping an item steps through the items one at a time until it's live,
since Planning Center has no "jump to item". A campus that follows the main campus's Live can't
control Live (switch it to its own plan first).

**Pop out:** the **Pop out ↗** button on the Controls (in the drawer, or on a Controls column) opens the
controls in a window of their own, to put on a second monitor or beside other windows. It's the same
page with `?popout=controls` at the end, so it can also be bookmarked. If nothing opens, allow pop-ups for
the dashboard's address in the browser.

## 4a-2. Alerts (keywords, timers and cues)
Flash a colored border around the screen, with the alert's name in a banner at the top, when a keyword
appears in:
- the **item notes** and/or **item description** of the item that is **NOW** or **NEXT** in Planning
  Center Services Live, or
- a **chat message** or a finished **ProdCom transcript line** (for `keywordChatSeconds`, 30 by
  default; the banner shows who sent it, or the ProdCom channel).

Alerts can also be set off by a **ProPresenter timer** or by a **cue** the producer presses:
- **Timer:** pick a timer and a time (At, e.g. `2:00`). A countdown sets it off at or below that time, an
  elapsed timer at or past it, while the timer runs; it stays up until the timer is stopped or reset (or is
  dismissed), or for `keywordTimerSeconds` if that's set (Settings → Alerts → "Timer alerts stay up for"; 0 =
  until the timer is stopped or reset). In the stage message, `{item}` is the timer's name and `{text}` its time, e.g. "2:00 left".
- **Cue** (like a theatre cue light): the alert gets a tile in **Cues**, on pages with **Cues button**
  turned on (Settings → Pages; the Producer page has it on). The Cues button opens them in a drawer; put
  **Cues** in a layout column to keep them on screen, or **Pop out ↗** for a window of their own
  (`?popout=cues`). A tile fills with the cue's color while it's on and counts the pages that
  acknowledged it ("2/3 ✓"; hover for which). Cues use the Controls PIN. Tapping it shows the alert on every page that shows it; tapping again clears it. On
  those pages the banner's button reads **Acknowledge**; the producer's cue button lists the pages, with a
  ✓ by each one that acknowledged. Each cue's **Fire** setting is **One step** (tap on, tap off) or **Two
  steps**: the first tap is **STANDBY** (the banner flashes; pages acknowledge), the second is **GO** (a flashing
  banner, which clears itself after `cueGoSeconds`, 10 by default, or with a third tap). Each step has
  its own color (Standby color / GO color, e.g. orange then green). A one-step cue clears itself after
  `cueOnSeconds` (0, the default, = until it's tapped off). In `config.json`: `"cueMode": "standby",
  "standbyColor": "orange", "goColor": "green"` for two steps.

In `config.json`: `"trigger": "timer", "timer": "Sermon", "timerAt": "2:00"` or `"trigger": "cue"` (no
trigger = keywords).
- **Chat:** an urgent chat message, or the **Alert** button beside Send, on the alert's channels (`"trigger":
  "chat", "channels": ["Production"]`; none listed = all). Up for `keywordChatSeconds`, like other chat alerts.

Set them up in Settings → Alerts, or in `config.json`:
```json
"keywordAlerts": [
  { "name": "Baptism", "keywords": ["baptism", "baptize"], "sources": ["notes", "description"], "when": "both", "color": "blue" },
  { "name": "Haze", "keywords": ["haze"], "when": "now", "color": "amber", "categories": ["Lighting"] },
  { "name": "Wrap up", "keywords": ["wrap it up", "land the plane"], "sources": ["chat", "prodcom"], "channels": ["All Crew", "Director"], "color": "red" }
],
"keywordChatSeconds": 30,
"keywordItemSeconds": 60,
"keywordFlashSeconds": 0
```
- `sources`: any of `"notes"`, `"description"`, `"chat"`, `"prodcom"` (leave it out for notes only). ProdCom lines
  only count once ProdCom has finished recognizing them; words marked sensitive in ProdCom never reach alerts.
- `when` (notes and descriptions): `"now"`, `"next"` or `"both"`. NOW and chat alerts flash fast; NEXT
  alerts pulse more gently.
- `categories`: only search these item note categories. `channels`: only chat messages or ProdCom lines
  from these channels (chat channel names and ProdCom channel names can be mixed). Leave either out for all.
- `color`: red, amber, orange, yellow, green, blue, purple or white.
- `keywordFlashSeconds`: `0` flashes the whole time; otherwise flash that long, then a steady border.
- `keywordItemSeconds`: how long a note or description alert stays up after its item becomes NOW or NEXT
  (60 by default). `0` keeps it up for as long as the item is NOW / NEXT. It comes back if the item does.
- **Dismiss:** the small button under the banner clears that alert on the screens showing that page only;
  other pages keep it until it ends on its own. A page with **Dismiss clears it on every page** turned on
  (Settings → Pages; the Producer page has it on) shows **Dismiss for everyone**, which clears it on every
  page and on ProPresenter's stage display if the alert put a message or layout there. The alert can fire
  again once its item or message has passed and a new one matches.
- Each page picks which alerts it shows with `"alerts"` in its `views` section: `["*"]` = all (the
  default), `[]` = none, or a list of alert names.

**Matching** ignores capital letters and finds **whole words**: "sound" matches "sound" and "Sound," but not
"sounds" or "soundcheck". Add `*` for more: `sound*` matches words starting with sound (sounds, soundcheck),
`*check` words ending in check (soundcheck, mic check), `*sound*` sound anywhere in a word. A phrase like
`stand by` matches with any spacing. The same rule applies to the comms transcript's highlighted and hidden
words (a hidden name that should also hide its plural needs `name*`). Note and description alerts only appear while a Services Live session is running; chat
and ProdCom alerts appear any time.

### Alerts on ProPresenter's stage display

Each alert can also drive ProPresenter's stage display while it's on (Settings → Keyword alerts):

- **Stage message**: shown on the stage display, e.g. `{alert}: {item}`. `{alert}` is the alert's name,
  `{item}` the item that set it off, `{text}` the chat or transcript line.
- **Stage layout** (and **Stage screen**): switch one stage screen, or all of them, to that layout.

When the alert ends, the message is cleared and each screen goes back to the layout it had, unless
someone changed it in the meantime (then it's left alone). If several alerts with stage settings are
on at once, the one on the NOW item wins, then chat / transcript, then NEXT. This runs on the
dashboard server, once per campus (not once per TV), on that campus's ProPresenter; it doesn't need
the Controls PIN.

## 4a-3. Chat
Your team sends messages from **`http://<server-IP>:8080/chat`** on a phone, tablet or laptop; the TV
pages show them. Set it up in Settings → Chat:
- **Channels:** like rooms, e.g. All Crew, Audio, Video, Lighting, each with a color.
- **Positions:** what people pick from (Producer, FOH, Camera 1…); they can also type their own.
- **Chat PIN:** people enter it once on /chat before they can post. Strongly recommended, because
  without it anyone on the church wifi can post to the screens.
- **Clear messages after** (default 12 hours), and a **Clear all messages** button.

On /chat each person enters their name and position once (the phone remembers them), picks a channel
tab, and sends. **Urgent** messages show in red on every screen. A person can send up to 6 messages
every 15 seconds.

Each page chooses (Settings → Pages, or `views` in `config.json`):
```json
"video": { "chat": "panel", "chatChannels": ["All Crew", "Video"] }
```
`chat` is `false`, `"panel"` (a side column) or `"strip"` (along the bottom, `chatLines` lines tall).
`chatChannels`: `["*"]` = all (the default), `[]` = none, or channel names.
`"chatCompose": true` adds a message box under the chat so people can send from that page too; use it
for pages on a computer with a keyboard, such as the producer's screen. The first time, it asks for a
name, position and the chat PIN; that computer remembers them (shared with /chat in the same browser).
The channel picker only offers that page's channels. `?chat=1` / `?chat=0` on a
TV's address overrides it for that TV. Messages are kept in `chat-history.json`, so they survive restarts.

**Urgent messages flash the chat box**: an urgent message flashes the chat box, with **ALERT · name**,
on every page that shows that channel, for `chat.alertSeconds` (15 by default) or until someone clicks
the chat box. On pages where people can send, the red **Alert** button beside Send sends an urgent
message in one tap (the typed message, if any, else "Alert"), e.g. a station getting the producer's
attention. The sender's own screen doesn't flash. For a full alert (banner and colored border) on any
page, chat box or not, add an alert with the trigger **Chat** under Settings → Alerts.

## 4a-4. Campuses (optional)

A single-campus dashboard needs nothing here and works exactly as before. To run more than one
campus, open **Settings → Campuses**, type this campus's name (e.g. Main Campus) and press
**Set up campuses**. Your current ProPresenter, Planning Center service types/plans, mic, Shure,
comms transcript and SPL settings move to that campus; then add the others (e.g. Campus A, Campus B).
The Planning Center sign-in, pages, alerts and chat stay shared.

On the ProPresenter, Planning Center, Mic assignments, Shure, Comms transcript, Audio and SPL pages,
pick the campus at the top to edit its settings. A campus you haven't filled in yet uses the defaults,
so you can set up campuses at one site first and fill in the others later.

**This computer is at** chooses which campus this Mac talks to. To try another campus's settings
without changing that, start with `node server.js --campus=campus-a` (or set `DASHBOARD_CAMPUS=campus-a`),
using the campus's short id from Settings → Campuses. The TV header shows the campus name.

### Linking the campuses (one Settings page for all)

The main campus keeps every campus's settings. The other campuses' Macs join it and get their
settings from it, so you change Campus A's ProPresenter address or service type at the main campus.

1. Install [Tailscale](https://tailscale.com/download) on each campus Mac and sign them into the same
   tailnet. In the Tailscale app, note the main campus Mac's name (e.g. `main-campus-mac`) or its
   100.x.x.x address.
2. At the main campus: **Settings → Campuses → Linking the other campuses**. Type that address in
   **This computer's address** (add `:port` if the web port isn't 8080). Click **Make join code** next
   to Campus A, copy the code, and click **Save & apply**. The code is only shown until you leave the page.
3. On Campus A's Mac: install and start the dashboard as usual, open `http://localhost:8080/settings`,
   create a settings password, then **Campuses → Join a main campus**, paste the code and click **Join**.
4. Do the same for each other campus.

From then on:

- Changes saved at the main campus reach the other campuses within a few seconds (they restart by themselves).
- The main campus's Campuses page shows each campus: connected or not, how many screens are open,
  ProPresenter, Planning Center plan, transcript and SPL status.
- When you pick Campus A at the top of an equipment page at the main campus, **Test connection** runs
  on Campus A's Mac, the lists (timers, transcript channels, audio devices) come from Campus A, and the
  SPL **Calibrate now** helper shows Campus A's live readings.
- If the link drops, the campus keeps running on the last settings it got (`hub-config.json`, which
  holds secrets and is not committed), including after a restart.
- A campus's own Settings page only shows the link status, a button to the main campus's Settings,
  and **Leave** (which brings back its own settings from before it joined).
- **Unlink** at the main campus (or **Make a new join code**) stops the old code working.

Only the other campuses connect to the main campus, never the other way, and each campus has its own
key. The main campus stores only a hash of each key.

### The main campus on the other campuses' TVs (delayed)

Each linked campus gets the main campus's ProPresenter clocks, Services Live item and comms transcript,
and plays them back after that campus's **delay** (Settings → Campuses → next to each campus; default
5 minutes, 0–15). The main campus keeps 20 minutes of this, so a campus that restarts or loses the link
for a moment carries on without a gap.

- **Main campus strip**: under **Pages**, turn on **Main campus strip** for a page (e.g. Producer or
  Sound). On the other campuses' TVs that page shows a strip with the main campus's timers (pick which),
  NOW / NEXT, and the latest line from the transcript channels you choose (e.g. the director). The main
  campus's own TVs never show it. `?main=0` on a TV's address hides it for that TV.
- **Order of service: runs its own, or follows the main campus.** Next to each campus at the main campus:
  - **Runs its own** (the default): the campus shows its own service type's plan and its own Services
    Live. It doesn't need the main campus for this at all, so it keeps working if the link or the
    internet to the main campus is down.
  - **Follow the main campus's Live, delayed**: the campus shows the main campus's order of service
    and moves through it with the main campus's Services Live, behind by the delay. Its own team, mics
    and service times still come from its own plan. If the main campus can't be reached for 30 seconds,
    it goes back to its own plan by itself, and follows again when the link is back.
  - A campus can switch this for the day on its own Settings page (**Order of service today**: use the
    main campus's setting, run on our own, or follow the main campus). It applies straight away.
- **Delay buttons**: on a page with the strip, turn on **Delay buttons** to get −30s / −5s / +5s / +30s
  on the strip (needs a mouse on that screen), so the producer can line the main campus's clocks up
  with the video they're actually playing. The change applies to the whole campus straight away, is
  remembered on that Mac, and stays until **Reset** (on the strip or the campus's Settings page, which
  also has the buttons). The main campus's Campuses page shows each campus's current delay.
  If chat has a PIN, the strip's buttons ask for it the first time and that screen remembers it
  (shared with the chat box and /chat in the same browser). The campus's Settings page doesn't ask,
  since you're already signed in there. With no chat PIN, the buttons work without one.
- **Keyword alerts from the main campus**: each alert has a **Campus** choice: each campus's own notes,
  descriptions and transcript (the default), the main campus's, or both. With the main campus's, the
  alert goes off at the main campus straight away and at the other campuses when their delayed feed
  reaches that item or line, and the banner says which campus it came from. Chat alerts work on shared
  channels at every campus.
- **Chat across campuses**: under **Chat**, tick **All campuses** for a channel (e.g. All Crew).
  Messages on that channel reach every campus, labeled with the campus they came from. Other
  channels stay at their own campus.

In config.json this is a `"campuses"` list (each with `id`, `name` and its own `propresenter`,
`pco` service types/plans, `mics`, `shure`, `prodcom`, `comms`, `audio`, `spl`) plus
`"thisCampus": "main-campus"`.

### Audio between campuses

With campuses linked, they can share audio over Tailscale: e.g. the main campus's Director comms
channel to Campus A and Campus B, and their talkback back to the main campus. At the main campus:
**Settings → Audio between campuses**, then pick each campus at the top:

- **Send from …**: audio this campus shares, each an audio device and input channel (e.g. a Dante
  Virtual Soundcard channel carrying a comms channel, or a talkback mic).
- **Play at …**: play another campus's send out of an audio output here (into your comms system, a
  speaker or a headphone amp), on outputs 1–2 or on one output channel, with a volume in dB.
- **Status** shows which sends are arriving (with their level) and what each campus is playing.
- The **built-in comms transcript** can use any campus's send as a channel: pick e.g. "From Main
  Campus: Director" as the channel's audio device. Campus A then transcribes that audio itself.

Audio goes through the main campus (each campus sends its audio there, and gets what it plays from
there), so Campus A can also hear Campus B. It's speech quality (16 kHz), about 256 kbit/s per send,
and the delay is kept short: if audio piles up (clocks never match exactly, or the network hiccups),
it skips ahead rather than falling behind. If the link drops, playback stops and picks up again by itself.

**With the intercom** (Settings → Intercom):

- **Play at …** can play an **Intercom: <channel>** out of an audio output, e.g. into a hardware
  intercom, an IFB or a speaker. It's that channel as this campus hears it (other campuses too, on
  shared channels).
- **Into the intercom at …** feeds any campus's send into an intercom channel, e.g. a hardware
  partyline, a talkback mic or program audio. Everyone on that channel hears it (other campuses too,
  if the channel is shared), shown with the send's name.
- To bridge a hardware intercom both ways, do both: feed its partyline in, and play the channel out
  to it. What goes back out leaves out what came in from hardware (a "mix-minus"), so the hardware
  never hears itself echoed back.

**Watch for loops:** if the main campus's comms play into Campus A's comms and Campus A's comms are sent
back into the main campus's, people hear themselves with an echo. Send a talkback mic or a separate
(4-wire) channel back, not the mix that has the other campus in it.

## 4a-5. Intercom (built-in comms)

Talk and listen on comms channels from dashboard pages and phones. Speech quality, like a phone call
(8 kHz; each person uses about 64 kbit/s, and only while talking). **Settings → Intercom**:

- **Channels**: e.g. Stage, Audio, Video, Production. With campuses, tick **All campuses** to share a
  channel with the other campuses: everyone on it at every campus hears each other (over the campus
  link; each campus sends only its own people, so nothing echoes back).
- **Groups**: talk on several channels at once, e.g. "All" for the producer.
- **Stations**: a row per station (Producer, FOH, Camera Op...), and for each channel: — (not on it),
  **Listen**, or **Talk** (talk and listen); plus which groups it can use.
- **Intercom PIN**: asked once on each phone or screen.

**Transcript**: under Comms transcript → Built-in → Channels, pick "Intercom: <channel>" as a channel's
audio, and the transcript shows what's said on that intercom channel, with who said it.

**On a phone or laptop**: open `http://<dashboard>:8080/comms`, pick a station, type your name, Join.
**On a dashboard page**: under Pages, pick the page's **Intercom station**; a **Comms** button opens it.

**Listening in the background** (e.g. the worship dashboard in the green room): under Pages → Comms,
pick a station and **Listen in the background**. The page joins by itself, listen only (it can never
talk), with nothing on screen, at the volume you set. In the station grid, turn off **Phone page** for
stations like this so they aren't offered on /comms. Browsers play sound only after one click or tap
on the page, so the page shows "Click anywhere to turn on comms audio" until then. On a TV with no
mouse, let the browser play sound by itself (set it up once, with a mouse plugged in); the page then
starts listening on its own after every reload and restart:
- **Safari (Mac):** open the page, then Safari → Settings for This Website → Auto-Play → **Allow All
  Auto-Play** (or Safari → Settings → Websites → Auto-Play, and set the dashboard's address to it).
- **Chrome / Chromium (Mac, Windows, Raspberry Pi):** start it with
  `--autoplay-policy=no-user-gesture-required`, e.g. on a Pi:
  `chromium-browser --kiosk --autoplay-policy=no-user-gesture-required http://dashboard.local:8080/greenroom`
- **Firefox:** click the icon left of the address → Autoplay → **Allow Audio and Video**.
- A key press counts as a click too, so a keyboard, or a remote that sends key presses, works without
  any setting.

Each channel has a **TALK** button (tap to latch on, tap again for off; or hold to talk only while
pressed), **Listening / Muted**, and a volume slider. The channel shows who is talking on it. Use
headphones or a headset so the mic doesn't pick up what you hear.

**Hardware intercom, talkback mics, program audio (one campus or several)**: with the intercom on,
**Settings → Audio** (called *Audio between campuses* once campuses are set up) connects audio to it:
**Audio inputs** (a device and input channel, e.g. a hardware partyline on a Dante channel),
**Into the intercom** (feed an input into a channel; everyone on it hears it, labeled with its name)
and **Play out** (play an intercom channel out of an audio output). To bridge a hardware intercom both
ways, feed its partyline in and play the channel back out to it: what goes back out leaves out what came
in from hardware, so it never hears itself.

**Phones need the secure address to talk.** Browsers only let a page use the microphone on an https
address (or on the dashboard computer itself at http://localhost). On the normal address phones can
listen only. Under **Settings → Intercom → Secure address**, turn on **Also serve a secure address**,
click **Create a certificate**, and Save. Phones then use `https://<dashboard>:8443/comms`. The first
time, the phone warns that the certificate isn't trusted: tap **Show details → visit this website**.
For no warning at all, phones on Tailscale can use a Tailscale certificate: run `tailscale cert` on
the dashboard Mac and put its two files under Certificate file / Key file (advanced settings).

## 4a-6. Service analytics

The dashboard records each service by itself while Planning Center Services Live runs. Open
`http://<dashboard>:8080/analytics` (also linked under Settings → General):

- **Each item**: when it started, its planned length (from the plan), how long it actually ran, and
  how far over or under; going back to an item adds another line for it.
- **Sound level during each item**, for each SPL input: average (LAeq, A-weighted), loudest
  (LAFmax) and peak (LCpeak). Uncalibrated inputs show dBFS instead of dB SPL.
- **The whole service**: length (first item to last), items' actual vs planned, and the same levels.
- **Download CSV** for a spreadsheet.

- **Sound exposure** (with the SPL meter): for each service, the **attendees'** exposure (from the service's
  start time in the plan, e.g. 8:15, or when Live started if the plan has no such time, to the end of the
  service) and the **tech team's** exposure for the day (from the day's first plan time, the call time, to the
  end of the last service): LAeq and the share of the day's allowance used (**NIOSH**: 85 dB(A) for 8 hours,
  3 dB exchange; **OSHA**: 90 dB(A) for 8 hours, 5 dB exchange), amber at 80% and red at 100%. The SPL meter's
  readings are kept minute by minute for the whole day (`analytics/day-<date>.json`), not only during
  services, so both windows include walk-in and rehearsal time. The CSV has the same lines at the bottom.

A service starts when Live goes to its first item and ends when Live has been stopped for 20 minutes
or a different plan comes up, so 9:00 and 11:00 services are recorded separately. Each campus records
its own. Records are kept in the `analytics/` folder (one file per service; delete old ones any time).
Restarting the dashboard during a service (e.g. **Save & apply** in Settings) doesn't split it: the
recording, including the item that's running, carries on where it left off (kept in
`analytics/.recording.json` while a service is being recorded).

## 4b. Shure wireless battery and signal (QLXD / SLXD)
The dashboard can show RF signal bars, battery bars, and battery runtime next to each mic assignment.
It reads them straight from your QLXD4, SLXD4, or SLXD4D receivers over the network (TCP port 2202,
the same connection Wireless Workbench uses).

1. Give each receiver a fixed IP address, either set on the receiver's front panel or reserved in your router.
   The dashboard computer has to be on the same network as the receivers.
2. List the receivers in `config.json`:
   ```json
   "shure": { "receivers": [ { "host": "192.168.1.50" }, { "host": "192.168.1.51" } ] }
   ```
3. On each receiver, set the **channel name** to match the mic label in your Mic Assignments note,
   for example `HH 1` or `Headset 1`. Capital letters, spaces, and dashes don't matter when matching.
   If the names can't match, map them instead. The value is the receiver IP, then a colon, then the channel number:
   ```json
   "map": { "Pastor Headset": "192.168.1.51:1" }
   ```

What the panel shows:
- **Signal bars and battery bars.** The battery is green at 3 to 5 bars, amber at 2, and red at 1. When a
  battery is at or below `lowBatteryBars`, the whole row gets a red outline.
- **Runtime** (like `3h 10m`), when the transmitter reports it. Rechargeable Shure batteries do; AA batteries only show bars.
- **OFF** when the transmitter is turned off, and **NO RX** when the receiver can't be reached.
- Receiver channels that aren't in this week's mic assignments are listed under **Other wireless**.
  To hide them, set `"showUnassigned": false`.


### Sennheiser EW-DX (EM 2, EM 2 Dante, EM 4 Dante)
Battery (percent and time left), battery type and signal strength from Sennheiser EW-DX receivers, shown
next to each mic exactly like the Shure ones (matched by channel name; the "Other wireless" list and the
low-battery outline work the same). It uses Sennheiser Sound Control Protocol v2 (HTTPS on port 443).

1. In **Sennheiser Control Cockpit** (or WSM), open each receiver's **Access** settings, turn on **3rd party
   access → Secure (SSCv2)** and set a **3rd-party password** (10+ characters, upper and lower case, a
   number and a symbol). Use the same one on every receiver. The username is always `api`.
2. In Settings → **Wireless mics** → **Sennheiser receivers**, enter that password and each receiver's IP
   address. Each one shows **Reachable** (with its model) or why not; **Test** lists its channels.
3. Name each receiver channel like its mic label (e.g. "HH 1"), as with Shure.

In `config.json`: `"shure": { "sennheiser": [{ "host": "192.168.1.60" }] }` and
`"sennheiser": { "password": "..." }` (a secret: never shown again in Settings). The receivers use their own
self-signed certificate, which the dashboard accepts for these receivers only.

## 4c. ProdCom live transcript
The dashboard can show ProdCom's live intercom transcript, color-coded by channel the same way ProdCom
shows it. It uses ProdCom's Application API on your local network.

1. In ProdCom, open **Settings → Application API**, turn on **Enable Application API**, and note the port
   (default 24480). To check that it's running, open `http://localhost:24480/docs` on that machine.
2. Add this to `config.json`. Set `host` to the IP address of the Mac or iPad running ProdCom, or keep
   `127.0.0.1` if the dashboard runs on the same Mac:
   ```json
   "prodcom": { "enabled": true, "host": "192.168.1.60", "port": 24480 }
   ```
3. If you turned on **Require Authentication** in ProdCom, also add `"apiKey": "<your key>"`.

**Where it shows:**
- **Production page:** open `http://<server-IP>:8080/production` on the booth TV. The transcript is the big
  left panel, next to the Order of Service and Mic Assignments, with the clocks across the top.
- **Worship dashboard:** set `"showOnDashboard": true` to add a strip along the bottom showing the latest
  few lines (`dashboardLines`, default 4).
- **Per TV:** add `?transcript=1` or `?transcript=0` to a TV's address to turn the transcript on or off for
  just that TV. This overrides `config.json`. For example, `http://<server-IP>:8080/?transcript=1`.

**Choosing channels:** `"channels": ["Director", "Audio"]` shows only those channels. Use ProdCom's channel
names (capital letters don't matter). Leave it as `[]` to show every channel. Private channels you leave
out of the list never reach the TVs.

**Keywords:** keywords set to highlight in ProdCom are highlighted in their ProdCom color. Words marked
**sensitive** in ProdCom are replaced with asterisks on every channel, before the text is sent to the TVs.

## 4c-2. Built-in comms transcript (instead of ProdCom)

The dashboard can transcribe your comms itself, with Apple's on-device speech engine. It runs offline
on the dashboard's Mac (macOS 14 or newer; macOS 26 recommended, the same as ProdCom). On macOS 26 it
uses Apple's newest engine (SpeechAnalyzer): live words appear straight away, then the corrected
sentence replaces them. On macOS 14–15 it uses Apple's on-device dictation, with the same live-then-final
behavior.

**Settings → Comms transcript → Transcript from: Built-in.** Then:

- **Channels**: one per comms channel. Pick the audio device (Dante Virtual Soundcard, USB interface,
  line-in...) and which of its channels carries that comms channel. The 🔊 button checks it has sound.
  Or pick an **Intercom** channel (e.g. "Intercom: Stage") to transcribe the built-in intercom: it hears
  exactly what someone listening to that channel hears (other campuses too, on shared channels), and each
  line says who was talking (e.g. "Rachel: we're ready").
  Each channel is transcribed separately and color-coded on the TVs, the same as ProdCom.
- **Noise gate** (per channel, optional): if hiss, hum or pops make a quiet channel show "…" as if someone
  were talking, set a gate level in dBFS. Below it, the speech engine gets silence instead, so it finishes
  the line. **Levels now** under the channels shows each channel's level live: note it while nobody talks
  and while someone does, and set the gate in between (e.g. noise at -70, speech at -35: try -55).
  Short pops don't open it (it needs 30 ms above the level), it stays open 0.9 s after speech, and the
  first word isn't cut off. Blank = off. A line still showing "…" after 4 quiet seconds is closed.
- **Keywords**: highlight a word on the TVs, or hide it (shown as `****`). It can apply to every
  channel or just one. Keyword alerts (flashing border) work from this transcript too: choose
  "ProdCom" under Look in.
- **Word replacements**: whenever the engine hears a word or phrase, show another instead (e.g.
  `pastor john` → `Pastor Jon`). Whole words only and capitals don't matter. A replacement can apply
  to one channel only. The engine is also told to expect the replacement words, and the
  **Names to expect** list, so it spells them right more often.
- **Export / Clear**: save this computer's transcript as a text file with times, or clear it from
  every screen. The transcript is kept in `comms-history.json`, so it survives restarts.

The first time, the dashboard builds a small helper for Apple's speech engine (`bin/transcriber`). This
needs Apple's command line tools once. If the check says they're missing, run:

```bash
xcode-select --install
```

then click **Build now** (or run `node server.js --build-transcriber`). The first time it listens,
the Mac asks to allow **Speech Recognition** for the program running the dashboard (usually Terminal);
click Allow.

To see exactly what Apple's engine sends for one channel (live words and corrected lines, with times),
stop the dashboard and run this with the device and channel from Settings (e.g. device 2, channel 1, for 30 seconds):

```bash
node server.js --test-transcriber 2 1 30
```

Everything else works the same as with ProdCom: the transcript strip and panel on pages,
**Channels sent to the TVs**, keyword alerts, and the other campuses' main campus strip.

## 4d. SPL meter
The production page can show up to 6 sound level boxes, each with its own reading type and warning limit.
The audio comes from an input on the dashboard computer: line-in, a USB interface, or Dante Virtual
Soundcard. The TVs only receive the numbers.

**1. Install ffmpeg** (free), which the dashboard uses to read the audio input:
- Mac: install Homebrew from https://brew.sh, then run `brew install ffmpeg`.
- Windows: run `winget install ffmpeg`.

**2. Find your audio device:**
```
node server.js --list-audio-devices
```
On a Mac, use the number in [brackets] under "AVFoundation audio devices", for example `"device": "2"`.
On Windows, use the name in quotes. Set `channel` to the input your measurement mic is on. For Dante
Virtual Soundcard, that's the DVS channel the mic is routed to in Dante Controller.

On a Mac, the first time the dashboard starts the SPL meter, macOS asks whether Terminal can use the
microphone. Click **Allow**. If you missed it, turn it on under System Settings → Privacy & Security →
Microphone.

**3. Set up the boxes** in `config.json`:
```json
"spl": {
  "enabled": true,
  "device": "2",
  "channel": 1,
  "calibration": 0,
  "boxes": [
    { "type": "fast", "weighting": "A", "limit": 100 },
    { "type": "slow", "weighting": "C", "limit": 105 },
    { "type": "leq",  "weighting": "A", "minutes": 15, "limit": 96 },
    { "type": "leq",  "weighting": "A", "minutes": 30, "limit": 94 },
    { "type": "max",  "weighting": "A", "minutes": 15, "limit": 102 },
    { "type": "peak", "weighting": "C", "limit": 125 }
  ]
}
```

**Several measurement mics:** list up to 4 audio inputs, each with its own device, channel and
calibration, then say which input each box reads with `"input"`. (The Settings page does all of this
under SPL meter → Audio inputs.)
```json
"spl": {
  "enabled": true,
  "inputs": [
    { "id": "foh",   "name": "FOH",   "device": "2", "channel": 1, "calibration": 118.5 },
    { "id": "stage", "name": "Stage", "device": "2", "channel": 2, "calibration": 112.0 }
  ],
  "boxes": [
    { "type": "leq",  "weighting": "A", "minutes": 15, "limit": 96, "input": "foh" },
    { "type": "fast", "weighting": "A", "limit": 100, "input": "stage" }
  ]
}
```
Inputs on the same device share one capture, each reading its own channel. To see how many channels
a device has and where the signal is, use **Test** next to the input in Settings, or run
`node server.js --test-audio 2` (with your device number or name). If an input is set to a channel the
device doesn't have, it shows "The device only has N channels" instead of a level.

A box without `"input"` reads the first input. Without `"inputs"`, `device`, `channel` and `calibration`
describe the one input, as before. With more than one input, each box on the TV shows its input's name,
and the SPL status lists each input separately.

| type | What it shows |
|---|---|
| `fast` | Level with Fast response (125 ms). This is the usual "live" reading. |
| `slow` | Level with Slow response (1 s), which is steadier. |
| `leq` | Average level over the last `minutes` (1 to 60), e.g. LAeq 15 min. |
| `max` | Highest Fast level in the last `minutes`. |
| `peak` | Highest instantaneous peak in about the last second, e.g. LCpeak. |

`weighting` is `A`, `C`, or `Z` (flat). Each box turns **amber** when it's within `warnMargin` dB of its
`limit` (default 3) and **red** at or above the limit. To rename a box, add `"label": "Mains"`. An Leq or
max box shows "filling 4 of 15 min" until it has a full window of audio.

**4. Calibrate.** The input only knows digital levels, so `calibration` is the number of dB added to every
reading to turn it into real SPL. Either:
- **With an acoustic calibrator** (94 dB at 1 kHz): put it on the mic and change `calibration` until a
  `slow` box reads 94.0.
- **With a trusted SPL meter:** play steady pink noise, hold the meter next to the measurement mic, and
  change `calibration` until the dashboard matches it.

Restart the dashboard after each change. Don't change the input gain after calibrating, because any gain
change shifts every reading by the same amount. If the SPL box shows **INPUT CLIPPING**, the input gain is
too high for accurate readings, so turn it down and calibrate again.

Use a measurement mic (a flat, omnidirectional mic), not a vocal mic. The A and C filters follow the
IEC 61672 standard closely, but overall accuracy depends on the mic and the calibration. This is a
monitoring tool, not a certified sound level meter.

**Where it shows:** always on the production page. To also show it on the worship dashboard, set
`"showOnDashboard": true`. To turn it on or off for just one TV, add `?spl=1` or `?spl=0` to that TV's address.


### Exposure for the day ("Exposure since")
Rolling **Leq** and **Max** boxes cover up to the last 60 minutes. For someone's exposure over a whole
day, e.g. the sound tech from a 6:30 call time to the end of the last service, add a box with the reading
**Exposure since**:
- **Since** (a time of day, e.g. `06:30`) and **For** (hours, e.g. `7`): it starts adding up at that time
  every day, stops after that many hours, and keeps showing the day's result until the next start.
- It shows the running **LAeq** (or LCeq / LZeq) since then, how far into the period it is, and, with a
  **Dose standard**, the share of the day's allowance used so far: **NIOSH** (85 dB(A) for 8 hours, 3 dB
  exchange rate; the hearing-safety recommendation, the default) or **OSHA** (90 dB(A) for 8 hours, 5 dB
  exchange rate; the US legal minimum). The bar fills toward 100%; the box turns amber at 80% and red at 100%
  (or at its dB limit, if it has one).
- Under the dose: **On pace for …% by** the end of the period (the dose so far scaled to the whole period; the
  box turns amber as soon as the pace reaches 100%, before the dose itself does), and the **Safe average**:
  the average level that would use up exactly the allowance over the period (NIOSH: 85 + 10·log10(8 / hours),
  e.g. 85.6 dB(A) for 7 hours; OSHA: 90 + 16.6·log10(8 / hours), e.g. 91.0 dB(A)). Staying below it keeps
  the day under 100%.
- The totals are kept in `spl-exposure.json`, so saving settings or restarting doesn't reset the day (time
  while the dashboard is off isn't counted; the box says "from …" if the meter started late).
- It measures at the meter's microphone, not at anyone's ears: a mic at front of house is a good stand-in
  for the person at the desk. The dose needs a calibrated input.

In `config.json`: `{ "type": "dose", "weighting": "A", "since": "06:30", "hours": 7, "standard": "niosh" }`.

## 4e. Off-hours signage (the signage tool)
When nothing is scheduled for a while, a page can turn into an information display: slides, videos,
announcements, web pages, calendar events and emergency alerts, with the next service and rehearsal times
along the bottom. That comes from the **signage tool**, a separate program in the `signage-tool` folder
that runs on this computer or another one. Its content, schedules and alerts are edited there, with its own
password. See **[signage-tool/README.md](signage-tool/README.md)** to install it.

- **Connect them:** Settings → Pages → *Off-hours signage* → **Signage tool address**, e.g.
  `http://192.168.1.10:8090` (an address the TVs can open). Then turn on *Show signage off-hours* for each
  page, and set how many hours before a service it gives the screen back (default 12). It also stays off
  while Services Live is running, and when Planning Center can't be reached.
- **A playlist per page:** the signage tool can have playlists for different screens (its *Screens and
  playlists*). *Signage playlist* on a page picks one by its short name (as in its link, e.g. `lobby`); empty
  shows every slide.
- **To test a page:** add `?signage=1` to its address (`?signage=0` turns it off).
- **Service times and timers for the tool:** the tool reads the next service and rehearsal times from
  `http://<server-IP>:8080/api/dashboard/plan-times`, and ProPresenter's timers (for its countdowns) from
  `/api/dashboard/pp-timers` (set the dashboard's address in the tool's content area). Both are read only.
- **Old addresses:** `http://<server-IP>:8080/signage` and `/signage/admin` go on to the tool.
- **Moving from the built-in signage:** your content in the `signage/` folder is kept; the signage tool copies it
  on its first start (see its README).

### Emergency alerts during services
Off-hours signage gives the screen back before a service, but emergency alerts can still show on a page
during the service. Settings → Pages → *Emergency alerts* (per page):

- **Off** (the default): nothing.
- **Strip along the top:** every alert the signage tool has (weather warnings, CAP feeds, Emergent E3, SRP
  actions, its Test alerts) shows in a colored strip across the top of the page: red for extreme, orange for
  severe, yellow for moderate, blue for the rest. Several alerts take turns; long text crawls.
- **Strip and full screen:** the alerts the signage tool fills its screens with (warnings happening now, its
  "always full screen" list, SRP actions like Lockdown or Shelter) fill this page instead; the rest go in
  the strip. On a screen with a mouse or touch, **Show the page** moves a full-screen alert to the strip on
  that screen only.

It needs the **Signage tool address** (above), even if no page uses off-hours signage; the dashboard server
checks the tool every 15 seconds, so an alert appears within about 15 seconds. When the page is showing
off-hours signage, the signage tool shows the alert itself. Alerts go away by themselves when the tool
clears them or they expire. Use the signage tool's Test buttons to try it.

## 4f. Band director (Yamaha TF)
A page for balancing the band director and musician talkback mics (e.g. a keys or guitar BD mic, the drummer's
mic) with the RESI band director feed. They all go into a Yamaha TF (TF1, TF3, TF5 or TF-RACK), which merges
them into one channel for the SQ. **Who owns what:** the page moves the TF's input faders and mutes (the trims);
the SQ's band director channel stays the master, and nothing here touches the SQ.

**Set it up:** Settings → **Band director**.
- **Yamaha TF:** the mixer's IP address (on the TF: SETUP → NETWORK). The TF must be on the same network as this
  computer. **Test connection** asks the mixer its model and the names of your inputs, and changes nothing.
  **Status** shows whether the dashboard is connected.
- **Sources:** one row per TF input: a name, the TF input number (1-40), Local mic or RESI feed, a range (± dB)
  and a home level. The input number can stay blank until you know it; that source shows on the page but can't
  be moved. The dashboard only ever reads and changes the inputs listed here.
- **Range:** the page can move a fader only this far either side of its level in the preset recalled last (its
  home level before any preset). A level changed on the TF itself still shows, with a note when it's outside the
  range.
- **Presets** (e.g. Local only, Merge, RESI only): a level and On/Muted for each source; *Leave* doesn't change
  that source. **Copy the TF now** fills a preset from the mixer as it is. Presets are saved per campus; pick
  service types on a preset to offer it only for those services (none picked = every service).
- **The page:** turn on *Band director page*, then open `http://<this computer>:8080/band` on a phone, tablet or
  computer. Each change asks for the **Controls PIN** once per device (Settings → ProPresenter → Controls); *Lock
  this device* forgets it. A page can also get a **Band ↗** button that opens it in a window (Settings → Pages →
  Controls → *Band button*).

**On the page:** a strip per source with its level, a meter (the input's level before the fader), a fader with
−/+ half-dB buttons, and Mute; preset buttons across the top. Moving a fader on the TF shows up on the page
within a moment.

**Match now** (shown when there's a RESI feed and a local mic): tap it while the RESI director and a local director
talk normally. It listens for 6 seconds, compares RESI with the loudest local mic (input level plus fader), and
suggests one change to RESI, within its range. Nothing changes until you tap **Apply**. It never adjusts on its
own. The TF's meter scale isn't published, so treat the suggestion as a starting point and trust your ears.

**The protocol:** Yamaha's remote control text protocol on TCP port 49280 (`get`/`set`
`MIXER:Current/InCh/Fader/Level`, `…/Fader/On`, `…/Label/Name`, meters with `mtrstart MIXER:Current/InCh/PreFader 100`,
the same request Bitfocus Companion uses; 126 on the meter is 0 dB).

**If the meters stay empty** while the faders work, look in the dashboard's log window. "Yamaha TF: meters
arriving" means the meters are working. If it says "no meter readings after asking for them", the message also
quotes the last line the mixer sent that the dashboard didn't use. Send that line to whoever maintains the
dashboard. The mixer announces changes made on it to connected programs, and the dashboard reads the values again every 8
seconds in case it misses one. The TF allows a limited number of remote connections; close other remote apps
(e.g. Companion) if the test says the connection was refused. Keep the TF's firmware up to date (Yamaha's TF
firmware page).

**Without the mixer:** `node tools/fake-tf.js` runs a stand-in TF on this computer (port 49280; its test controls
are listed at the top of the file). Set the TF address to `127.0.0.1` to try the page.

## 5. Run it and point the TVs at it
- Windows: double-click `start-windows.bat`. To start it at boot, add a shortcut to it in `shell:startup`.
- Mac: double-click `start-mac.command`. To start it at login, add it under System Settings → General → Login Items.

On each TV, open `http://<server-IP>:8080` full-screen (kiosk mode or F11). The page reconnects by
itself, reloads when the server is updated, and refreshes itself at 3 AM.

The status dots in the bottom-left corner show whether ProPresenter, Planning Center, and the server are reachable.

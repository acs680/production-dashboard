# Signage Player for Google TV / Android TV

A small app that shows a signage screen on a Google TV (Chromecast with Google TV, Google TV Streamer, TVs with
Google TV or Android TV built in). It's the signage page, full screen:

- set up with the remote: type the screen's link, e.g. `http://10.0.0.5:8090/signage?p=lobby` (just `10.0.0.5`
  becomes `http://10.0.0.5:8090/signage`); *Test the link* checks it
- the screen stays on; live video and alert sounds play by themselves; emergency alerts work as in a browser
- opens by itself when the TV is switched on, and comes back when the TV wakes from standby (each can be turned off)
- if the signage tool or the network is down it says so and tries again every 15 seconds
- reloads itself once a night (3–4 am) so a page that has run for days starts fresh; a crashed page is rebuilt
- on the signage, **BACK twice** (or **MENU**) opens setup again

## 1. Get the APK

GitHub builds it (`.github/workflows/signage-tv.yml`) whenever the app changes:

- **From a run:** the repository → *Actions* → *Signage TV app* → the latest run → *Artifacts* →
  `signage-player-tv` (a zip with `signage-player-tv.apk` inside).
- **From a release:** push a tag such as `signage-tv-v1.0`; the APK is then also at
  `https://github.com/<owner>/<repo>/releases/latest/download/signage-player-tv.apk` (easy for the TV to download).

## 2. Install it on the TV

The app isn't in the Play Store, so it's installed directly ("sideloaded"). Either way, first turn on the TV's
developer options: *Settings → System → About →* select *Android TV OS build* 7 times.

**A. With the Downloader app (no computer needed)**
1. On the TV, install **Downloader** (by AFTVnews) from the Play Store.
2. *Settings → Apps → Security & restrictions → Unknown sources →* turn on **Downloader**.
3. In Downloader, type the APK's address (the release link above), download, and *Install*.

**B. From a computer with adb** (Android platform tools; on a Mac: `brew install android-platform-tools`)
1. On the TV: *Settings → System → Developer options →* turn on **USB debugging** (on Google TV this also allows
   network debugging); note the TV's IP address (*Settings → Network*).
2. On the computer, then allow it on the TV when asked:
   ```bash
   adb connect <TV address>
   ```
   ```bash
   adb install -r signage-player-tv.apk
   ```

## 3. Set it up

1. Open **Signage Player** from the TV's apps (it can be added to the favorites row).
2. Type the screen's link, *Test the link*, then *Start signage*.
3. **Let it open by itself** (Android 10 and newer): press *Allow opening by itself* and switch it on. Google TV
   often hides that setting; then do it once from a computer (as in 2B):
   ```bash
   adb shell appops set app.signagetool.tv SYSTEM_ALERT_WINDOW allow
   ```
   Without it the signage works, but after a restart or standby someone has to open the app.
4. On the TV, so it doesn't dim or switch itself off:
   - *Settings → System → Ambient mode* (screensaver): off, or the longest time.
   - *Settings → System → Power & energy*: *Turn off display* / *Energy saver*: never.
   - For a TV that's switched on and off on a schedule, the TV's own power-on timer (or HDMI-CEC from the
     streaming stick) works; the app opens when it comes on.

## Updating

Install the new APK the same way. It installs over the old one (keeping the link and settings) only if both were
signed with the same key, so set up a release key once (below). Otherwise uninstall the old app first.

## Release signing key (once)

On any computer with Java:
```bash
keytool -genkeypair -v -keystore signage.jks -alias signage -keyalg RSA -keysize 2048 -validity 10000
```
Then in GitHub: the repository → *Settings → Secrets and variables → Actions* → add:
- `SIGNING_KEYSTORE_BASE64`: the output of `base64 -i signage.jks` (Mac) or `base64 -w0 signage.jks` (Linux)
- `SIGNING_STORE_PASSWORD`, `SIGNING_KEY_PASSWORD`: the passwords you chose
- `SIGNING_KEY_ALIAS`: `signage`

Keep `signage.jks` somewhere safe (not in the repository): updates need the same key.

## Building it yourself

Android Studio: open `signage-tool/android-tv`, then *Build → Build APK(s)*. Or with Gradle 8.7+ and the Android
SDK (API 34): `gradle assembleRelease` in this folder (debug-signed unless the `SIGNING_*` variables are set).

Plain Java, no libraries: `MainActivity` (the web view), `SetupActivity`, `WakeService` (back on waking),
`BootReceiver` (at power-on), `Prefs`.

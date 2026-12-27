# App shells

The Mac and Linux apps include Othrys and run it in the background. They carry no agent program: Othrys starts the Claude Code or Codex installed on the computer. The Android app connects to an Othrys computer over your network or Tailscale.

## Mac

Build with `pnpm install` and `pnpm shell:desktop` on macOS. The app and ZIP are written to `apps/desktop/build/Othrys-darwin-<architecture>/`. The build signs the finished bundle ad hoc, verifies it with `codesign --verify --deep --strict`, then archives it with `ditto`. It has no Apple signing identity or notarization. On a downloaded copy, use System Settings → Privacy & Security → Open Anyway for the first launch.

Open Othrys.app. If it is outside Applications, it installs itself in `~/Applications/Othrys.app` and reopens there, so its background service keeps a stable path. Move it to `/Applications` before first launch if you prefer that location. An existing copy in `~/Applications` is never overwritten.

When this computer already runs Othrys, the app opens that installation without changing its service or installing a command. Existing dev installations keep their own canary upgrades through `othrys titan upgrade`.

The app allows microphone capture only for its connected Othrys server and never grants camera access. macOS asks for microphone access when recording first starts. If access is blocked, allow Othrys in System Settings → Privacy & Security → Microphone, then restart Othrys.

The server loads native state and mounts the named and default Titans before publishing readiness. The remaining Titan hosts restore in the background. A command for one of them waits up to a minute for its restore. If the wait expires, the command returns `NOT_RUNNING` without running. Startup reuses unchanged task summaries and regenerates stale, missing or unreadable summaries. The launcher pauses for half a second between readiness probes, with up to two minutes of pauses. The probes also count toward the three-minute command timeout.

On a fresh installation, the app installs a per-home launchd service pointing at its bundled server and Electron’s Node runtime, then opens Othrys directly. No server address or separate Node installation is needed; installed reporting hooks use the bundled runtime too. It also installs `~/.local/bin/othrys`; add `~/.local/bin` to your terminal’s PATH. Keep the installed app in place while its service is installed. Use `othrys setup --remove` to uninstall the background service.

The first page is the same in the app and in a browser: the empty chat shows the agents found on this computer, with the command that installs or signs in what is missing, and the repositories the owner works in, with one button that adds the ticked ones. It looks again by itself until an agent is ready, and nothing on it blocks the message box. `othrys setup check` lists everything else that is missing. Tailscale is optional; Settings › Access sets it up for phone or remote access.

Closing the window or quitting the app leaves Othrys running by default. Settings → About → Stop Othrys when quitting the app stops the service on Quit. Opening the app starts it again. This setting applies only to the unchanged service installed by the app. See [Mac distribution and updates](#mac-distribution-and-updates) for app updates and source refresh.

For isolated trials, set both `HOME` to a temporary user home and `OTHRYS_HOME` to a folder within it, and set `OTHRYS_DESKTOP_PORT` to an unused port other than the live installation’s port. This keeps the shim, launchd plist, app copy, browser data and server state separate. Remove only the trial service and temporary home afterward.

## Linux

Build with `pnpm install` and `pnpm shell:desktop` on an x64 or arm64 Linux machine. The build needs `curl`, `file`, `desktop-file-utils` and `squashfs-tools`; it downloads appimagetool 1.9.1 and the AppImage runtime. Release CI builds both architectures on native Linux runners and attaches them to GitHub releases. The unsigned AppImage is written to `apps/desktop/build/Othrys-linux-<architecture>.AppImage`. The build uses the host architecture and bundles the server and Electron runtime.

Make the AppImage executable (`chmod +x Othrys-<version>-linux-x64.AppImage`, with the release version) and open it. First launch copies the runtime into `~/.local/share/othrys/app`, installs a systemd user service and `~/.local/bin/othrys`, and opens the same first page as the Mac. Add `~/.local/bin` to your shell's PATH. The installed runtime must stay in place while the service is installed. The desktop needs GTK 3, NSS, ALSA, GBM and unprivileged user namespaces for Electron's sandbox. FUSE is required to mount the AppImage; on systems without it, launch with `--appimage-extract-and-run`.

Linux shows no menu bar; the menu shortcuts still work.

Closing the window quits the Linux app and leaves the service running. The shared Stop Othrys when quitting the app setting is off by default; enabling it stops only the unchanged app-owned service. Opening the app starts that service again. An existing local server is opened without replacing its service. Use `othrys setup --remove` to uninstall the background service. Automatic app updates are available only on Mac with a signing identity.

For isolated testing, use a disposable Linux user or machine and set `OTHRYS_HOME` to a temporary folder and `OTHRYS_DESKTOP_PORT` to an unused port. The user service uses that Linux user's systemd configuration; never point a Linux trial at a shared Mac home.

### Ubuntu 23.10 and later

For 0.6.0 on Ubuntu 23.10 and later, use the server archive and open Othrys in a browser. The AppImage needs an AppArmor exception on these systems, and its installed runtime has not passed the full sandbox verification. A desktop `.deb` that installs the required profile is follow-up work.

With the Node and pnpm requirements from [Get started](../README.md#get-started), install the matching source and GitHub-built server archive:

```sh
git clone --branch v0.6.0 https://github.com/leonardourci/othrys.git
cd othrys
pnpm install --frozen-lockfile --ignore-scripts
curl --fail --location --output othrys-server-v0.6.0.tar.gz \
  https://github.com/leonardourci/othrys/releases/download/v0.6.0/othrys-server-v0.6.0.tar.gz
tar -xzf othrys-server-v0.6.0.tar.gz
pnpm add -g "$PWD"
othrys serve
```

Open the printed URL and keep the server running. This uses the published server build in place of `pnpm run build`; no AppArmor changes are needed. If pnpm needs its global bin directory set up, follow the command in Get started.

## Desktop window

The Mac and Linux apps have no native title bar: Othrys’s top bar is the top of the window. Drag its empty space to move the window and double-click it to zoom. The Mac window buttons sit at the left of the bar, and Linux’s at the right. An app attached to an Othrys older than this window style draws its buttons over the page, so upgrade that installation.

The desktop window permits sanitized clipboard writes for copy buttons and audio-only capture from its connected Othrys server. Other permission requests are denied.

## Android

Install JDK 21 and Android SDK 36 with its build tools. Set `JAVA_HOME` and `ANDROID_HOME` (or put `sdk.dir` in the ignored `apps/mobile/android/local.properties`). From the repository root, run `pnpm install` and `pnpm shell:android`. Install `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` directly on an Android 7 or newer device, for example with `adb install -r <apk-path>`. This is a debug APK; no Play Store distribution is configured. Keep the original signing key outside Git and backed up: Android only updates an app when its package name and signing certificate match. Builds use `~/.android/debug.keystore` (or `OTHRYS_ANDROID_KEYSTORE`, with `OTHRYS_ANDROID_STORE_PASSWORD`, `OTHRYS_ANDROID_KEY_ALIAS` and `OTHRYS_ANDROID_KEY_PASSWORD`). A build without the key, the SDK or Java 21 says which one is missing and starts nothing; it never creates another signing identity. Compare the installed and new APK with `apksigner verify --print-certs <apk>` before distributing a replacement.

Releases include `Othrys-<version>-android.apk`, built and certificate-verified on the Mac holding the original signing key after CI publishes the release. Open the downloaded APK and allow installs from the browser when Android asks. Keep the existing app installed when updating.

When the app cannot open Othrys, its connection page says what is wrong: this device has no connection, it does not know the computer's name because Tailscale is off here, the computer does not answer, Othrys is not running there, Othrys does not allow the name, or the certificate is not valid. For anything else it points to Settings › Access.

The UI loads from the connected server, so server upgrades deliver UI changes directly. Native shell changes need an APK. The build derives `versionCode` from the release line: major × 100000000 + minor × 1000000 + patch × 10000 + the first-parent merges since the last release tag, read from git (9999 for a stable release), where patch is the next patch for a canary. The `versionName` is the canary's dated label or the release version. Minor and patch must stay below 100 and the merge count below 9999; builds fail outside that allocation. Rebuilding the same commit keeps its code; each newer canary or release increases it. A Mac app built from a canary keeps the next patch as its version, so it never looks newer than that release, and carries the merge minute in UTC as its build number (YYMMDDHHMM).

On the computer that builds Android, enable `global.androidRefreshOnUpgrade` in `settings.json`. It defaults to false and is independent of the Mac-only `global.desktopUpdates`. Source upgrades then build the signed APK and retain it under `<OTHRYS_HOME>/android-update/`, publishing `latest.json` only after the APK is complete. The build environment needs JDK 21, the SDK and the same signing key on every upgrade. Run `pnpm shell:refresh-android` to publish one without upgrading the server. The app checks its connected server when it opens and offers Update for a higher versionCode. The offer and installation guidance appear as Othrys dialogs, and download status and failures as Othrys notices that leave the interface usable. The app verifies the downloaded checksum and opens Android's package installer. Android may first ask to allow installs from Othrys; return to the app after granting it. Confirm Update in the installer. The server address, login and app data stay in place. Outside a managed device or store, Othrys cannot install silently.

To move from an APK that predates in-app updates, install the new APK over the existing app with `adb install -r <apk-path>` or open it in Android's package installer. Use the original signing key and leave the existing app installed. Later APKs can be installed from the in-app prompt.

On Android 8 and later, the adaptive icon places a gold mark inside the 66dp safe circle on an opaque black background. On Android 13 and later, launchers that support themed icons can tint the same silhouette using the system palette. Earlier Android versions without adaptive icons use the original PNG.

The composer mic asks for Android microphone permission on first use. Allow it to record; if access is blocked, enable Microphone in Android Settings → Apps → Othrys → Permissions. Native audio capture requires the APK with the microphone permissions, in addition to the server’s speech model.

On the saved server, long-press a message box and choose Paste to attach an image from Android’s clipboard. Android 7.1 and later also accept images directly from the keyboard, including Gboard clipboard images. Each paste can contain up to 3.75 MiB of image data. WebView handles text paste. Remote pages have no Capacitor bridge.

## Development

`apps/web/src/shell/` and `apps/web/shell.html` contain the shared connection page. The existing `apps/web/` interface stays on the server. `apps/desktop/` contains Electron hosting and `apps/mobile/` contains Capacitor configuration and the generated Android project, with host navigation in `MainActivity.java`. App-owned dialogs, hints and validation messages use Othrys components. Browser and OS file access, installation permissions and standard editing menus remain native. No native notification, sharing or clipboard plugins are installed. iOS is not generated.

`pnpm run lint` includes shell TypeScript checks and lint. The connection page tests run with the normal test suite. To try the native apps, use an isolated Othrys home. Log in, type in chat, scroll and open the `/` picker. Stop the server to see the recovery page, restart it and reconnect, then relaunch Android to confirm it remembers the address and login. On Mac, verify both a fresh installation and attachment to a running dev service, plus the default background lifetime and opt-in stop-on-quit setting.

## Mac distribution and updates

Build on macOS with `pnpm shell:desktop arm64` for Apple Silicon or `pnpm shell:desktop x64` for Intel. The two builds are separate, never universal. Each `apps/desktop/build/Othrys-darwin-<architecture>/` directory holds `Othrys.app`, a drag-to-Applications DMG, and a zip for the native Mac updater. The DMG opens with Othrys's dark and gold background, drag arrow, Applications shortcut, fixed icon positions and volume icon. Both distribution formats preserve the ad-hoc app signature; check a mounted or extracted app with `codesign --verify --deep --strict <path>/Othrys.app`. The signature names `app.othrys.desktop` as the app's only requirement, so macOS keeps the microphone permission when a new build replaces the app. The catch: another program on the same Mac that calls itself `app.othrys.desktop` gets the microphone without a question. Ad-hoc signing is not Apple Developer ID signing or notarization. After dragging a downloaded build to Applications, open it once and, if macOS blocks it, choose System Settings → Privacy & Security → Open Anyway, then confirm Open.

The release workflow builds both architectures before publishing, attaches both DMGs and zips, and writes one Squirrel JSON update manifest per architecture with the zip's SHA-256 and byte size. Publication renames the DMGs and AppImages to `Othrys-<version>-<platform>-<architecture>`; the updater zips and manifests keep their names. To dry-run this without publishing, put both DMGs, zips and AppImages into a directory and run `node scripts/desktop/prepare-release.ts <directory> <version> https://github.com/leonardourci/othrys/releases/download/v<version>`. It writes `Othrys-mac-arm64.json` and `Othrys-mac-x64.json` and renames the downloads. Canary app releases are not published automatically yet; `global.desktopUpdateChannel: "canary"` also accepts prereleases with the same assets when those are published.

To refresh an installed Mac window with source upgrades, set `global.desktopRefreshOnUpgrade` to `true` in your Othrys home's `settings.json` (or turn on “Refresh Mac app after source upgrades” in Settings → About), then run `/upgrade`. This setting defaults to false. A successful source build rebuilds the app from that checkout and replaces `/Applications/Othrys.app` only if it exists. If its window is running, it relaunches the window without running the app's stop-on-quit action. The source upgrade retains its normal service restart; refreshing the window adds no service stop or restart. A missing app is left absent. To build without distribution images, use `pnpm shell:desktop <architecture> --app-only`.

`global.desktopUpdates` defaults to `false`. Keep it off until Developer ID signing is available. Even when enabled, the app refuses to check or download updates without a signing TeamIdentifier. A signed packaged build checks GitHub Releases on launch and every ten minutes, using the separate `global.desktopUpdateChannel` setting (`stable` by default; `canary` opts into prereleases). Stable reads the public latest-download manifest directly and pins its versioned feed, without GitHub API access. Canary discovers prereleases through the API; a denied or rate-limited check logs a retry message and leaves the app running until the next check. Electron's native updater downloads the architecture's zip, verifies its signature, replaces the app and relaunches its window. Installation waits while `/health` reports an agent mid-turn or cannot be checked. On the next launch, an app-owned service with an older version asks the running server to restart between turns. The server verifies its app ownership and pauses new turn admission before accepting the restart; busy services are checked again later. A source-installed service is never restarted by the app updater. Turning off automatic updates prevents new checks; a zip already downloaded by Electron can still install on a later normal quit.

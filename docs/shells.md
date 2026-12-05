# App shells

The Mac app includes Othrys and runs it in the background. The Android app connects to an Othrys computer over your network or Tailscale.

## Mac

Build with `pnpm install` and `pnpm shell:desktop` on macOS. The app and ZIP are written to `shells/desktop/build/Othrys-darwin-<architecture>/`. The build signs the finished bundle ad hoc, verifies it with `codesign --verify --deep --strict`, then archives it with `ditto`. It has no Apple signing identity or notarization. On a downloaded copy, use System Settings → Privacy & Security → Open Anyway for the first launch.

Open Othrys.app. If it is outside Applications, it installs itself in `~/Applications/Othrys.app` and reopens there, so its background service keeps a stable path. Move it to `/Applications` before first launch if you prefer that location. An existing copy in `~/Applications` is never overwritten.

When this computer already runs Othrys, the app opens that installation without changing its service or installing a command. Existing dev installations keep their own canary upgrades through `othrys titan upgrade`.

On a fresh installation, the app installs a per-home launchd service pointing at its bundled server and Electron’s Node runtime, then opens Othrys directly. No server address or separate Node installation is needed; installed reporting hooks use the bundled runtime too. It also installs `~/.local/bin/othrys`; add `~/.local/bin` to your terminal’s PATH. Keep the installed app in place while its service is installed. Use `othrys setup --remove` to uninstall the background service.

The setup screen uses `othrys setup check` to show missing tools and logins. Install Git, GitHub CLI and either Claude Code or Codex, then sign in as directed and choose Check again. Open it again with Othrys → Set up Othrys. Tailscale is optional; ask Titan to run `/othrys-set-up-remote-access` for phone or remote access.

Closing the window or quitting the app leaves Othrys running by default. Settings → About → Stop Othrys when quitting the app stops the service on Quit; opening the app starts it again. This setting applies only to the unchanged service installed by the app, never an existing dev service. There is no menu-bar icon or app self-update yet. Bundled installations need a later app build to update their bundled server; source-based upgrades remain for existing dev installations.

For isolated trials, set both `HOME` to a temporary user home and `OTHRYS_HOME` to a folder within it, and set `OTHRYS_DESKTOP_PORT` to an unused port other than the live installation’s port. This keeps the shim, launchd plist, app copy, browser data and server state separate. Remove only the trial service and temporary home afterward.

## Android

Install JDK 21 and Android SDK 36 with its build tools. Set `JAVA_HOME` and `ANDROID_HOME` (or put `sdk.dir` in the ignored `shells/mobile/android/local.properties`). From the repository root, run `pnpm install` and `pnpm shell:android`. Install `shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk` directly on an Android 7 or newer device, for example with `adb install -r <apk-path>`. This is a debug APK, signed only with the local Android debug key; no Play Store or release signing is configured.

## Development

`ui/src/shell/` and `ui/shell.html` contain the shared connection page. The existing `ui/` interface stays on the server. `shells/desktop/` contains Electron hosting and `shells/mobile/` contains Capacitor configuration and the generated Android project, with host navigation in `MainActivity.java`. No native notification, sharing or clipboard plugins are installed. iOS is not generated.

`pnpm run lint` includes shell TypeScript checks and lint. The connection page tests run with the normal test suite. To try the native apps, use an isolated Othrys home. Log in, type in chat, scroll and open the `/` picker. Stop the server to see the recovery page, restart it and reconnect, then relaunch Android to confirm it remembers the address and login. On Mac, verify both a fresh installation and attachment to a running dev service, plus the default background lifetime and opt-in stop-on-quit setting.

## Mac distribution and updates

Build on macOS with `pnpm shell:desktop arm64` for Apple Silicon or `pnpm shell:desktop x64` for Intel. The two builds are separate, never universal. Each `shells/desktop/build/Othrys-darwin-<architecture>/` directory holds `Othrys.app`, a drag-to-Applications DMG, and a zip for the native Mac updater. The DMG opens with Othrys's dark and gold background, drag arrow, Applications shortcut, fixed icon positions and volume icon. Both distribution formats preserve the ad-hoc app signature; check a mounted or extracted app with `codesign --verify --deep --strict <path>/Othrys.app`. Ad-hoc signing is not Apple Developer ID signing or notarization. After dragging a downloaded build to Applications, open it once and, if macOS blocks it, choose System Settings → Privacy & Security → Open Anyway, then confirm Open.

The release workflow builds both architectures before publishing, attaches both DMGs and zips, and writes one Squirrel JSON update manifest per architecture with the zip's SHA-256 and byte size. To dry-run metadata without publishing, put both zips into a directory and run `node scripts/shells/prepare-release.ts <directory> <version> https://github.com/leonardourci/othrys/releases/download/v<version>`. It writes `Othrys-mac-arm64.json` and `Othrys-mac-x64.json`. Canary app releases are not published automatically yet; `global.desktopUpdateChannel: "canary"` also accepts prereleases with the same assets when those are published.

To refresh an installed Mac window with source upgrades, set `global.desktopRefreshOnUpgrade` to `true` in your Othrys home's `settings.json` (or turn on “Refresh Mac app after source upgrades” in Settings → About), then run `/upgrade`. This setting defaults to false. A successful source build rebuilds the app from that checkout and replaces `/Applications/Othrys.app` only if it exists. If its window is running, it relaunches the window without running the app's stop-on-quit action. The source upgrade retains its normal service restart; refreshing the window adds no service stop or restart. A missing app is left absent. To build without distribution images, use `pnpm shell:desktop <architecture> --app-only`.

`global.desktopUpdates` defaults to `false`. Keep it off until Developer ID signing is available. Even when enabled, the app refuses to check or download updates without a signing TeamIdentifier. A signed packaged build checks GitHub Releases on launch and every ten minutes, using the separate `global.desktopUpdateChannel` setting (`stable` by default; `canary` opts into prereleases). Electron's native updater downloads the architecture's zip, verifies its signature, replaces the app and relaunches its window. Installation waits while `/health` reports an agent mid-turn or cannot be checked. On the next launch, an app-owned service with an older version asks the running server to restart between turns. The server verifies its app ownership and pauses new turn admission before accepting the restart; busy services are checked again later. A source-installed service is never restarted by the app updater. Turning off automatic updates prevents new checks; a zip already downloaded by Electron can still install on a later normal quit.

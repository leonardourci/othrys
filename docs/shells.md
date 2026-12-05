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

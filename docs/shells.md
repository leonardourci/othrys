# App shells

The Mac and Android apps open your Othrys server directly. Server upgrades update the interface in both apps; the apps bundle only a connection and retry page. Connect to the server over the same network or Tailscale connection you use in a browser.

On first launch, enter the Othrys computer’s Tailscale Serve URL and choose Connect. Log in through the existing Othrys page. The app remembers the address and browser login between launches. If the server cannot be reached, check the address and connection and choose Connect. To change servers on Mac, use Othrys → Change server. On Android, use Back to return to the connection page.

## Mac

From the repository root, run `pnpm install` and `pnpm shell:desktop` on macOS. The unsigned app is written to `shells/desktop/build/Othrys-darwin-<architecture>/Othrys.app`; move it to Applications if desired. It has no signing or notarization identity. If macOS blocks opening a downloaded copy, use System Settings → Privacy & Security → Open Anyway.

## Android

Install JDK 21 and Android SDK 36 with its build tools. Set `JAVA_HOME` and `ANDROID_HOME` (or put `sdk.dir` in the ignored `shells/mobile/android/local.properties`). From the repository root, run `pnpm install` and `pnpm shell:android`. Install `shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk` directly on an Android 7 or newer device, for example with `adb install -r <apk-path>`. This is a debug APK, signed only with the local Android debug key; no Play Store or release signing is configured.

## Development

`ui/src/shell/` and `ui/shell.html` contain the shared connection page. The existing `ui/` interface stays on the server. `shells/desktop/` contains only Electron hosting and `shells/mobile/` contains Capacitor configuration and the generated Android project, with host navigation in `MainActivity.java`. No native notification, sharing or clipboard plugins are installed. iOS is not generated.

`pnpm run lint` includes shell TypeScript checks and lint; CI does not build native artifacts. The connection page tests run with the normal test suite. When checking a native app, use an isolated Othrys home, enter its address, log in, type in chat, scroll and open the `/` picker; stop the server to check the connection error, restart it to reconnect, and relaunch the app to check the saved address and login. Run an Android emulator only when off-finance verification is idle and the host's one-minute load is below 20.

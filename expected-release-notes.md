
Othrys keeps its own folders private and leaves yours as they were. Workers’ questions stay visible, and Titan keeps its agent after a restart.

## Fixed

- **A worker's question to you stays on its card.** It was gone at once when the worker wrote a note or a link together with it. (2026-12-27, [#1373](https://github.com/leonardourci/othrys/pull/1373))
- **Titan always hears that a worker is blocked.** In 0.6.0 and 0.6.1 the report was lost when the worker wrote right after it that it waits or is done. (2026-12-27, [#1370](https://github.com/leonardourci/othrys/pull/1370))
- **A worker that needs you says so while it waits.** The mark on its card was gone at once when the worker also wrote that it waits. (2026-12-27, [#1370](https://github.com/leonardourci/othrys/pull/1370))
- **Othrys leaves your home folder open.** It set the folder above its own home to be readable by you alone. Now it only keeps its own files private. (2026-12-27, [#1368](https://github.com/leonardourci/othrys/pull/1368))
- **Othrys starts in a folder of root.** With its home directly in a folder such as `/tmp` it ended at once. (2026-12-27, [#1368](https://github.com/leonardourci/othrys/pull/1368))
- **Titan stays on its agent.** After a restart, Titan could wake on an agent you had left weeks ago; it now goes on with the one it ran last. (2026-12-27, [#1352](https://github.com/leonardourci/othrys/pull/1352))
- **An expired login says so.** When the login of a worker's agent expires, the chat with Titan names the account and the command that signs it in again. (2026-12-27, [#1345](https://github.com/leonardourci/othrys/pull/1345))

## Upgrade notes

- If your home folder (or the folder above `$OTHRYS_HOME`) was readable by others, for a web server or on a shared computer, an earlier Othrys closed it, and it stays closed. Open it again with `chmod 755 ~`. The same goes for a folder of yours that you linked into `~/.othrys`, such as `documents`. (2026-12-27, [#1368](https://github.com/leonardourci/othrys/pull/1368))

<details><summary>For agents</summary>

- A `waiting`, `note` or `link` line of the same turn leaves `needs-you`. The answer's message, another line such as `reply` or `done`, or a line of a later turn clears it. (2026-12-27, [#1373](https://github.com/leonardourci/othrys/pull/1373))
- Update or restart running workers. (2026-12-27, [#1373](https://github.com/leonardourci/othrys/pull/1373))
- Titan or the helper is told once of a `blocked` line, with a `waiting` or `done` line that follows it. A `waiting` line of the same turn no longer clears `needs-you`. (2026-12-27, [#1370](https://github.com/leonardourci/othrys/pull/1370))
- Update or restart running workers. (2026-12-27, [#1370](https://github.com/leonardourci/othrys/pull/1370))
- The `turn.end` log line of a failed turn now has a code for the cause: `AUTH_REQUIRED`, `AGENT_NOT_INSTALLED` or `TURN_FAILED`. (2026-12-27, [#1345](https://github.com/leonardourci/othrys/pull/1345))

</details>

<details><summary>Internal</summary>

- **A retained question holds its wait.** Worker questions now hold ordinary reminders centrally; explicit wait deadlines still wake, and answering restores ordinary checks. (2026-12-27, [#1374](https://github.com/leonardourci/othrys/pull/1374))
- **Durable folder creation finishes.** A private folder outside the home leaves missing home parents alone, and directory syncing always stops at the root. (2026-12-27, [#1374](https://github.com/leonardourci/othrys/pull/1374))

</details>

### Downloads

- [Mac Apple silicon DMG](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-mac-arm64.dmg)
- [Mac Intel DMG](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-mac-x64.dmg)
- Linux Debian package: [x64](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-linux-x64.deb), [arm64](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-linux-arm64.deb)
- Linux AppImage: [x64](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-linux-x64.AppImage), [arm64](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-linux-arm64.AppImage)
- [Android APK](https://github.com/leonardourci/othrys/releases/download/v0.6.2/Othrys-0.6.2-android.apk)

On Mac, drag Othrys into Applications and open it once. If macOS blocks it, go to System Settings → Privacy & Security → Open Anyway, then confirm Open. On Linux, make the AppImage executable before opening it. On Ubuntu 23.10 and later, install the Debian package; it includes the app-specific AppArmor profile. Install later versions with the new Debian package. On Android, allow installs from the browser when opening the downloaded APK. Keep the existing app installed to preserve its data.

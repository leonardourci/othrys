## New

Nothing.

## Improved

Nothing.

## Fixed

- **No word of your other windows.** With computer use, an agent's answer never names or shows a window that is not its own, on any way we could find.

## Upgrade notes

Nothing.

## For agents

- `apps` with `select` or `launch` opens no window any more. Open your own with `window({"new":true})`, once. A window that a step brings up you name with `window({"titled":"…"})`.
- A window of Terminal, Finder or TextEdit that shares its tab bar with other windows of the owner passes nothing on, since the bar names them all. The owner moves it out with Window → Move Tab to New Window.

## Internal

Nothing.

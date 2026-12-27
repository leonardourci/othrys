## New

Nothing.

## Improved

- **The voice server comes with Othrys.** No second download after an update. Only the speech model is still fetched, once.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys voice status` no longer reports a `program`, and `othrys voice install` downloads only the speech model. A build without the voice server says so in `error`.

## Internal

- **One road for bundled programs.** The voice server is compiled, cached and bundled the way `othrys-vitals` is, and its separate download is gone.

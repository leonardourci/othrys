## New

Nothing.

## Improved

- **Voice stays warm through a restart.** The voice server keeps running with its model while Othrys restarts or upgrades. It didn't notice you were gone.
- **Dictation goes on after an upgrade.** While the new voice program is not ready yet, Othrys keeps using the one you have.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- The logs now hold every start, stop, download, failure and slow transcription of the voice server, also from while Othrys was away: `voice.server.*`, `voice.process.*`, `voice.program.*`, `voice.model.*` and `voice.error` with its `code`.

## Internal

- **A home for programs of their own.** `apps/server/programs` starts, finds, follows, replaces and stops a program, ready for the next one.

## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Logs can name one item of a list.** Othrys now reads saved changes that point at a single item of a list, such as one message in Titan's chat. Nothing writes them yet; this version can read them when a later version does.
- **Steadier log test.** The native-store test that checks a second owner message adds only its own words now waits for the first message's received line before reading the log, so it no longer fails depending on timing.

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

- **Lint stops flaky-test causes in changed tests.** Test files a branch adds or edits fail lint on the real clock, sleeps, fake timers set up inside a test, `vi.mock` of Othrys's own modules and raised time limits, each with a message naming what to do instead; untouched tests lint as before.

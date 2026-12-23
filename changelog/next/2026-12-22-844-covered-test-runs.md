## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Merging main into your pull request no longer reruns the full tests when your own changes are unchanged; don't push again just to rerun them.

## Internal

- **Tests run once per change.** After a merge of main, a pull request whose own changes already passed the tests passes that check in seconds, without waiting for approval.

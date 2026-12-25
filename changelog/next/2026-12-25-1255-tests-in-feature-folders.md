## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- In the Othrys repository a feature's tests are in `tests/<feature>/`, and a check of the real page ends in `.browser.test.ts`: `tests/browser/cards.test.ts` is now `tests/tasks/cards.browser.test.ts`. See docs/moved-folders.md.

## Internal

- **Tests are in folders named after their feature.** The same tests run in the same parts. Lint no longer counts the old lines of a moved test as new.

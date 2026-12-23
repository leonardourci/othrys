## New

Nothing.

## Improved

Nothing.

## Fixed

- **Messages that waited for a usage limit reach Titan once.** After the limit resets, Titan gets each waiting message one time, also when Othrys restarts in between, and Othrys remembers which messages Titan already took across restarts. A restart that cuts Titan's turn right after it was handed waiting messages now tells Titan to read them, so none are lost.

## Upgrade notes

Nothing.

## For agents

- After a restart that cut your turn, the restart notice names every owner message that turn was handed, also ones that waited for a usage limit; they are not sent to you again.

## Internal

Nothing.

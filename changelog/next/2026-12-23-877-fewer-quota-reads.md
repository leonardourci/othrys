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

- **Fewer quota reads.** Othrys read a signed-out login's plan again every minute for as long as a chat was open, about 1,700 failed `quota-axi` runs a day on one machine. Dispatch, the composer and the usage window now share one reading per account, and a login that is signed out or cannot be read waits 5, 10, 20 and then 30 minutes before the next read.

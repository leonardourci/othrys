## New

Nothing.

## Improved

- **Usage limits only inform.** What you write or start goes out at once, and after a refusal Othrys tries again every few minutes instead of waiting for the reset.

## Fixed

- **One refusal no longer stops everybody.** Agents on the same account keep working until the provider refuses them too.

## Upgrade notes

Nothing.

## For agents

- `othrys task start` never answers `OUT_OF_QUOTA`: the start is tried at once, and a refused one waits on its card and is tried again every few minutes.

## Internal

Nothing.

## New

Nothing.

## Improved

Nothing.

## Fixed

- **Commands agents can use.** Skill instructions and error hints point to working commands, and task and Titan actions reach their own handlers.

## Upgrade notes

Nothing.

## For agents

- Queue worker messages with `othrys send --task <task> --text "<message>" --queue`; edit account and Titan settings in settings.json.

## Internal

- **Command checks.** A regression test reads command references from shipped skills and server hints and checks them against the CLI.

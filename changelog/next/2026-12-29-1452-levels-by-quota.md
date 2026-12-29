## New

Nothing.

## Improved

- **Press a model to change it.** A model in a dispatch level or the routine helper opens the model picker right away. The cross removes it, + adds one.
- **Quota picks the model.** A level has no order any more: of its models, the one whose account has the most quota left starts. Nobody misses the arrows.

## Fixed

Nothing.

## Upgrade notes

- Settings that name an account for a model of a level or the routine helper keep working: the name is ignored, and the next saved setting drops it. To keep a model off a level, remove it there. To keep a Titan off an account, change the Titan's accounts.

## For agents

- `dispatch.levels` and `dispatch.helper` list models without order or account; quota picks both. `othrys dispatch` shows them without numbers. `--harness`, `--model` and `--account` still decide a start.

## Internal

Nothing.

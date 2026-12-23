## New

- **Add another agent from settings.** Give Othrys a command, label and model list to run another CLI, with streaming replies, follow-ups, Stop and errors in chat.

## Improved

- **Use Pi for workers and Titans.** Pi shows live replies, tool activity and usage, takes messages during a turn, and resumes the conversation after Stop, Pause or a restart.
- **Change Titan's model and keep the conversation.** Claude Code, Codex and Pi keep their native conversation when the model changes. If the new model fails, its error appears in chat and you can switch back to continue.

## Fixed

- **Keep native logins alongside command agents.** Adding a settings-defined command keeps the implicit Claude Code, Codex and Pi accounts available in Settings and model pickers, including after you add a named account.
- **Show each native failure once.** A failed Pi Titan turn keeps its native error in chat without adding a second copy, and the conversation can continue on another model.
- **Switching to Pi gets a reply.** Pi can read the conversation carried from another agent instead of crashing before its first answer.
- **Pi's thinking choices match its model.** The picker shows the levels the model supports, labels off as No thinking, and keeps the chosen level through model changes and restarts.
- **Listed worker models stay available offline.** A running worker can use a model already offered by its controls even when its account's model catalog cannot be read.

## Upgrade notes

Nothing.

## For agents

- Add a CLI under `global.agents` in `settings.json`, using its command template, label and models. Plain commands retain their own history through their session argument. Tool activity, steering, usage and conversation conversion require an optional driver.

## Internal

- **Share agent turn handling.** Pi and settings-defined commands use the same turn lifecycle, receipts, cancellation and process cleanup. The strict Pi fake checks the carried assistant metadata required by Pi itself.

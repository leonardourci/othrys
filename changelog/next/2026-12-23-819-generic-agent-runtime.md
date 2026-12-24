## New

- **Add another agent from settings.** Give Othrys a command, label and model list to run another CLI, with streaming replies, follow-ups, Stop and errors in chat.

## Improved

- **Use Pi for workers and Titans.** Pi shows live replies, tool activity and usage, takes messages mid-turn, and resumes after Stop, Pause or a restart.
- **Change Titan's model and keep the conversation.** Claude Code, Codex and Pi keep the conversation when the model changes, and if the new model fails you can switch back.

## Fixed

- **Keep native logins alongside command agents.** Adding a command agent in settings keeps the Claude Code, Codex and Pi accounts in Settings and model pickers.
- **Show each native failure once.** A failed Pi Titan turn shows its error in chat once, and the conversation can go on with another model.
- **Switching to Pi gets a reply.** Pi can read the conversation carried from another agent instead of crashing before its first answer.
- **Pi's thinking choices match its model.** The picker shows the levels the model supports, labels off as No thinking, and keeps the chosen level through model changes and restarts.
- **Listed worker models stay available offline.** A running worker can use a model already offered by its controls even when its account's model catalog cannot be read.

## Upgrade notes

Nothing.

## For agents

- Add a CLI under `global.agents` in `settings.json` with a command template, label and models; its session argument keeps history. Tool activity, steering, usage and conversation conversion need an optional driver.

## Internal

- **Share agent turn handling.** Pi and settings-defined commands share one turn lifecycle, receipts, cancellation and process cleanup.

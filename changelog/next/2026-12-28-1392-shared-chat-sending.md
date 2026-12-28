## New

Nothing.

## Improved

- **One chat.** Answers in a task now use the same spacing and type as its Titan, with the title and messages on one left edge.

## Fixed

- **Checking delivery.** Both chats show when a message’s arrival is uncertain and keep refused messages ready to retry.
- **The right recipient.** Retrying a message to Titan from a task keeps it in that task’s conversation.
- **A quiet empty chat.** A task asks what its agent should do first once, in the message box.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Shared delivery.** Task and Titan conversations use one controller for pending messages, queue filtering and recovery.

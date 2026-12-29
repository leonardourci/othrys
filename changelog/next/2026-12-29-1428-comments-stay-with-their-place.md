## New

- **Back to where you commented.** Press a comment on a drawing and the page opens again as it was, with the same window and the same words filled in.
- **Option+C for comments.** Option+C, or Alt+C off the Mac, turns Comment on and off while a drawing is open.

## Improved

- **Choices are comments.** A choice you press in a drawing becomes a comment on its question. Add your own words before you send it.

## Fixed

- **Marks know when to leave.** A comment's mark goes away with the window or tab it was about, and comes back with it.

## Upgrade notes

Nothing.

## For agents

- A comment on a drawing now names the parts of the page around it (`In "…"`) and what the owner pressed and filled in to get there (`After pressing or filling in […]`).
- `window.othrys.queueChoice({ key, text })` now makes a comment on the words before the pressed control, so put the question right before its buttons. Choices no longer arrive as `othrys-choice:` tags.

## Internal

- **One way for choices.** The code that wrote choice tags into the message text is gone; old tags still show their words.

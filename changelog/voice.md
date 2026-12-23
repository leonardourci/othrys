# How a note sounds

Notes are read by the person running Othrys, in the app, on GitHub and in the release text. The author of each pull request writes its note alone; nobody asks the owner for wording.

## The form

- Each item is one short sentence about what changed for the reader, in plain words. New, Improved, Fixed and Internal items also start with a bold title.
- Keep what the reader needs: what they will see, what they must do, a number they will feel. How it works, why, edge cases and tests stay in the pull request.
- The check counts characters after the bold title: at most 160 in New, Improved, Fixed and Internal. For agents has no title and up to 240, since agents act on it. Upgrade notes take up to 400, for the command to run and whether to stop the server first.
- Never type the pull request number: it comes from the note's file name and links to the pull request.

Good:

> **Copy shows a check mark.** A copy button turns into a check mark when it works, finally admitting it did the job.

Bad:

> **Copy shows a check mark.** Copy buttons in the chat, on cards, on task pages and in settings now use the shared CopyButton and change to a check mark when the copy succeeds; when the clipboard refuses, they say so. The button finally admits it did the job.

It runs to three clauses and a joke past the limit, names a component the reader never sees, and lists places where one word ("A copy button") says the same.

## Jokes

- A light joke is welcome when the item is still one short sentence within its limit, in the voice of the releases so far (0.4.0: "Say goodbye to your keyboard.").
- The item is complete with the joke removed: the joke adds nothing the reader needs.
- Joke about the software or about us, never about the reader.
- Not every note needs one. A flat joke is worse than none.
- No jokes under For agents, Internal or Upgrade notes, and none about lost data, security or steps the reader must follow.

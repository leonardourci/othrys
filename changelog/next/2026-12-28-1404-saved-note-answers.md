## New

- **Answers beside your notes.** A linked answer shows your saved note and its drawing version, and a new drawing can name the notes it follows.

## Improved

Nothing.

## Fixed

- **Same title, right drawing.** A saved note returns to the drawing it came from, even when another drawing has the same title.

## Upgrade notes

Nothing.

## For agents

- Copy a note's supplied `othrys-note:` link above its answer; publish a related drawing with `--after-notes UUID,UUID`, whose invalid IDs are omitted and reported.

## Internal

- **Shared note references.** Task and Titan conversations share note rendering, and saved-note lookup reads only new events across chat refreshes.

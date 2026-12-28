## New

- **Choices that stay.** A drawing choice is a tag with its words, title and version, kept when you close the drawing or reload Othrys.

## Improved

- **One choice per key.** Picking again on a newer drawing replaces the earlier tag; its cross or an empty choice takes it out.

## Fixed

- **Readable choices.** Task IDs stay inside the reference, while your words stay intact through the queue, retries and recovery.

## Upgrade notes

Nothing.

## For agents

- Use `window.othrys.queueChoice({ key, text })`; Othrys supplies provenance, and only the owner sends. Choices travel as readable `othrys-choice:<task>/<drawing>/<version>/<key>` references with each part percent-encoded.

## Internal

- **One text path.** Choice tags reuse saved draft text, atomic composer tokens and shared message rendering, with no new saved fields.

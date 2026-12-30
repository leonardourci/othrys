# Drawing pages

`othrys drawing --page <file.html>` publishes an HTML page on a task. Othrys packs it without another executable. HTML documents use the same packer. Versions are stored as compressed HTML and open at their original addresses. All versions stay during work. Finished-card cleanup keeps only the newest version of each drawing; comments stay on the card, but their older pages are no longer available. The newest page is read back and verified before any older file is removed. Existing uncompressed pages remain readable and the retained newest page is compressed during cleanup.

## Notes

A sent note gives the agent its UUID, drawing name and version, the marked words and the owner's comment. A metadata line holds only the UUID, optional drawing name, block and offset; message identity, reference and time stay once in the section context. Earlier full metadata remains readable. Replies that already hold an `othrys-note:` link keep showing their note.

Publish a version that follows notes with `othrys drawing --page <file.html> --after-notes <UUID>,<UUID>`. Its viewer shows which notes it follows and lets the owner return to their original versions. Only the IDs enter the packed page, never the owner's comment text. A wrong ID, an ID from another task or an ID from another drawing is left out and named under `ignoredNotes` in the receipt; publication still succeeds. Valid IDs are named under `afterNotes`. Old note envelopes and drawing versions remain readable.

### Where a note sits

Above its notes, a message lists their places in the page. Each place has its CSS selector and, under `In`, the parts of the page around it with their headings, such as `"main “Schedules” › dialog.sheet “New schedule” › button"`. What the owner pressed and filled in to get there stands once above every place it led to:

```text
Places in the page:
- 1: "#title"
After pressing or filling in ["#new",["#name","Daily"]]:
- 2: "#save"
  In "dialog “New schedule” › button#save"
```

A string is a press on that element and a pair is a field with what was typed. The same list brings the page back when the owner opens a note: a drawing has no network and saves nothing, so a fresh page that gets the same presses shows the same state. Othrys repeats up to 30 of them and waits up to a second for each element. Dragging, hovering, keys without a press and links that leave the page are not repeated, passwords and files are never recorded, and a page that shows something random or waits longer can end elsewhere. Give elements an `id` to keep the list short and steady.

## Light and dark, computer and phone

A drawing works in light and dark and on a computer and a phone, and the owner switches between them in Othrys's bar. The page gets the chosen look the way any page gets it from a browser: through `color-scheme`, `prefers-color-scheme` in styles and in `<picture>` sources, and `matchMedia`. Chromium would answer the last three with the computer's own setting, so Othrys answers them inside the page. Styles inside a shadow root keep the browser's answer.

A page made for one of them only says so when it is shown, for example `othrys drawing --page <file.html> --only-on computer` or `--only-in dark`. That version always shows that way. The other button stays in the bar, turned off, and says on hover, focus or a press why it is off and that the owner can ask for that version. The choice belongs to the version: a next one shown without it has both buttons on again.

## What looks broken

When the owner opens a drawing, Othrys looks at a copy of it that nobody sees, 1200 and then 390 pixels wide. By fixed rules, without a model, it finds what is wider than the screen, words and pictures that are cut off, words and controls that something covers, and words that lie on top of each other. What a page may do on purpose stays out: a list that scrolls, a line that ends in dots, a strip that moves, a menu, dialog or window that floats over the page.

The bar then shows how many things look broken, and nothing when there are none. Its list names each one with the widths it was seen at; a version made for one width only counts what is broken there. A press goes to the place, and a tick makes it a comment that goes with the owner's others on Send. The agent never hears of the rest. The receipt of `othrys drawing` only tells it, as `showsNothing`, when the page opens empty.

## Local assets

Only regular files within the page’s folder can be packed, including its subfolders. Paths are checked after resolving symbolic links. A link outside that folder stays unresolved. Remote addresses stay remote; the drawing’s security policy prevents network loads. The `missing` receipt names unresolved resource references, including decoded query strings, responsive image candidates and literal module imports.

Supported forms are linked and inline CSS, stylesheet imports (including media, layer and supports conditions), CSS `url()` images and fonts, inline style attributes, images and `srcset`, SVG image references, video/audio sources, posters and tracks, and classic scripts. Percent-encoded filenames and URL query/fragment suffixes work. Classic script attributes such as `async` and `defer` keep their browser behavior.

Local JavaScript modules use an import map and embedded module files. Static imports, re-exports, cycles and literal dynamic imports work; remote imports stay remote and are reported. Module files must be JavaScript, with explicit relative filenames. Package resolution, TypeScript compilation, computed dynamic imports, `import.meta.url` resource discovery, and local targets of authored import maps are not supported. Script-created asset references are not rewritten; diagnostics name literal local image/font/media/JSON filenames when they can identify them. CSS escaped filenames, alternate/disabled stylesheets, nested HTML pages, workers and WebAssembly are not packed. Publication is not a guarantee that every script or resource can run offline.

Packing and resource diagnostics run in a worker thread. A document’s packed cache is invalidated when its source or a detected sibling resource changes, including CSS and module dependencies. References outside the folder are never read for that cache.

## Choices from a page

```js
window.othrys.queueChoice({ key: 'layout', text: 'Use the compact layout' })
```

A choice is a comment. It sits on the words before the pressed control, normally the question, and `text` is its answer. The owner can add words to it, remove it and send it with their other comments; the page cannot send for them. The same key on the same drawing replaces the answer of the earlier unsent choice, also one made on an older version, and keeps the words the owner added. An empty text takes the answer out, and the comment with it when nothing else is written there. Othrys adds the task, drawing title and version from the open view; identity supplied by the page is ignored.

Choices sent as tags before they were comments, such as `[@Monthly plan · Price card · v2](othrys-choice:task-123/price-card/2/billing%2Fperiod)`, still show their words. The older saved-page call has a small compatibility alias; the former status, session and snapshot functions are gone.

## Find an existing drawing

Before making one, run `othrys drawings --project <name>` (or `othrys drawings` from a worker or project folder). It lists the project’s drawing titles, descriptions and cards as text without reading HTML or pictures. Open only a matching entry. Publish with `othrys drawing --page <file.html> --description "what it shows"`; when left out, the drawing keeps its earlier description, or takes its title. Older drawings without a description have an empty description in the list.

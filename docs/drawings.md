# Drawing pages

`othrys drawing --page <file.html>` publishes an HTML page on a task. Othrys packs it without another executable. HTML documents use the same packer. Saved versions keep their original files and addresses.

## Notes

A sent note gives the agent its UUID, drawing name and version, the marked words and the owner's comment. A metadata line holds only the UUID, optional drawing name, block and offset; message identity, reference and time stay once in the section context. Earlier full metadata remains readable. Replies that already hold an `othrys-note:` link keep showing their note.

Publish a version that follows notes with `othrys drawing --page <file.html> --after-notes <UUID>,<UUID>`. Its viewer shows which notes it follows and lets the owner return to their original versions. Only the IDs enter the packed page, never the owner's comment text. A wrong ID, an ID from another task or an ID from another drawing is left out and named under `ignoredNotes` in the receipt; publication still succeeds. Valid IDs are named under `afterNotes`. Old note envelopes and drawing versions remain readable.

## Local assets

Only regular files within the page’s folder can be packed, including its subfolders. Paths are checked after resolving symbolic links. A link outside that folder stays unresolved. Remote addresses stay remote; the drawing’s security policy prevents network loads. The `missing` receipt names unresolved resource references, including decoded query strings, responsive image candidates and literal module imports.

Supported forms are linked and inline CSS, stylesheet imports (including media, layer and supports conditions), CSS `url()` images and fonts, inline style attributes, images and `srcset`, SVG image references, video/audio sources, posters and tracks, and classic scripts. Percent-encoded filenames and URL query/fragment suffixes work. Classic script attributes such as `async` and `defer` keep their browser behavior.

Local JavaScript modules use an import map and embedded module files. Static imports, re-exports, cycles and literal dynamic imports work; remote imports stay remote and are reported. Module files must be JavaScript, with explicit relative filenames. Package resolution, TypeScript compilation, computed dynamic imports, `import.meta.url` resource discovery, and local targets of authored import maps are not supported. Script-created asset references are not rewritten; diagnostics name literal local image/font/media/JSON filenames when they can identify them. CSS escaped filenames, alternate/disabled stylesheets, nested HTML pages, workers and WebAssembly are not packed. Publication is not a guarantee that every script or resource can run offline.

Packing and resource diagnostics run in a worker thread. A document’s packed cache is invalidated when its source or a detected sibling resource changes, including CSS and module dependencies. References outside the folder are never read for that cache.

## Choices from a page

```js
window.othrys.queueChoice({ key: 'layout', text: 'Use the compact layout' })
```

The same key on the same task and drawing replaces its earlier unsent choice, including a choice made on an older version. An empty text or the tag’s cross removes it. Othrys adds the task, drawing title and version from the open view; identity supplied by the page is ignored. The owner reviews the message and sends it. The page cannot send for them.

A choice appears as a tag with its words, drawing title and picked version. It stays in the existing message draft across closing the drawing and reloading Othrys, and follows the usual queue, retry and refused-message recovery. Surrounding words and choices with other keys remain. The saved and sent text is a reference such as `[@Monthly plan · Price card · v2](othrys-choice:task-123/price-card/2/billing%2Fperiod)`: each source part is separately percent-encoded. Task and key identifiers travel in the link and stay out of the visible tag. The older saved-page call has a small compatibility alias; the former status, session and snapshot functions are gone.

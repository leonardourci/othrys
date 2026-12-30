---
name: write-front-end
description: Use only when writing or reviewing code under apps/web/ (the React + Vite + Tailwind app). Not needed for CLI, core, store, server or integration work.
paths:
  - "apps/web/**"
---

# Writing the web app

[follow-conventions](../follow-conventions/SKILL.md) applies here too; this skill adds what is specific to `apps/web/`.

- Follow the [UI standards](../../../docs/ui-standards.md) for typography, colors, spacing, icons, motion, hover, components and states. The table lists what ESLint checks and what to review.
- Build UI from the primitives in `apps/web/src/shared/ui/`. When one is missing, add it there and extend it; do not inline a one-off control. When a piece of UI or a browser API gets one shared home, the same change moves every existing use onto it and adds a lint rule that allows the raw version only inside that file, with a message naming what to use instead, as the clipboard rule in `eslint.config.js` does for `CopyButton` and `writeClipboard`. Lint cannot see a look-alike rebuilt from allowed parts, so review looks for one.
- Browser notification registration, permission and subscription calls go through `apps/web/src/notifications/browser.ts`; ESLint allows the raw APIs only there. Keep browser-floor support in worker code too: ordinary Promise constructors work on the supported browsers, while `Promise.withResolvers` does not.
- Android notifications use the same public adapter; its native host bridge lives only in `browser.android.ts`, with host detection in `shared/platform.ts`. Screens never call the bridge directly; ESLint keeps that boundary.
- Screen Wake Lock calls belong in `apps/web/src/voice/screen-awake.ts`; dictation uses `useScreenAwake` through its shared recording path. ESLint rejects raw wake-lock access elsewhere.
- A filter is `FilterButton` (`apps/web/src/shared/ui/filter-button.tsx`) holding `FilterChoices`, with `ChosenFilters` below the search row for what is chosen, or `FilterChip` and `ClearFilters` where the chips stand elsewhere (`filter-choices.tsx` beside it). Several choices can be picked, nothing picked means everything, so there is no “All” choice. ESLint refuses the filter icon anywhere else.
- Never use native-styled controls (`<select>`, `<input type="checkbox">` and friends as the browser draws them) or a third-party styled kit such as DaisyUI. Othrys has one look in every browser.
- Design values come from Tailwind's `@theme` in `apps/web/src/index.css`: colors, spacing, sizes, radii, typography and shadows. Reuse a token before adding one; collapse near-duplicates and record the change in the PR.
- Shared controls own repeated class lists. Screens compose those controls and keep their own class lists short. Add a shared component only for a pattern used in several places.
- ESLint rejects arbitrary utility values and inline styles and sorts classes. Fixed values belong in tokens. Measured geometry and owner-selected sizes use the closed `runtimeStyle` and `applyRuntimeStyle` mechanism described in [Development](../../../docs/development.md#build-and-test); keep the marked chat exception scoped to its rebuild.
- Clock fields, schedule times and clock labels use `formatClockTime`, `parseClockTime`, `clock` and calendar helpers in `#web-shared/time.ts`. ESLint refuses a second clock formatter in either feature or the date/time controls.
- Reuse before building. Search `apps/web/src/shared/ui/` and the feature folders under `apps/web/src/` for a component, hook or formatter that already does the job; build a new one only when nothing composes into it.
- Keep components small: one job each, composed from primitives. A screen reads as a list of named pieces, not one block of JSX. A piece used by one file sits above the exported component in that file; a generic piece several features use moves to `apps/web/src/shared/ui/`. A component that looks generic but carries one feature's logic stays in that feature's folder; when a file comes to hold unrelated concerns, split it along them inside that folder ([follow-conventions](../follow-conventions/SKILL.md#files-and-concerns)).
- Put derived values (labels, classes, formatted text) and compound conditions in named constants above the `return`, not inline in the JSX.
- Read Titan data from the connection store, which receives snapshots and ordered changes over the same resumed WebSocket as live agent activity and chat pages. Don't keep a second copy of either in component state.
- Use the installed React, Vite and Tailwind versions' current APIs, checked against their types or docs, not deprecated props or callbacks.
- Width decides the layout (`max-phone:`); touch or mouse decides the controls. A piece that exists only on a touch screen or only with a mouse lives in its own file, and its call site renders it behind `useTouch()` from `#web-shared/screen.ts`. Never hide it with a class: a component's own display class can override `hidden`.
- Keep accessible names, `aria-label` and `data-*` state attributes stable when you move or rename a component; assistive technology relies on them.
- Chat tokens (commands, skills and task mentions) share one rendering between the composer and sent messages, including their icons, colors and task navigation. Keep surrounding text normal and unknown command or skill names literal.
- Prefer inline creation and editing over modals and dialogs: a new column is created inline at the end of the Titan, card fields edit in place. Reserve overlays for things that truly need them (command palette, confirming a destructive action).

## Conversations

Render Titan and task conversations through `ChatConversation` in `apps/web/src/chat/conversation-view.tsx`. It owns the message list, its contexts and the empty-state presentation. Pass the recipient's entries, status and feature-specific content; do not rebuild that assembly in a screen. ESLint keeps raw `Chat` and `Messages` imports out of conversation screens. Send through `useMessageDelivery` in `apps/web/src/chat/message-delivery.ts`; it owns pending messages, reconciliation, uncertainty, retry and recovery for both recipients. Screens hand in their recorded entries, queue and route. ESLint keeps raw `sendChatMessage` imports out of screens. Queue and refused-message removal share `message-queue.ts`: use its command and recovery helper so removed text only fills an empty composer. Only a definite refusal can be removed from the chat; an uncertain delivery stays visible. Compact card typography excludes everything inside a chat frame.

## Written text

Text people write goes through two shared components, so a new screen gets chips, mentions, skills and images by using them:

- `RichText` (`apps/web/src/shared/ui/rich-text.tsx`) shows agent- or owner-written text: messages, notes, briefs, reports, comments and chat. It renders task, column and skill chips, and every Markdown image, image token and image path as the composer's image chip. Images use the restricted source and viewer. `CollapsibleText` is `RichText` behind "Show more", for notes on task cards; a message in the chat always shows in full. A one-line summary inside a control uses `markdownText`.
- `ComposerField` (`apps/web/src/chat/composer-field.tsx`) is the composer for owner-written prose: the Titan composer, comment notes, task messages and briefs, and any new one. On its own it is a compact box that grows with its text, without the + menu. It handles @ mentions, / skills and commands, chips, images pasted or dropped at the caret, and copies that keep their references. The app provides its tasks, projects, columns and skills once through `ComposerSourcesProvider`. Titan and worker composers share harness, model and effort controls; Fast stays on the Titan composer. A single-line title stays an `Input`.

```tsx
<RichText text={card.intent} />
<ComposerField label="Your message" value={text} change={({ text }) => setText(text)} />
```

## Actions show their result immediately

For reversible edits, publish the result through the shared optimistic resource as soon as the owner acts, then confirm it with the server in the background. Allocate a stable attempt/event ID before sending and retain it across uncertain delivery and retry. Key a created item by its client key, map that key to the confirmed ID, and update its fields in place. Confirmation must keep the same React element and DOM node: no refetch-driven remount, collapse or blink.

On a definite refusal, remove the refused preview and show the server's reason. Restore the draft when useful without replacing a newer edit. A message sent in Titan's chat is the exception: the refused message stays in the chat marked Not sent with the server's reason, and Retry sends it again under the same event ID. While delivery is unconfirmed, retain the preview and show “Checking…”; a timeout or disconnect does not mean the edit failed. Use the shared pending state for these outcomes instead of inventing a second local saved state. Destructive or irreversible actions stay confirm-first; preview the result only after explicit confirmation.

Bad: the editor waits for the server before showing the edit.

```ts
await command(edit)
closeEditor()
```

Good: the command publishes its shared preview synchronously, so the editor closes at once, while its durable ID lets confirmation reconcile it in place. The handler awaits the result and restores the draft on a refusal.

```ts
const saving = command({
  name: 'task',
  args: ['rename', task.key, '--title', title, '--event-id', crypto.randomUUID()],
})
closeEditor()

try {
  await saving
} catch (error) {
  restoreDraft({ title, error })
}
```

Run `pnpm verify` and follow [Testing](../../../docs/testing.md) for behavior tests.

## Pull requests with visible changes

Capture each changed view in an isolated headless browser at desktop and phone widths in light and dark themes. Show before and after screenshots side by side in a `Before | After` table at a reduced width (`<img src="..." width="360">`). Add a short GIF when motion or interaction is the point. Host media on the `pr-media` branch under `pr-<number>/` and link it as `https://github.com/leonardourci/othrys/blob/pr-media/pr-<number>/<file>?raw=true`.

Loaded Titans, project columns, cards, chat rows and task updates stay mounted during scrolling, also inside a project's own list; only done cards that left the board load as its list reaches them. Chat rows far above the end leave the page only while the chat rests at its end (`apps/web/src/chat/old-messages.ts`). Project columns, cards and chat rows render at their real heights, including off-screen rows. Task Activity updates use `content-visibility: auto` to skip off-screen painting. The shared `Chat` component owns chat scroll position. Suggestion lists (`SuggestionPicker` for `@`, `/` and similar menus) mount rows as scrolling or keyboard selection reaches them.

Manage scroll bars in `apps/web/src/index.css`. They are hidden across the app except on chat transcripts, where the thumb appears on hover or while scrolling.

Every opener toggles its menu, popover, filter, window or panel closed on a second activation, from pointer or keyboard. Use `useDisclosure` / `disclosureValue` / `activateDisclosure` in `#web-shared/ui/disclosure.ts`, including persisted and routed state, and compose the shared controls. Keep automatic show operations separate. The `othrys/disclosure-triggers` lint rule guards activation handlers; review indirect callbacks and routes too. See [Opening and closing](../../../docs/ui-standards.md#opening-and-closing).

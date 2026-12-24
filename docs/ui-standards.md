# UI standards

Reuse tokens from `@theme` in `apps/web/src/index.css` and controls from `apps/web/src/shared/ui/` across the browser, Mac app and Android shell.

ESLint checks class order, arbitrary values, inline styles, DOM style access, type sizes, weights, colors, transition timing, hover handlers, icon imports and clipboard writes throughout `apps/web/`, including chat.

| Standard | Rule | Enforced by |
| --- | --- | --- |
| Fonts | The interface and chat use Atkinson Hyperlegible Next (`--font-sans`, `--font-chat`), bundled in `apps/web/public/fonts/`; GFS Neohellenic is the brand (`--font-brand`) and JetBrains Mono is code (`--font-mono`). | Review: add no other `@font-face` |
| Type sizes | Only the scale the text-size settings drive: `text-meta`, `text-ui`, `text-code`, `text-chat`, `text-pane`, `text-workspace`. | `better-tailwindcss/no-restricted-classes` rejects Tailwind's `text-xs` to `text-9xl` |
| Weights | Three: `font-normal` (400), `font-medium` (500), `font-bold` (700). | Lint rejects the other weights and `font-label` |
| Colors | Theme tokens only (`bg-raised`, `text-muted`, `border-line`). Light and dark come from the tokens. | Lint rejects palette colors such as `bg-red-500`, `white` and `black`, and arbitrary values |
| Spacing, radii, borders, shadows | Tailwind's spacing steps from `--spacing`, `rounded-*` from the theme radii, `shadow-*` from the theme shadows. | Lint rejects arbitrary values |
| Icons | Use Tabler and the identity icons through `#web-shared/icons.tsx`. | Lint rejects other packages with `icon` in the name or scope and known alternatives such as Lucide. Review new dependencies for other icon libraries. |
| Motion | One duration and one easing: the theme defaults (`duration-base`, `ease-ui`). A utility never picks another. | Lint rejects every other `duration-*`, `delay-*` and `ease-*` |
| Hover | Use `hover:` or `enabled:hover:` when the primary input can hover. Wrap raw `:hover` in `@media (hover: hover)`. Keep every action reachable by tap and labels readable in both themes. Primary buttons keep their gold fill and brighten on hover. | Lint rejects `onMouseEnter`, `onMouseLeave`, `onMouseOver`, `onMouseOut`, `onMouseMove`, `onPointerEnter` and `onPointerOver` in JSX. Review CSS and contrast. |
| Components | Build from `apps/web/src/shared/ui/`; never native selects, pickers, dialogs, alerts or `title` tooltips. | `othrys/native-ui`, `no-alert` |
| Chips | Every chip is a `Chip`, `ChipButton` or `ChipLink` from `apps/web/src/shared/ui/chip.tsx`, laid out in a `ChipList`. Its `look` marks the one in use (`selected`) or a stand-in such as Automatic (`empty`); `remove` adds the cross. `AddChip` shows only a +: its name is for screen readers and the tooltip, with no text beside it. | Lint rejects the chip's class list (`rounded-full`, a border and `px-*`) outside that file |
| Setting rows | Use `SettingRow` for the icon, name and description. Place the control below the description and the optional preview on the right or below on phones. Mark changes with a gold icon and a “changed” badge. Put one reset button to the right of the changed setting’s name. Use the shared `IconButton` with its quiet hover style, label it `Reset to default (<value>)` and ask for confirmation before resetting. | Review, `tests/browser/settings.test.ts` |
| Copy | Every copy action is a `CopyButton`, which shows a check mark after copying and says when the copy failed. Anything else writes through `writeClipboard` in `apps/web/src/shared/clipboard.ts`. | Lint rejects `navigator.clipboard` outside that file. Review looks for a copy control rebuilt from other parts. |
| Shortcuts | Every app-level keyboard shortcut is declared in `apps/web/src/shared/shortcuts.ts` with its key and label, and matched with `matchesShortcut` or `useShortcut`. Keys that belong to one field, such as Enter, Escape or Mod+Z in an editor, stay with the field. | Lint rejects a modifier check combined with a single-key comparison outside that file. Review looks for a shortcut matched another way. |
| States | Every list, page and fetch has a designed empty, error and loading state, built from the shared components, shown only when something needs the owner. | Review |

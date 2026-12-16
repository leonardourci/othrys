# UI standards

One look in every browser, the Mac app and the Android shell. Tokens live in `@theme` in `ui/src/index.css`; shared controls live in `ui/src/shared/ui/`. Reuse a token or control before adding one.

ESLint enforces what it can on the files a branch changes (`eslint/changed-files.js`: committed, uncommitted and new files compared with `origin/main`). The repo-wide pass brings older files up to these rules, after which the rules cover every file.

| Standard | Rule | Enforced by |
| --- | --- | --- |
| Fonts | The interface and chat use one reading family (`--font-sans`, `--font-chat`); GFS Neohellenic is the brand (`--font-brand`) and JetBrains Mono is code (`--font-mono`). | Review: add no other `@font-face` |
| Type sizes | Only the scale the text-size settings drive: `text-meta`, `text-ui`, `text-code`, `text-chat`, `text-pane`, `text-workspace`. | `better-tailwindcss/no-restricted-classes` rejects Tailwind's `text-xs` to `text-9xl` |
| Weights | Three: `font-normal` (400), `font-medium` (500), `font-bold` (700). | Lint rejects the other weights and `font-label` |
| Colors | Theme tokens only (`bg-raised`, `text-muted`, `border-line`). Light and dark come from the tokens. | Lint rejects palette colors such as `bg-red-500`, `white` and `black`, and arbitrary values |
| Spacing, radii, borders, shadows | Tailwind's spacing steps from `--spacing`, `rounded-*` from the theme radii, `shadow-*` from the theme shadows. | Lint rejects arbitrary values |
| Icons | Tabler plus the identity icons, through `#web-shared/icons.tsx`. | Lint rejects other icon libraries in every file |
| Motion | One duration and one easing: the theme defaults (`duration-base`, `ease-ui`). A utility never picks another. | Lint rejects every other `duration-*`, `delay-*` and `ease-*` |
| Hover | Style hover with the `hover:` variant (or `enabled:hover:`). Tailwind applies it only when the primary input can hover, so touch never sticks on a hover state. In `index.css`, wrap `:hover` in `@media (hover: hover)`. Every action stays reachable by tap, so nothing exists only on hover. A hover color never changes a control's text contrast: keep the fill, adjust brightness or add a surface that the text still reads on. | Lint rejects `onMouse*` and `onPointer*` enter, leave, over and out handlers |
| Components | Build from `ui/src/shared/ui/`; never native selects, pickers, dialogs, alerts or `title` tooltips. | `othrys/native-ui`, `no-alert` |
| States | Every list, page and fetch has a designed empty, error and loading state, built from the shared components, shown only when something needs the owner. | Review |

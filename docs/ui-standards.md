# UI standards

Reuse tokens from `@theme` in `ui/src/index.css` and controls from `ui/src/shared/ui/` across the browser, Mac app and Android shell.

ESLint checks type sizes, weights, colors, transition timing, hover handlers and icon imports in every `.ts` and `.tsx` file under `ui/`. The chat folder (`ui/src/titan/`) keeps only its exception for arbitrary values. A rule that has a real exception is turned off on that line with `eslint-disable-next-line` and a reason.

| Standard | Rule | Enforced by |
| --- | --- | --- |
| Fonts | The interface and chat use Atkinson Hyperlegible Next (`--font-sans`, `--font-chat`), bundled in `ui/public/fonts/`; GFS Neohellenic is the brand (`--font-brand`) and JetBrains Mono is code (`--font-mono`). | Review: add no other `@font-face` |
| Type sizes | Only the scale the text-size settings drive: `text-meta`, `text-ui`, `text-code`, `text-chat`, `text-pane`, `text-workspace`. | `better-tailwindcss/no-restricted-classes` rejects Tailwind's `text-xs` to `text-9xl` |
| Weights | Three: `font-normal` (400), `font-medium` (500), `font-bold` (700). | Lint rejects the other weights and `font-label` |
| Colors | Theme tokens only (`bg-raised`, `text-muted`, `border-line`). Light and dark come from the tokens. | Lint rejects palette colors such as `bg-red-500`, `white` and `black`, and arbitrary values |
| Spacing, radii, borders, shadows | Tailwind's spacing steps from `--spacing`, `rounded-*` from the theme radii, `shadow-*` from the theme shadows. | Lint rejects arbitrary values |
| Icons | Use Tabler and the identity icons through `#web-shared/icons.tsx`. | Lint rejects other packages with `icon` in the name or scope and known alternatives such as Lucide. Review new dependencies for other icon libraries. |
| Motion | One duration and one easing: the theme defaults (`duration-base`, `ease-ui`). A utility never picks another. | Lint rejects every other `duration-*`, `delay-*` and `ease-*` |
| Hover | Use `hover:` or `enabled:hover:` when the primary input can hover. Wrap raw `:hover` in `@media (hover: hover)`. Keep every action reachable by tap and labels readable in both themes. Primary buttons keep their gold fill and brighten on hover. | Lint rejects `onMouseEnter`, `onMouseLeave`, `onMouseOver`, `onMouseOut`, `onMouseMove`, `onPointerEnter` and `onPointerOver` in JSX. Review CSS and contrast. |
| Components | Build from `ui/src/shared/ui/`; never native selects, pickers, dialogs, alerts or `title` tooltips. | `othrys/native-ui`, `no-alert` |
| States | Every list, page and fetch has a designed empty, error and loading state, built from the shared components, shown only when something needs the owner. | Review |

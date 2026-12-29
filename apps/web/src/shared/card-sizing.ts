const styles = typeof document === 'undefined' ? undefined : getComputedStyle(document.documentElement)
const spacing = styles?.getPropertyValue('--spacing').trim() ?? ''
const rootFont = parseFloat(styles?.fontSize ?? '16')
const parsedSpacing = parseFloat(spacing) * (spacing.endsWith('rem') ? rootFont : 1)
const unit = Number.isFinite(parsedSpacing) ? parsedSpacing : 4

const closedMinimumWidth = parseFloat(styles?.getPropertyValue('--spacing-card-min') ?? '')
const closedMinimumHeight = parseFloat(
  styles?.getPropertyValue('--spacing-card-closed-height') ?? '',
)
const subtaskIndent = parseFloat(styles?.getPropertyValue('--spacing-subtask-indent') ?? '')
const floatingWidth = parseFloat(styles?.getPropertyValue('--spacing-floating-card') ?? '')
let phoneBreakpoint: number | undefined

export const WORKSPACE_SIZING = {
  subtaskIndent: Number.isFinite(subtaskIndent) ? subtaskIndent : 26,
  cardGap: unit * 2,
} as const

export function phoneLayout({ width }: { width: number }) {
  if (phoneBreakpoint === undefined) {
    const breakpoint = parseFloat(styles?.getPropertyValue('--breakpoint-phone') ?? '')

    if (!Number.isFinite(breakpoint)) {
      return false
    }

    phoneBreakpoint = breakpoint
  }

  return width < phoneBreakpoint
}

export const CARD_SIZING = {
  closed: {
    minWidth: Number.isFinite(closedMinimumWidth) ? closedMinimumWidth : 260,
    minHeight: Number.isFinite(closedMinimumHeight) ? closedMinimumHeight : 96,
  },
  nest: {
    hoverScale: 0.84,
    dropScale: 0.12,
  },
} as const

export const FLOATING_CARDS = {
  width: Number.isFinite(floatingWidth) ? floatingWidth : 380,
  minWidth: 340,
  gap: unit * 3,
  padding: unit * 2,
} as const

export const floatingCardsFitting = ({
  width,
  card = FLOATING_CARDS.width,
}: {
  width: number
  card?: number
}) => {
  const {
    gap,
    padding,
  } = FLOATING_CARDS
  const room = width - padding * 2

  return Math.max(
    1,
    Math.floor((room + gap) / (card + gap)),
  )
}

export const widestFloatingCard = ({
  width,
  cards,
}: {
  width: number
  cards: number
}) => {
  const {
    gap,
    padding,
  } = FLOATING_CARDS
  const room = width - padding * 2

  return Math.floor((room + gap) / cards - gap)
}

function cardGrid({
  width,
  gap = WORKSPACE_SIZING.cardGap,
}: {
  width: number
  gap?: number
}) {
  const columns = Math.max(
    1,
    Math.floor((width + gap) / (CARD_SIZING.closed.minWidth + gap)),
  )

  return {
    columns,
    cell: (width - gap * (columns - 1)) / columns,
  }
}

export function liftedCardSize({
  size,
  columnWidth,
  gap,
  indent = 0,
  open = false,
}: {
  size: {
    width: number
    height: number
  }
  columnWidth: number
  gap: number
  indent?: number
  open?: boolean
}) {
  const grid = cardGrid({
    width: columnWidth,
    gap,
  })
  const cell = grid.cell - indent

  if (!open && size.width <= Math.ceil(cell)) {
    return size
  }

  return {
    width: Math.min(
      size.width,
      cell,
    ),
    height: open ? CARD_SIZING.closed.minHeight : size.height,
  }
}

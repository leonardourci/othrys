import type { CSSProperties } from 'react'

const DIMENSIONS = [
  'width',
  'height',
  'left',
  'top',
  'fontSize',
  'maxHeight',
  'minHeight',
  'minWidth',
  'flexBasis',
] as const
const TRANSFORMS = [
  'translate',
  'transformOrigin',
  'transform',
] as const
const VARIABLES = {
  uiFont: '--text-ui',
  chatFont: '--text-chat',
  codeFont: '--text-code',
  sliderFill: '--fill',
  settingsSearchHeight: '--settings-search-height',
  commentJumpDuration: '--comment-jump-duration',
  chatScrollbar: '--chat-scrollbar',
  chatWidth: '--chat-width',
  picturesInRow: '--pictures-in-row',
  floatingCard: '--spacing-floating-card',
  projectListHeight: '--project-list-height',
  projectListShare: '--project-list-share',
} as const

type Dimension = typeof DIMENSIONS[number]
type Transform = typeof TRANSFORMS[number]
type Variable = keyof typeof VARIABLES

export type RuntimeStyle = Partial<Record<Dimension, number | string>>
  & Partial<Record<Transform | Variable, string>>
  & { zIndex?: number }

export function runtimeStyle({ ...values }: RuntimeStyle): CSSProperties {
  const style: Record<string, number | string> = {}

  if (values.zIndex !== undefined) {
    style.zIndex = values.zIndex
  }

  for (const property of [
    ...DIMENSIONS,
    ...TRANSFORMS,
  ]) {
    const value = values[property]

    if (value !== undefined) {
      style[property] = value
    }
  }

  for (const property of Object.keys(VARIABLES) as Variable[]) {
    const value = values[property]

    if (value !== undefined) {
      style[VARIABLES[property]] = value
    }
  }

  return style
}

export function applyRuntimeStyle({
  element,
  values,
}: {
  element: HTMLElement
  values: RuntimeStyle
}) {
  for (const [
    property,
    value,
  ] of Object.entries(runtimeStyle(values))) {
    const name = property.replace(
      /[A-Z]/g,
      letter => `-${letter.toLowerCase()}`,
    )
    const setting = typeof value === 'number' && property !== 'zIndex' ? `${value}px` : String(value)
    element.style.setProperty(
      name,
      setting,
    )
  }
}

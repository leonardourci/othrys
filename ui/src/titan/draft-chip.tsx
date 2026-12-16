import type { ComponentProps } from 'react'

export const COLUMN_CHIP_TONE = 'bg-chip-column-fill text-chip-column shadow-chip-column'

export function DraftChip({
  className = '',
  ...props
}: ComponentProps<'span'>) {
  const tone = '-mx-(--spacing-chip-inline) cursor-pointer bg-gold-wash px-(--spacing-chip-inline) py-(--chip-pad) text-gold shadow-chip-reference data-[kind=column]:cursor-default data-[kind=file]:cursor-default data-[kind=slot]:bg-transparent data-[kind=slot]:text-muted data-[kind=slot]:italic [&:is([data-kind=column],[data-kind=task])]:bg-chip-column-fill [&:is([data-kind=column],[data-kind=task])]:text-chip-column [&:is([data-kind=column],[data-kind=task])]:shadow-chip-column'

  return <span {...props} className={`draft-chip reference rounded-compact box-decoration-clone [:where(.markdown,.message_.message-lead)_&:not(.composer-field_*)]:inline-block [:where(.markdown,.message_.message-lead)_&:not(.composer-field_*)]:max-w-full [:where(.markdown,.message_.message-lead)_&:not(.composer-field_*)]:leading-(--chip-text) ${tone} ${className}`} />
}

export function ChipIcon({
  className = '',
  ...props
}: ComponentProps<'span'>) {
  return <span {...props} className={`chip-icon relative inline [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:left-1/2 [&>svg]:-translate-x-1/2 [&>svg]:-translate-y-1/2 ${className}`} />
}

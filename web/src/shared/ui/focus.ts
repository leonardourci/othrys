export const isEditing = ({ target }: { target: Element }) =>
  !!target.closest('input,textarea,[contenteditable]')

export function focusElement({ selector }: { selector: string }) {
  const element = document.querySelector<HTMLElement>(selector)

  if (!element) {
    return false
  }

  element.focus({ preventScroll: true })
  element.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
  })

  return document.activeElement === element
}

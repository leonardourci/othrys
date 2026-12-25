export function scrollParent({ element }: { element: HTMLElement }) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) {
      return parent
    }
  }

  return null
}

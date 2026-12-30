const SCROLLS = /auto|scroll/

const parentWhere = ({
  element,
  matches,
}: {
  element: HTMLElement
  matches({ parent }: { parent: HTMLElement }): boolean
}) => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const {
      overflowY,
      position,
    } = getComputedStyle(parent)

    if (SCROLLS.test(overflowY) && matches({ parent })) {
      return parent
    }

    if (position === 'fixed') {
      return null
    }
  }

  return null
}

export const scrollParent = ({ element }: { element: HTMLElement }) => parentWhere({
  element,
  matches: () => true,
})

// The parent a wheel turned over the element would move: a list at its end hands the wheel on.
export const wheelParent = ({
  element,
  down,
}: {
  element: HTMLElement
  down: boolean
}) => parentWhere({
  element,
  matches: ({ parent }) => down
    ? parent.scrollTop + parent.clientHeight < parent.scrollHeight - 1
    : parent.scrollTop > 0,
})

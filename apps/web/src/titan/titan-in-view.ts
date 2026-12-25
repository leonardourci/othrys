const EDGE_TOLERANCE = 2

export const titanInView = ({ titan }: { titan: HTMLElement }) => {
  const box = titan.getBoundingClientRect()

  return box.left >= -EDGE_TOLERANCE && box.right <= innerWidth + EDGE_TOLERANCE
}

export const showTitan = ({ titan }: { titan: HTMLElement }) => {
  if (!titanInView({ titan })) {
    titan.scrollIntoView({
      inline: 'start',
      block: 'nearest',
    })
  }
}

import { createContext, memo, useContext, useState, type ReactNode } from 'react'

const Covered = createContext(false)

const LastDrawn = memo(
  function LastDrawn({ children }: {
    frozen: boolean
    children: ReactNode
  }) {
    return children
  },
  // eslint-disable-next-line othrys/object-params -- React owns the memo comparison signature.
  (
    _previous,
    next,
  ) => next.frozen,
)

// Settings and Memory open over the workspace, which stays mounted as last drawn until they close.
export function KeepWhileCovered({
  covered,
  children,
}: {
  covered: boolean
  children: ReactNode
}) {
  const [
    shown,
    setShown,
  ] = useState(!covered)

  if (!covered && !shown) {
    setShown(true)
  }

  // Loaded behind a page, the workspace keeps filling in so its first showing has nothing left to build.
  const frozen = covered && shown

  return (
    <Covered value={covered}>
      <LastDrawn frozen={frozen}>{children}</LastDrawn>
    </Covered>
  )
}

export const useCovered = () => useContext(Covered)

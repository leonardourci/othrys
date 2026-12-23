import { createContext, memo, useContext, type ReactNode } from 'react'

const Covered = createContext(false)

const LastDrawn = memo(
  function LastDrawn({ children }: {
    covered: boolean
    children: ReactNode
  }) {
    return children
  },
  // eslint-disable-next-line othrys/object-params -- React owns the memo comparison signature.
  (
    _previous,
    next,
  ) => next.covered,
)

// Settings and Memory open over the workspace, which stays mounted as last drawn until they close.
export function KeepWhileCovered({
  covered,
  children,
}: {
  covered: boolean
  children: ReactNode
}) {
  return (
    <Covered value={covered}>
      <LastDrawn covered={covered}>{children}</LastDrawn>
    </Covered>
  )
}

export const useCovered = () => useContext(Covered)

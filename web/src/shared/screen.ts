import { useEffect, useState } from 'react'

const TOUCH_SCREEN = '(pointer: coarse) and (hover: none)'

const isTouch = () => matchMedia(TOUCH_SCREEN).matches

export function useTouch() {
  const [
    touch,
    setTouch,
  ] = useState(isTouch)

  useEffect(
    () => {
      const query = matchMedia(TOUCH_SCREEN)
      const update = () => setTouch(query.matches)
      query.addEventListener(
        'change',
        update,
      )
      update()

      return () => query.removeEventListener(
        'change',
        update,
      )
    },
    [],
  )

  return touch
}

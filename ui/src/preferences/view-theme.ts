import { useEffect } from 'react'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'
import type { ViewPreferences } from '#preferences/model.ts'

// The Linux app paints its window controls with this color. Browsers have no overlay.
function colorWindowControls() {
  const { windowControlsOverlay } = navigator as Navigator & {
    windowControlsOverlay?: { visible: boolean }
  }

  if (!windowControlsOverlay?.visible) {
    return
  }

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    ?? document.head.appendChild(Object.assign(
      document.createElement('meta'),
      { name: 'theme-color' },
    ))
  meta.content = getComputedStyle(document.documentElement).getPropertyValue('--color-background')
}

export function useViewTheme({
  view,
  active = true,
}: {
  view: ViewPreferences
  active?: boolean
}) {
  useEffect(
    () => {
      if (!active) {
        return
      }

      const root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)')
      applyRuntimeStyle({
        element: root,
        values: {
          uiFont: `${view.fontSize}px`,
          chatFont: `${view.chatFontSize}px`,
          codeFont: `${view.codeFontSize}px`,
        },
      })

      const apply = () => {
        root.dataset.theme = view.theme === 'system' ? (dark.matches ? 'dark' : 'light') : view.theme
        colorWindowControls()
      }

      apply(); dark.addEventListener(
        'change',
        apply,
      )

      return () => dark.removeEventListener(
        'change',
        apply,
      )
    },
    [
      view.theme,
      view.fontSize,
      view.chatFontSize,
      view.codeFontSize,
      active,
    ],
  )
}

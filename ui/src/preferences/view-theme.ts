import { useEffect } from 'react'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'
import type { ViewPreferences } from '#preferences/model.ts'

function publishWindowControlsColor() {
  const color = getComputedStyle(document.documentElement).getPropertyValue('--color-background')
    .trim()
  const existing = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')

  if (existing) {
    if (existing.content !== color) {
      existing.content = color
    }

    return
  }

  const meta = document.createElement('meta')
  meta.name = 'theme-color'
  meta.content = color
  document.head.appendChild(meta)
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
      const { windowControlsOverlay } = navigator as Navigator & {
        windowControlsOverlay?: EventTarget & { visible: boolean }
      }

      const updateWindowControls = () => {
        if (windowControlsOverlay?.visible) {
          publishWindowControlsColor()
        }
      }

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
        updateWindowControls()
      }

      apply(); dark.addEventListener(
        'change',
        apply,
      )

      windowControlsOverlay?.addEventListener(
        'geometrychange',
        updateWindowControls,
      )

      return () => {
        dark.removeEventListener(
          'change',
          apply,
        )
        windowControlsOverlay?.removeEventListener(
          'geometrychange',
          updateWindowControls,
        )
      }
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

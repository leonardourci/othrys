import { useEffect } from 'react'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'
import type { ViewPreferences } from '#preferences/model.ts'

export function publishWindowControlsColor() {
  const { windowControlsOverlay } = navigator as Navigator & {
    windowControlsOverlay?: EventTarget & { visible: boolean }
  }

  if (!windowControlsOverlay?.visible) {
    return
  }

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
        publishWindowControlsColor()
      }

      apply(); dark.addEventListener(
        'change',
        apply,
      )

      windowControlsOverlay?.addEventListener(
        'geometrychange',
        publishWindowControlsColor,
      )

      return () => {
        dark.removeEventListener(
          'change',
          apply,
        )
        windowControlsOverlay?.removeEventListener(
          'geometrychange',
          publishWindowControlsColor,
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

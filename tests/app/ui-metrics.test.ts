// Runs for: apps/server/diagnostics, apps/web/src/app, apps/web/src/connection, apps/web/src/poleis/polis-bar.tsx, apps/web/src/poleis/polis-last-titan.ts, apps/web/src/poleis/polis-looks.tsx, apps/web/src/titan
// Holds: the page's bounded, aggregated performance measurements, the window a slow frame names, and Logs Off.
/* eslint-disable othrys/object-params -- These fakes implement browser-owned callback and constructor signatures. */
import { afterEach, expect, test, vi } from 'vitest'
import { recordUIRender, setUIMetricsEnabled, startUIMetrics, timeUIFlow, trackUIDrag, UI_METRICS_INTERVAL_MS } from '../../apps/web/src/app/ui-metrics.ts'
import { useFakeClock } from '../setup/clock.ts'
import type { PageLine } from '#diagnostics/log-line.ts'

class Observer {
  static supportedEntryTypes = [
    'longtask',
    'event',
    'long-animation-frame',
  ]

  static callbacks = new Map<string, PerformanceObserverCallback>()
  type = ''
  readonly callback: PerformanceObserverCallback
  constructor(callback: PerformanceObserverCallback) {
    this.callback = callback
  }

  observe({ type }: { type: string }) {
    this.type = type
    Observer.callbacks.set(
      type,
      this.callback,
    )
  }

  disconnect() {
    Observer.callbacks.delete(this.type)
  }

  static deliver({
    type,
    entries,
  }: {
    type: string
    entries: object[]
  }) {
    Observer.callbacks.get(type)?.(
      { getEntries: () => entries } as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    )
  }
}

class Control {
  tagName = 'BUTTON'
  readonly surface: string
  constructor(surface = 'settings') {
    this.surface = surface
  }

  closest(selector: string) {
    return selector.includes('button') || selector.includes('data-ui-') ? this : null
  }

  getAttribute(name: string) {
    if (name === 'data-ui-surface') {
      return this.surface
    }

    if (name === 'data-ui-action') {
      return 'fold_tasks'
    }

    return null
  }
}

let cleanup: (() => void) | undefined
let openWindow: Control | null = null

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  openWindow = null
  vi.unstubAllGlobals()
  Observer.callbacks.clear()
})

function start() {
  const clock = useFakeClock()
  vi.stubGlobal(
    'PerformanceObserver',
    Observer,
  )
  vi.stubGlobal(
    'Element',
    Control,
  )
  vi.stubGlobal(
    'document',
    { querySelector: () => openWindow },
  )
  vi.stubGlobal(
    'addEventListener',
    vi.fn(),
  )
  vi.stubGlobal(
    'removeEventListener',
    vi.fn(),
  )
  setUIMetricsEnabled({ enabled: true })
  const lines: PageLine[] = []
  cleanup = startUIMetrics({ log: line => lines.push(line) })

  return {
    lines,
    clock,
  }
}

test(
  'browser measurements add up per kind, name the open window and count one interaction once',
  () => {
    const {
      lines,
      clock,
    } = start()
    Observer.deliver({
      type: 'longtask',
      entries: [
        { duration: 80 },
        { duration: 120 },
      ],
    })
    Observer.deliver({
      type: 'long-animation-frame',
      entries: [
        {
          duration: 90,
          blockingDuration: 40,
          scripts: [
            {
              duration: 70,
              invoker: 'timer',
            },
          ],
        },
      ],
    })
    openWindow = new Control('machines')
    Observer.deliver({
      type: 'long-animation-frame',
      entries: [{ duration: 70 }],
    })
    Observer.deliver({
      type: 'event',
      entries: [
        {
          interactionId: 7,
          duration: 160,
          startTime: 0,
          processingStart: 20,
          processingEnd: 100,
          target: new Control(),
        },
        {
          interactionId: 7,
          duration: 200,
          startTime: 0,
          processingStart: 30,
          processingEnd: 150,
          target: new Control(),
        },
        {
          interactionId: 0,
          duration: 500,
          target: new Control(),
        },
      ],
    })
    Array.from(
      { length: 11 },
      () => recordUIRender({
        surface: 'chat',
        titanId: 'sample',
        ms: 8,
      }),
    )
    const finish = timeUIFlow({
      surface: 'settings',
      action: 'settings.open',
    })
    clock.advance({ ms: 25 })
    finish(); finish()
    expect(lines).toEqual([])
    clock.advance({ ms: UI_METRICS_INTERVAL_MS })
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        operation: 'page.long-task',
        count: 2,
        totalMs: 200,
        ms: 120,
      }),
      expect.objectContaining({
        operation: 'page.slow-frame',
        surface: 'machines',
        ms: 70,
      }),
      expect.objectContaining({
        operation: 'page.slow-frame',
        surface: 'workspace',
        ms: 90,
      }),
      expect.objectContaining({
        operation: 'page.slow-interaction',
        surface: 'settings',
        action: 'fold_tasks',
        count: 1,
        ms: 200,
      }),
      expect.objectContaining({
        operation: 'page.react-commit',
        titanId: 'sample',
        surface: 'chat',
        count: 11,
        ms: 8,
      }),
      expect.objectContaining({
        operation: 'page.flow',
        count: 1,
        ms: 25,
      }),
    ]))
  },
)

test(
  'Logs Off drops what was measured and measures nothing, and On measures again',
  () => {
    const {
      lines,
      clock,
    } = start()
    timeUIFlow({
      surface: 'workspace',
      action: 'history.open',
    })()
    const finish = timeUIFlow({
      surface: 'workspace',
      action: 'task.open',
    })
    setUIMetricsEnabled({ enabled: false })
    expect(Observer.callbacks.size).toBe(0)
    finish()
    clock.advance({ ms: UI_METRICS_INTERVAL_MS })
    expect(lines).toEqual([])

    setUIMetricsEnabled({ enabled: true })
    timeUIFlow({
      surface: 'workspace',
      action: 'project.open',
    })()
    clock.advance({ ms: UI_METRICS_INTERVAL_MS })
    expect(lines.filter(line => line.operation === 'page.flow').map(line => line.action)).toEqual(['project.open'])
  },
)

test(
  'a drag in progress when the page closes still logs its frames',
  () => {
    const { lines } = start()
    let tick: FrameRequestCallback | undefined
    vi.stubGlobal(
      'document',
      {
        visibilityState: 'visible',
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    )
    vi.stubGlobal(
      'requestAnimationFrame',
      (callback: FrameRequestCallback) => {
        tick = callback

        return 1
      },
    )
    vi.stubGlobal(
      'cancelAnimationFrame',
      () => {},
    )
    trackUIDrag({ action: 'task' })
    tick?.(200); tick?.(216); tick?.(264)
    cleanup?.()
    cleanup = undefined
    expect(lines).toContainEqual(expect.objectContaining({
      operation: 'page.drag-frames',
      action: 'task',
      frames: 2,
      worstFrameMs: 48,
    }))
  },
)

test(
  'untrusted action names are left out, and the groups and entries of one interval stay bounded',
  () => {
    const {
      lines,
      clock,
    } = start()
    timeUIFlow({
      surface: 'chat',
      action: 'private owner text',
    })()
    Array.from(
      { length: 40 },
      (
        _,
        index,
      ) => timeUIFlow({
        surface: 'chat',
        action: `flow.${index}`,
      })(),
    )
    clock.advance({ ms: UI_METRICS_INTERVAL_MS })
    expect(lines.filter(line => line.operation === 'page.flow')).toHaveLength(32)
    Observer.deliver({
      type: 'longtask',
      entries: Array.from(
        { length: 200 },
        () => ({ duration: 80 }),
      ),
    })
    clock.advance({ ms: UI_METRICS_INTERVAL_MS })
    expect(lines.find(line => line.operation === 'page.long-task')).toMatchObject({ count: 128 })
    expect(JSON.stringify(lines)).not.toContain('private owner text')
  },
)

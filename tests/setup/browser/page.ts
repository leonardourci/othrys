import { chromium, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from 'playwright-core'
import { afterAll, afterEach, expect } from 'vitest'

const NO_KEYCHAIN_PROMPT = [
  '--use-mock-keychain',
  '--password-store=basic',
]
const INSTANT_WHEEL_STEPS = ['--disable-smooth-scrolling']
const CHROME_FLAGS = [
  ...NO_KEYCHAIN_PROMPT,
  ...INSTANT_WHEEL_STEPS,
]
const VIEWPORT = {
  width: 1440,
  height: 900,
}

type Engine = 'chrome' | 'chromium' | 'webkit'

const launch = ({ engine }: { engine: Engine }) => engine === 'webkit'
  ? webkit.launch({ headless: true })
  : chromium.launch({
    channel: engine === 'chrome' ? 'chrome' : undefined,
    headless: true,
    args: CHROME_FLAGS,
  })

const browsers = new Map<Engine, Promise<Browser>>()
const contexts = new Set<BrowserContext>()

afterEach(async () => {
  // A route still answering when its page closes would otherwise reject outside any test and fail the whole run.
  // It is not awaited: a frozen page never confirms it, and the errors are ignored from the call on.
  for (const routed of [...contexts].flatMap(context => [
    context,
    ...context.pages(),
  ])) {
    routed.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined)
  }

  await Promise.all([...contexts].map(context => context.close()))
  contexts.clear()
})

afterAll(async () => {
  await Promise.all([...browsers.values()].map(async browser => (await browser).close()))
})

export async function openShadows({ page }: { page: Page }) {
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow

    Element.prototype.attachShadow = function () {
      return attach.call(
        this,
        { mode: 'open' },
      )
    }
  })
}

export async function openTitan({
  port,
  titanId,
  engine = 'chrome',
  reducedMotion = false,
  viewport = VIEWPORT,
  touch = false,
  timezone,
  locale,
  recordVideo,
  beforeLoad,
}: {
  port: number
  titanId: string
  engine?: Engine
  reducedMotion?: boolean
  viewport?: typeof VIEWPORT
  touch?: boolean
  timezone?: string
  locale?: string
  recordVideo?: BrowserContextOptions['recordVideo']
  beforeLoad?({ page }: { page: Page }): Promise<void>
}): Promise<Page> {
  let browser = browsers.get(engine)

  if (!browser) {
    browser = launch({ engine })
    browsers.set(
      engine,
      browser,
    )
  }

  let launched: Browser

  try {
    launched = await browser
  } catch (error) {
    if (browsers.get(engine) === browser) {
      browsers.delete(engine)
    }

    throw error
  }

  const context = await launched.newContext({
    viewport,
    hasTouch: touch,
    isMobile: touch,
    timezoneId: timezone,
    locale,
    recordVideo,
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
  })
  contexts.add(context)
  const page = await context.newPage()
  await beforeLoad?.({ page })
  await page.goto(`http://127.0.0.1:${port}/titan/${titanId}/`)

  return page
}

export const placeWindow = ({
  page,
  front = true,
  visible = true,
}: {
  page: Page
  front?: boolean
  visible?: boolean
}) => page.evaluate(
  place => {
    Object.defineProperties(
      document,
      {
        hasFocus: {
          configurable: true,
          value: () => place.front,
        },
        hidden: {
          configurable: true,
          value: !place.visible,
        },
        visibilityState: {
          configurable: true,
          value: place.visible ? 'visible' : 'hidden',
        },
      },
    )
    window.dispatchEvent(new Event(place.front ? 'focus' : 'blur'))
    document.dispatchEvent(new Event('visibilitychange'))
  },
  {
    front,
    visible,
  },
)

export const endlessMotion = ({ page }: { page: Page }) => page.evaluate(() => [
  ...new Set(document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations === Infinity)
    .map(animation => animation.playState)),
])

export async function outdatePage({ page }: { page: Page }) {
  const reconnected = Promise.withResolvers<void>()
  let greeted = false
  page.on(
    'websocket',
    socket => socket.on(
      'framereceived',
      ({ payload }) => {
        greeted ||= payload.includes('"type":"hello"')

        if (greeted && payload.includes('"type":"latest"')) {
          reconnected.resolve()
        }
      },
    ),
  )
  await page.evaluate(() => {
    Reflect.set(
      window,
      'openedBeforeUpgrade',
      true,
    )
    document.querySelector('meta[name=othrys-build]')!.setAttribute(
      'content',
      'an-earlier-build',
    )
  })

  return {
    reconnected: reconnected.promise,
    stillOpen: () => page.evaluate(() => Reflect.has(
      window,
      'openedBeforeUpgrade',
    )),
    newBuildLoaded: () => page.waitForFunction(() => !Reflect.has(
      window,
      'openedBeforeUpgrade',
    )),
  }
}

export const nextFrames = ({
  page,
  count,
}: {
  page: Page
  count: number
}) => page.evaluate(
  async frames => {
    for (let frame = 0; frame < frames; frame++) {
      await new Promise(requestAnimationFrame)
    }
  },
  count,
)

// KEEP: for a moment after a frame loads or moves, Chrome still gives a press on it to the page outside.
export const takesPresses = ({
  target,
  position,
}: {
  target: Locator
  position?: {
    x: number
    y: number
  }
}) => expect.poll(async () => {
  await target.hover({ position })

  return target.evaluate(element => element.matches(':hover'))
}).toBe(true)

export async function pressInFrame({ target }: { target: Locator }) {
  await takesPresses({ target })
  await target.click()
}

export async function holdSends({ page }: { page: Page }): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const send = WebSocket.prototype.send
    const held: (() => void)[] = []

    // eslint-disable-next-line othrys/object-params -- the browser owns the send signature.
    WebSocket.prototype.send = function (message) {
      held.push(() => send.call(
        this,
        message,
      ))
    }

    Object.assign(
      window,
      {
        letGo: () => {
          WebSocket.prototype.send = send
          held.forEach(sendHeld => sendHeld())
        },
      },
    )
  })

  return () => page.evaluate(() => (window as unknown as { letGo(): void }).letGo())
}

// KEEP: What takes a press beside the card, in steps small enough to meet a line that resizes something.
export const pressableAround = ({
  page,
  id,
}: {
  page: Page
  id: string
}): Promise<string[]> => page.evaluate(
  id => {
    const card = document.querySelector(`[data-floating-card="${id}"]`)!
    const found = new Set<string>()

    for (let x = 1; x < innerWidth; x += 4) {
      for (let y = 1; y < innerHeight; y += 40) {
        const top = document.elementFromPoint(
          x,
          y,
        )

        if (top && !card.contains(top)) {
          found.add(top.getAttribute('aria-label') ?? top.className.toString())
        }
      }
    }

    return [...found]
  },
  id,
)

export const focusFromPill = async ({
  page,
  card,
}: {
  page: Page
  card: Locator
}) => {
  await card.hover()
  await page.locator('.card-menu:popover-open').getByRole(
    'button',
    {
      name: 'Focus',
      exact: true,
    },
  )
    .click()
}

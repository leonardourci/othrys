/* eslint-disable othrys/object-params -- Playwright owns the signature of route handlers. */
import { beforeAll, expect, test } from 'vitest'
import type { Page, Route } from 'playwright-core'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'
import { nameInPolis } from './titans.ts'

type MicrophoneTestWindow = Window & {
  microphone?: MediaStream
  voiceGain?: GainNode
  voiceCloses?: number
  resumeWaveform?: () => void
  waveformLevel?: number
  waveformReads?: number
}

const MOCKED = 'This is a mocked transcription of what you said.'
const WIDE = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const stubMicrophone = ({
  denied = false,
  mock = true,
  silent = false,
  userAgent,
}: {
  denied?: boolean
  mock?: boolean
  silent?: boolean
  userAgent?: string
} = {}) => async ({ page }: { page: Page }) => {
  await page.addInitScript(
    ({
      blocked,
      mocked,
      quiet,
      agent,
    }) => {
      if (agent) {
        Object.defineProperty(
          navigator,
          'userAgent',
          { value: agent },
        )
      }

      if (mocked) {
        localStorage.setItem(
          'othrys-voice',
          'mock',
        )
      }

      const state = window as MicrophoneTestWindow
      state.voiceCloses = 0
      const close = AudioContext.prototype.close

      AudioContext.prototype.close = function () {
        state.voiceCloses = (state.voiceCloses ?? 0) + 1

        return close.call(this)
      }

      navigator.mediaDevices.getUserMedia = async () => {
        if (blocked) {
          throw new DOMException(
            'Permission denied',
            'NotAllowedError',
          )
        }

        const context = new AudioContext()
        const destination = context.createMediaStreamDestination()
        const tone = context.createOscillator()
        const gain = context.createGain()
        gain.gain.value = quiet ? 0 : 1
        state.voiceGain = gain
        tone.connect(gain)
        gain.connect(destination)
        tone.start()
        state.microphone = destination.stream

        return destination.stream
      }
    },
    {
      blocked: denied,
      mocked: mock,
      quiet: silent,
      agent: userAgent,
    },
  )
}

async function openChat({
  denied,
  mock,
  silent,
  userAgent,
  viewport = WIDE,
  touch = false,
  reply,
  draft,
}: {
  denied?: boolean
  mock?: boolean
  silent?: boolean
  userAgent?: string
  viewport?: typeof WIDE
  touch?: boolean
  reply?: string
  draft?: string
}) {
  const titan = await othrys.titan()

  if (reply) {
    othrys.claude.plan({
      titan: titan.id,
      text: reply,
      reply,
    })
    await titan.chat({ text: reply })
  }

  if (draft) {
    const socket = await titan.page()
    await socket.send({
      name: 'draft',
      args: [
        '$titan',
        JSON.stringify({
          text: draft,
          comments: [],
          edited: Date.now(),
          id: crypto.randomUUID(),
        }),
      ],
    })
    socket.close()
  }

  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport,
    touch,
    beforeLoad: stubMicrophone({
      denied,
      mock,
      silent,
      userAgent,
    }),
  })
  const workspace = page.locator('[data-titan-workspace][data-active=true]')

  return {
    titan,
    page,
    workspace,
    composer: workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    ),
    stop: workspace.getByRole(
      'button',
      {
        name: 'Stop and keep',
        exact: true,
      },
    ),
  }
}

test(
  'dictation goes in at the saved caret, never sends, and Option+T or Alt+T toggles it',
  async () => {
    const {
      workspace,
      composer,
      stop,
    } = await openChat({})
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    await composer.fill('hello world')
    await composer.press('Home')

    for (let key = 0; key < 5; key++) {
      await composer.press('ArrowRight')
    }

    await mic.click()
    await stop.waitFor()
    await stop.click()
    await mic.waitFor()
    await expect.poll(() => composer.textContent()).toBe(`hello ${MOCKED} world`)
    expect(await workspace.locator('[data-message-block]').filter({ hasText: MOCKED })
      .count()).toBe(0)
    expect(await workspace.getByText(/inserted/i).count()).toBe(0)
    expect(await workspace.getByRole(
      'button',
      { name: 'Cancel' },
    ).count()).toBe(0)

    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await composer.press('Alt+KeyT')
    await mic.waitFor()
    await expect.poll(() => composer.textContent()).toContain(`${MOCKED} ${MOCKED}`)
  },
)

test(
  'on a phone, a composer mic uses its own remembered caret when focus is elsewhere',
  async () => {
    const sentence = 'Selected outside the composer.'
    const {
      workspace,
      composer,
      stop,
    } = await openChat({
      reply: sentence,
      draft: 'Existing draft.',
      touch: true,
      viewport: PHONE,
    })
    await until({
      what: 'the saved draft to reach the composer',
      check: async () => await composer.textContent() === 'Existing draft.',
    })
    await composer.click()
    await composer.press('Home')
    await composer.blur()
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
    await workspace.getByRole(
      'button',
      {
        name: 'Comment',
        exact: true,
      },
    ).click()
    const comment = workspace.getByRole(
      'textbox',
      {
        name: 'Comment on selected text',
        exact: true,
      },
    )
    await comment.fill('Other field stays here.')
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )

    await mic.tap()
    await stop.waitFor()
    await stop.tap()

    await expect.poll(() => composer.textContent()).toBe(`${MOCKED} Existing draft.`)
    expect(await comment.textContent()).toBe('Other field stays here.')
  },
)

test.each([
  'recording',
  'paused',
])(
  'a page with a %s dictation puts the text in the draft before it loads the new build after an upgrade',
  async state => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({})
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
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    await stop.waitFor()

    if (state === 'paused') {
      await workspace.getByRole(
        'button',
        {
          name: 'Pause recording',
          exact: true,
        },
      ).click()
    }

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
    await othrys.restart()
    await reconnected.promise
    expect(await page.evaluate(() => Reflect.has(
      window,
      'openedBeforeUpgrade',
    ))).toBe(true)
    await stop.click()
    await page.waitForFunction(() => !Reflect.has(
      window,
      'openedBeforeUpgrade',
    ))
    await composer.getByText(MOCKED).waitFor()
  },
)

test(
  'the shortcut with no focused field uses the Titan composer and its remembered caret',
  async () => {
    const {
      titan,
      page,
      composer,
      stop,
    } = await openChat({ draft: 'hello world' })
    await nameInPolis({
      titan,
      name: 'Dictation start',
      polis: 'dictation',
    })
    await composer.waitFor()
    await composer.evaluate(field => field.blur())
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => composer.textContent()).toBe(`hello world ${MOCKED}`)
    expect(await composer.evaluate(field => document.activeElement === field)).toBe(true)

    await composer.fill('hello world')
    await composer.press('Home')
    await composer.press('ArrowRight')
    await composer.evaluate(field => {
      field.blur()
      getSelection()?.removeAllRanges()
    })
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => composer.textContent()).toBe(`h ${MOCKED} ello world`)

    const original = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    const other = await othrys.titan()
    await nameInPolis({
      titan: other,
      name: 'Dictation destination',
      polis: 'dictation',
    })
    await page.getByRole(
      'navigation',
      { name: 'Titan navigation' },
    ).getByRole(
      'button',
      {
        name: 'Dictation destination',
        exact: true,
      },
    )
      .click()
    await page.locator(`[data-titan-workspace="${other.id}"][data-active=true]`).waitFor()
    await composer.fill('Other Titan draft')
    await composer.blur()
    await page.evaluate(() => getSelection()?.removeAllRanges())
    await page.keyboard.press('Alt+KeyT')
    await page.locator('[aria-label="Stop and keep"]').waitFor({ state: 'attached' })
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => composer.textContent()).toBe(`Other Titan draft ${MOCKED}`)
    expect(await original.textContent()).toBe(`h ${MOCKED} ello world`)
  },
)

test(
  'selecting a message during recording keeps dictation at the starting caret',
  async () => {
    const sentence = 'Move dictation to this passage.'
    const {
      workspace,
      composer,
      stop,
    } = await openChat({ reply: sentence })
    await composer.fill('Keep this draft.')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate comment on selection',
        exact: true,
      },
    ).waitFor()
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(`Keep this draft. ${MOCKED}`)
    expect(await workspace.getByRole(
      'group',
      { name: /^Comment \d+$/ },
    ).count()).toBe(0)
  },
)

test(
  'focusing another field during recording keeps dictation in the starting field',
  async () => {
    const sentence = 'A comment field to dictate into.'
    const {
      workspace,
      composer,
      stop,
    } = await openChat({ reply: sentence })
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
    await workspace.getByRole(
      'button',
      {
        name: 'Comment on selection',
        exact: true,
      },
    ).click()
    const comment = workspace.getByRole(
      'textbox',
      {
        name: 'Comment on selected text',
        exact: true,
      },
    )
    await comment.fill('hello world')
    await composer.fill('Keep this draft.')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await comment.click()
    await comment.press('Home')
    await comment.press('ArrowRight')
    await comment.evaluate(field => {
      field.blur()
      getSelection()?.removeAllRanges()
    })
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(`Keep this draft. ${MOCKED}`)
    expect(await comment.textContent()).toBe('hello world')
  },
)

test(
  'with a task chat open and nothing focused the shortcut still starts in Titan’s composer',
  async () => {
    const {
      titan,
      page,
      workspace,
      composer,
      stop,
    } = await openChat({})
    await titan.startTask({ key: 'dictation-fallback' })
    await workspace.locator('[data-task]').getByText(
      'Task dictation-fallback',
      { exact: true },
    )
      .click()
    const worker = workspace.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await composer.fill('Titan draft')
    await worker.fill('Worker draft')
    await worker.blur()
    await page.evaluate(() => getSelection()?.removeAllRanges())
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()

    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => composer.textContent()).toBe(`Titan draft ${MOCKED}`)
    expect(await composer.evaluate(field => document.activeElement === field)).toBe(true)
    expect(await worker.textContent()).toBe('Worker draft')
    await worker.locator('xpath=ancestor::form').getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
      .focus()
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => composer.textContent()).toBe(`Titan draft ${MOCKED} ${MOCKED}`)
    expect(await worker.textContent()).toBe('Worker draft')
  },
)

test(
  'a selected agent passage wins over the previous field and stays the destination after focus moves',
  async () => {
    const sentence = 'Keep this read-only passage intact.'
    const {
      workspace,
      composer,
      stop,
    } = await openChat({ reply: sentence })
    await composer.fill('Keep this draft.')
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate comment on selection',
        exact: true,
      },
    ).waitFor()
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          'Keep this'.length,
        )
        document.activeElement?.dispatchEvent(new KeyboardEvent(
          'keydown',
          {
            code: 'KeyT',
            altKey: true,
            bubbles: true,
            cancelable: true,
          },
        ))
      })
    await stop.waitFor()

    await composer.click()
    await stop.click()
    const comment = workspace.getByRole(
      'group',
      { name: /^Comment \d+$/ },
    )
    await comment.waitFor()
    await expect.poll(() => comment.getByRole('textbox').textContent()).toBe(MOCKED)
    expect(await comment.locator('mark').textContent()).toBe('Keep this')
    expect(await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .textContent()).toBe(sentence)
    expect(await composer.textContent()).toBe('Keep this draft.')
  },
)

for (const viewport of [
  WIDE,
  PHONE,
]) {
  test(
    `comment recording expands on the quote row and replaces the saved editable selection at width ${viewport.width}`,
    async () => {
      const sentence = 'A passage with an editable comment.'
      const {
        page,
        workspace,
      } = await openChat({
        reply: sentence,
        viewport,
      })
      await workspace.getByText(
        sentence,
        { exact: true },
      ).last()
        .evaluate(element => {
          const text = element.firstChild!
          getSelection()!.setBaseAndExtent(
            text,
            0,
            text,
            text.textContent!.length,
          )
        })
      await workspace.getByRole(
        'button',
        {
          name: 'Comment on selection',
          exact: true,
        },
      ).click()
      const card = workspace.getByRole(
        'group',
        { name: /^Comment \d+$/ },
      )
      const editor = card.getByRole('textbox')
      await editor.fill('one two three')
      await editor.press('End')

      for (let index = 0; index < 5; index++) {
        await editor.press('Shift+ArrowLeft')
      }

      const quote = card.locator('.comment-quote')
      const mic = card.getByRole(
        'button',
        {
          name: 'Dictate comment',
          exact: true,
        },
      )
      const idleQuote = await quote.boundingBox()
      const idle = await editor.boundingBox()
      const idleMic = await mic.boundingBox()
      const close = await card.getByRole(
        'button',
        {
          name: 'Remove comment',
          exact: true,
        },
      ).boundingBox()

      if (!idleQuote || !idle || !idleMic || !close) {
        throw new Error('The idle comment editor, quote and controls must be visible')
      }

      expect(idleMic.y + idleMic.height).toBeLessThanOrEqual(idle.y)
      expect(close.y + close.height).toBeLessThanOrEqual(idle.y)
      await editor.press('Alt+KeyT')
      const stop = card.getByRole(
        'button',
        {
          name: 'Stop and keep',
          exact: true,
        },
      )
      await stop.waitFor()
      const recording = await editor.boundingBox()
      const controls = await stop.boundingBox()
      const recordingQuote = await quote.boundingBox()

      if (!recording || !controls || !recordingQuote) {
        throw new Error('The recording comment editor, stop control and quote must be visible')
      }

      expect(recording.width).toBe(idle.width)
      expect(controls.y + controls.height).toBeLessThanOrEqual(recording.y)
      expect(recordingQuote.width).toBeLessThan(idleQuote.width)
      await expect.poll(() => card.locator('.voice-wave').count()).toBe(1)
      await editor.press('Home')
      await page.keyboard.press('Alt+KeyT')
      await expect.poll(() => editor.textContent()).toBe(`one two ${MOCKED}`)
      await mic.waitFor()
      expect((await quote.boundingBox())?.width).toBe(idleQuote.width)
    },
  )
}

for (const touch of [
  false,
  true,
]) {
  test(
    `the Cancel button discards the clip and leaves voice mode (touch: ${touch})`,
    async () => {
      const {
        workspace,
        composer,
        stop,
      } = await openChat({ touch })
      await composer.fill('keep this')
      await workspace.getByRole(
        'button',
        {
          name: 'Dictate reply',
          exact: true,
        },
      ).click()
      await stop.waitFor()
      await workspace.getByRole(
        'button',
        {
          name: 'Cancel',
          exact: true,
        },
      ).click()
      await workspace.getByRole(
        'button',
        {
          name: 'Dictate reply',
          exact: true,
        },
      ).waitFor()
      expect(await composer.textContent()).toBe('keep this')
    },
  )
}

test(
  'Escape while recording discards the clip and keeps the draft',
  async () => {
    const {
      workspace,
      composer,
      stop,
    } = await openChat({})
    await composer.fill('keep this')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await composer.press('Escape')
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).waitFor()
    expect(await composer.textContent()).toBe('keep this')
  },
)

test(
  'a recorder error keeps the draft and discards the partial recording',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({})
    await page.evaluate(() => {
      const start = MediaRecorder.prototype.start

      MediaRecorder.prototype.start = function () {
        start.call(this)
        window.addEventListener(
          'test-recorder-error',
          () => {
            this.dispatchEvent(new Event('error'))
            this.dispatchEvent(new Event('stop'))
          },
          { once: true },
        )
      }
    })
    await composer.fill('keep this')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await page.evaluate(() => {
      window.dispatchEvent(new Event('test-recorder-error'))
    })
    const alert = workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
    await alert.waitFor()
    expect(await composer.textContent()).toBe('keep this')
  },
)

test.each([
  {
    platform: 'Mac browser',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/145.0',
    hint: 'browser’s site settings',
  },
  {
    platform: 'desktop',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Electron/45.6.1',
    hint: 'System Settings → Privacy & Security → Microphone, then restart Othrys.',
  },
  {
    platform: 'Linux desktop',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron/45.6.1',
    hint: 'system’s microphone permissions',
  },
  {
    platform: 'Android browser',
    userAgent: 'Mozilla/5.0 (Linux; Android 16) Chrome/145.0',
    hint: 'browser’s site settings',
  },
  {
    platform: 'Android app',
    userAgent: 'Mozilla/5.0 (Linux; Android 16; device; wv) Chrome/145.0',
    hint: 'Settings → Apps → Othrys → Permissions',
  },
])(
  '$platform: a blocked microphone is explained at the mic, keeps the draft and can be dismissed',
  async ({
    userAgent,
    hint,
  }) => {
    const {
      workspace,
      composer,
    } = await openChat({
      denied: true,
      userAgent,
    })
    await composer.fill('keep this')
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    const alert = workspace.getByRole('alert').filter({ hasText: 'Microphone access is blocked' })
    await alert.waitFor()
    expect(await alert.textContent()).toContain(hint)
    expect(await alert.getByRole(
      'button',
      { name: 'Retry' },
    ).count()).toBe(0)
    await alert.getByRole(
      'button',
      { name: 'Dismiss' },
    ).click()
    await alert.waitFor({ state: 'detached' })
    expect(await composer.textContent()).toBe('keep this')
  },
)

for (const layout of [
  {
    name: 'wide with a mouse',
    viewport: WIDE,
    touch: false,
    toolbar: 'Dictate comment on selection',
    chip: true,
  },
  {
    name: 'phone on a touch screen',
    viewport: PHONE,
    touch: true,
    toolbar: 'Dictate comment on selection',
    chip: false,
  },
]) {
  test(
    `${layout.name}: dictating from a selection opens a comment only when text returns`,
    async () => {
      const sentence = 'Dictate a comment on this sentence.'
      const {
        page,
        workspace,
        stop,
      } = await openChat({
        viewport: layout.viewport,
        touch: layout.touch,
        reply: sentence,
      })
      const message = workspace.getByText(
        sentence,
        { exact: true },
      ).last()
      await message.evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
      const comments = workspace.getByRole(
        'group',
        { name: /^Comment \d+$/ },
      )
      const mic = workspace.getByRole(
        'button',
        {
          name: layout.toolbar,
          exact: true,
        },
      )
      await mic.waitFor()
      expect(await workspace.locator('.comment-pill kbd').filter({ hasText: /^(⌥T|Alt\+T)$/ })
        .count())
        .toBe(layout.chip ? 1 : 0)

      if (layout.chip) {
        const chip = mic.locator('kbd')
        await chip.waitFor()
        await chip.hover()
        expect(await mic.evaluate(button => button.matches(':hover'))).toBe(true)
        await chip.click()
      } else {
        await mic.click()
      }

      await stop.waitFor()
      expect(await comments.count()).toBe(0)
      await stop.click()
      await comments.waitFor()
      const note = comments.getByRole('textbox')
      await expect.poll(() => note.textContent()).toBe(MOCKED)
      expect(await page.getByRole(
        'button',
        { name: 'Stop and keep' },
      ).count()).toBe(0)
      expect(await comments.locator('kbd').filter({ hasText: /^(⌥T|Alt\+T)$/ })
        .count())
        .toBe(0)
    },
  )
}

const MODEL = {
  id: 'q8',
  name: 'Whisper Small Q8',
  filename: 'small-q8.bin',
  bytes: 264_000_000,
  installed: true,
}

const status = ({
  phase,
  installed = true,
}: {
  phase: string
  installed?: boolean
}) => ({
  phase,
  server: {
    installed,
    available: true,
    phase: installed ? 'ready' : 'missing',
    bytes: 30_000_000,
    downloadedBytes: 0,
    license: 'Apache-2.0',
  },
  model: {
    ...MODEL,
    installed,
  },
  models: [MODEL],
  downloadedBytes: 0,
  totalBytes: MODEL.bytes,
})

test(
  'with the audio service, a mic press takes a lease, stop releases it and the transcript comes from the server',
  async () => {
    const sentence = 'Select this passage after a failed dictation.'
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({
      mock: false,
      reply: sentence,
    })
    const warms: unknown[] = []
    let transcript: { text?: string } = { text: 'hello from the service' }
    await page.route(
      '**/api/voice/warm',
      async route => {
        warms.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
            lease: 'lease-1',
            phase: 'ready',
            status: status({ phase: 'ready' }),
          },
        })
      },
    )
    await page.route(
      '**/api/voice/transcribe',
      route => route.fulfill({ json: transcript }),
    )
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe('hello from the service')
    expect(warms).toEqual([
      {},
      {
        lease: 'lease-1',
        release: true,
      },
    ])

    transcript = {}
    await composer.press('Alt+KeyT')
    await stop.click()
    await workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
      .waitFor()
    expect(await composer.textContent()).toBe('hello from the service')

    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const selection = getSelection()
        const range = document.createRange()
        range.selectNodeContents(element)
        selection?.removeAllRanges()
        selection?.addRange(range)
      })
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate comment on selection',
        exact: true,
      },
    ).click()
    await stop.waitFor()
    await page.keyboard.press('Escape')
    await stop.waitFor({ state: 'detached' })
    await workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
      .waitFor()
  },
)

const microphoneOn = ({ page }: { page: Page }) => page.evaluate(() => {
  const { microphone } = window as MicrophoneTestWindow

  return microphone?.active
})

async function holdClips({ page }: { page: Page }) {
  const clips: Route[] = []
  const warms: unknown[] = []
  await page.route(
    '**/api/voice/warm',
    route => {
      warms.push(route.request().postDataJSON())

      return route.fulfill({
        json: {
          lease: 'lease-1',
          phase: 'ready',
          status: status({ phase: 'ready' }),
        },
      })
    },
  )
  await page.route(
    '**/api/voice/transcribe',
    route => {
      clips.push(route)
    },
  )

  return {
    warms,
    answer: async ({ transcript }: { transcript: { text?: string } }) => {
      const clip = await until({
        what: 'a clip to transcribe',
        check: () => clips.shift(),
      })
      await clip.fulfill({ json: transcript })
    },
  }
}

test(
  'opening Settings turns the microphone off and what was said still reaches the draft, also after a failed clip is retried',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    const { answer } = await holdClips({ page })
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )

    const openSettings = async () => {
      await page.keyboard.press('ControlOrMeta+Comma')
      await sections.waitFor()
    }

    const closeSettings = async () => {
      await page.keyboard.press('ControlOrMeta+Comma')
      await sections.waitFor({ state: 'hidden' })
    }

    await composer.fill('keep this')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await openSettings()
    await expect.poll(() => microphoneOn({ page })).toBe(false)
    await page.keyboard.press('Escape')
    await answer({ transcript: { text: 'said while recording' } })
    await closeSettings()
    await expect.poll(() => composer.textContent()).toBe('keep this said while recording')

    await composer.press('End')
    await composer.press('Alt+KeyT')
    await stop.click()
    await openSettings()
    await answer({ transcript: {} })
    await closeSettings()
    const failed = workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
    await failed.waitFor()
    await openSettings()
    await closeSettings()
    await failed.getByRole(
      'button',
      { name: 'Retry' },
    ).press('Enter')
    await answer({ transcript: { text: 'and retried' } })
    await expect.poll(() => composer.textContent()).toBe('keep this said while recording and retried')
  },
)

test(
  'a card closed while dictating in it gets the words in its unsent text and gives back the microphone and the lease',
  async () => {
    const {
      titan,
      page,
    } = await openChat({ mock: false })
    const {
      warms,
      answer,
    } = await holdClips({ page })

    const addCard = async ({ key }: { key: string }) => {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          `Task ${key}`,
        ],
      })
      const id = (await titan.task({ key })).id as string
      const card = page.locator(`[data-floating-card="${id}"]`)

      return {
        id,
        card,
        box: card.getByRole(
          'textbox',
          {
            name: 'Message worker',
            exact: true,
          },
        ),
        open: async () => {
          await page.locator(`[data-column] [data-card="${id}"]`).press('Enter')
          await until({
            what: 'focus inside the opened card',
            check: () => card.evaluate(element => element.contains(document.activeElement)),
          })
        },
      }
    }

    const dictated = await addCard({ key: 'dictated' })
    const other = await addCard({ key: 'other' })
    const press = ({ name }: { name: string }) => dictated.card.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    ).click()

    const openOther = async () => {
      await other.open()
      await dictated.card.waitFor({ state: 'detached' })
    }

    await other.open()
    await other.box.fill('Other card')
    await dictated.open()
    await dictated.box.fill('Keep')
    let kept = 'Keep'

    for (const state of [
      'recording',
      'paused',
      'transcribing',
    ]) {
      await dictated.box.press('Home')
      await press({ name: 'Dictate reply' })

      if (state === 'paused') {
        await press({ name: 'Pause recording' })
      } else if (state === 'transcribing') {
        await press({ name: 'Stop and keep' })
      } else {
        await dictated.card.getByRole(
          'button',
          { name: 'Stop and keep' },
        ).waitFor()
      }

      await openOther()
      await expect.poll(() => microphoneOn({ page })).toBe(false)
      await expect.poll(() => warms).toEqual([
        {},
        {
          lease: 'lease-1',
          release: true,
        },
      ])
      warms.length = 0
      await answer({ transcript: { text: state } })
      kept = `${state} ${kept}`
      await until({
        what: `what was said while ${state} in the saved draft of the closed card`,
        check: () => othrys.home().scopes[titan.id]?.drafts[dictated.id]?.text === kept,
      })
      expect(await other.box.textContent()).toBe('Other card')
      await dictated.open()
      await expect.poll(() => dictated.box.textContent()).toBe(kept)
    }

    await press({ name: 'Dictate reply' })
    await press({ name: 'Stop and keep' })
    await openOther()
    await dictated.open()
    await dictated.box.fill('Typed since')
    await press({ name: 'Dictate reply' })
    await press({ name: 'Stop and keep' })
    await answer({ transcript: { text: 'said before' } })
    await expect.poll(() => dictated.box.textContent()).toBe('Typed since said before')
    await answer({ transcript: { text: 'said after' } })
    await expect.poll(() => dictated.box.textContent()).toBe('Typed since said before said after')

    await press({ name: 'Dictate reply' })
    await press({ name: 'Stop and keep' })
    await openOther()
    await answer({ transcript: {} })
    await page.getByRole('status').filter({ hasText: 'Couldn’t transcribe the recording you closed.' })
      .waitFor()
  },
)

test(
  'a comment dictated while its chat is folded is there when the chat opens again',
  async () => {
    const sentence = 'Comment on this and fold the chat.'
    const {
      page,
      workspace,
      stop,
    } = await openChat({
      mock: false,
      reply: sentence,
    })
    const { answer } = await holdClips({ page })
    const press = ({ name }: { name: string }) => workspace.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    ).click()

    const dictateAndFold = async ({
      mic,
      said,
    }: {
      mic: string
      said: string
    }) => {
      await press({ name: mic })
      await stop.waitFor()
      await press({ name: 'Fold chat' })
      await answer({ transcript: { text: said } })
      await press({ name: 'Unfold chat' })
    }

    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => getSelection()!.selectAllChildren(element))
    await dictateAndFold({
      mic: 'Dictate comment on selection',
      said: 'first words',
    })
    const comment = workspace.getByRole(
      'group',
      { name: /^Comment \d+$/ },
    )
    await expect.poll(() => comment.getByRole('textbox').textContent()).toBe('first words')
    await dictateAndFold({
      mic: 'Dictate comment',
      said: 'and more',
    })
    await expect.poll(() => comment.getByRole('textbox').textContent()).toBe('first words and more')
  },
)

test(
  'a paused recording stands still, continues in the same clip and brings its text once',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({
      mock: false,
      viewport: PHONE,
    })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const warms: unknown[] = []
    let clips = 0
    await page.route(
      '**/api/voice/warm',
      async route => {
        const body = route.request().postDataJSON() as { lease?: string }
        warms.push(body)
        await route.fulfill({
          json: {
            lease: body.lease ?? `lease-${warms.length}`,
            phase: 'ready',
            status: status({ phase: 'ready' }),
          },
        })
      },
    )
    await page.route(
      '**/api/voice/transcribe',
      async route => {
        clips += 1
        await route.fulfill({ json: { text: 'before and after the pause' } })
      },
    )
    const button = ({ name }: { name: string }) => workspace.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    )
    const loudest = () => page.evaluate(() => Math.max(...Array.from(
      document.querySelectorAll('.voice-wave i'),
    ).filter(bar => bar.getClientRects().length)
      .map(bar => new DOMMatrixReadOnly(getComputedStyle(bar).transform).d)))
    const timer = workspace.locator('.voice-time')
    await page.clock.install({ time: new Date('2026-01-05T10:00:00Z') })
    await page.clock.pauseAt(new Date('2026-01-05T10:00:01Z'))
    await button({ name: 'Dictate reply' }).click()
    await stop.waitFor()
    await page.clock.runFor(3000)
    expect(await timer.textContent()).toBe('00:03')
    expect(await loudest()).toBeGreaterThan(0.2)

    await button({ name: 'Pause recording' }).click()
    await button({ name: 'Continue recording' }).waitFor()
    await page.clock.runFor(5000)
    expect(await timer.textContent()).toBe('00:03')
    expect(await loudest()).toBeCloseTo(
      0.1,
      3,
    )
    expect(warms).toEqual([
      {},
      {
        lease: 'lease-1',
        release: true,
      },
    ])

    await button({ name: 'Continue recording' }).click()
    await button({ name: 'Pause recording' }).waitFor()
    await page.clock.runFor(2000)
    expect(await timer.textContent()).toBe('00:05')
    await stop.click()
    await composer.getByText('before and after the pause').waitFor()
    expect(clips).toBe(1)
    expect(warms.slice(2)).toEqual([
      {},
      {
        lease: 'lease-3',
        release: true,
      },
    ])

    await button({ name: 'Dictate reply' }).click()
    await button({ name: 'Pause recording' }).click()
    await button({ name: 'Continue recording' }).waitFor()
    await page.keyboard.press('Escape')
    await button({ name: 'Dictate reply' }).waitFor()
    expect(clips).toBe(1)
    expect(await composer.textContent()).toBe('before and after the pause')
  },
)

test(
  'a missing model is offered with its size, and consent downloads it until it is ready',
  async () => {
    const {
      page,
      workspace,
    } = await openChat({ mock: false })
    let downloaded = false
    let ready = false
    await page.route(
      '**/api/voice/warm',
      route => route.fulfill({
        json: {
          lease: 'lease-2',
          phase: 'missing',
          status: status({
            phase: 'missing',
            installed: false,
          }),
        },
      }),
    )
    await page.route(
      '**/api/voice/download',
      route => {
        downloaded = true

        return route.fulfill({ json: {} })
      },
    )
    await page.route(
      '**/api/voice/status',
      route => route.fulfill({
        json: {
          ...status({
            phase: downloaded && ready ? 'ready' : 'downloading',
            installed: downloaded && ready,
          }),
          downloadedBytes: 132_000_000,
          server: {
            installed: downloaded && ready,
            available: true,
            phase: downloaded && ready ? 'ready' : 'downloading',
            bytes: 30_000_000,
            downloadedBytes: 15_000_000,
          },
        },
      }),
    )
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    await mic.click()
    const offer = workspace.getByRole('alert').filter({ hasText: 'Whisper Small Q8' })
    await offer.waitFor()
    expect(await offer.textContent()).toContain('the voice program (30.0 MB, Apache-2.0)')
    expect(await offer.textContent()).toContain('up to 264.0 MB for the model')
    expect(await offer.textContent()).toContain('reused when already present')
    await page.keyboard.press('Escape')
    await offer.waitFor({ state: 'detached' })
    expect(downloaded).toBe(false)
    await mic.click()
    await offer.getByRole(
      'button',
      { name: 'Download' },
    ).click()
    await offer.waitFor({ state: 'detached' })
    const ring = workspace.getByRole(
      'progressbar',
      { name: 'Downloading voice input' },
    )
    await ring.waitFor()
    await expect.poll(() => ring.getAttribute('aria-valuenow')).toBe('50')
    expect(await mic.isDisabled()).toBe(true)
    ready = true
    await ring.waitFor({ state: 'detached' })
    expect(await mic.isEnabled()).toBe(true)
  },
)

test(
  'Escape while recording releases the lease as a discard so the service unloads at once',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    const warms: unknown[] = []
    await page.route(
      '**/api/voice/warm',
      async route => {
        warms.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
            lease: 'lease-3',
            phase: 'ready',
            status: status({ phase: 'ready' }),
          },
        })
      },
    )
    await composer.click()
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await composer.press('Escape')
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).waitFor()
    await expect.poll(() => warms).toEqual([
      {},
      {
        lease: 'lease-3',
        release: true,
        discard: true,
      },
    ])
  },
)

test(
  'dictation replaces a selection and lands in the middle even after the field lost focus',
  async () => {
    const {
      workspace,
      composer,
      stop,
    } = await openChat({})
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    await composer.fill('one two three')
    await composer.press('Home')

    for (let key = 0; key < 3; key++) {
      await composer.press('ArrowRight')
    }

    await composer.evaluate(field => field.blur())
    await mic.click()
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(`one ${MOCKED} two three`)

    await composer.fill('one two three')
    await composer.press('End')

    for (let key = 0; key < 5; key++) {
      await composer.press('Shift+ArrowLeft')
    }

    await mic.click()
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(`one two ${MOCKED}`)
  },
)

for (const width of [
  320,
  390,
  1280,
]) {
  test(
    `${width}px: the recording controls stay inside the composer and the selection toolbar`,
    async () => {
      const sentence = 'Dictate a comment on this sentence.'
      const {
        page,
        workspace,
        composer,
        stop,
      } = await openChat({
        viewport: {
          width,
          height: 800,
        },
        touch: width < 1280,
        reply: sentence,
      })

      const inside = async ({ within }: { within: string }) => {
        const button = (await stop.boundingBox())!
        const frame = (await workspace.locator(within).first()
          .boundingBox())!
        expect(button.x).toBeGreaterThanOrEqual(frame.x)
        expect(button.x + button.width).toBeLessThanOrEqual(frame.x + frame.width)
        expect(button.x + button.width).toBeLessThanOrEqual(width)
        const crowded = await workspace.locator(within).first()
          .evaluate(element => {
            const boxes = Array.from(element.querySelectorAll('button'))
              .map(item => item.getBoundingClientRect())
              .filter(box => box.width > 0)

            return boxes.some((
              box,
              index,
            ) => boxes.slice(index + 1).some(other => {
              const sideBySide = box.right <= other.left + 1 || other.right <= box.left + 1
              const stacked = box.bottom <= other.top + 1 || other.bottom <= box.top + 1

              return !sideBySide && !stacked
            }))
          })
        expect(crowded).toBe(false)
      }

      await composer.click()
      await composer.press('Alt+KeyT')
      await stop.waitFor()
      await inside({ within: 'form.composer' })
      await composer.press('Escape')
      await stop.waitFor({ state: 'detached' })

      await workspace.getByText(
        sentence,
        { exact: true },
      ).last()
        .evaluate(element => {
          const text = element.firstChild!
          getSelection()!.setBaseAndExtent(
            text,
            0,
            text,
            text.textContent!.length,
          )
        })
      await workspace.getByRole(
        'button',
        {
          name: 'Dictate comment on selection',
          exact: true,
        },
      ).click()
      await stop.waitFor()
      await inside({ within: '.comment-pill, .comment-dock' })
      await page.keyboard.press('Escape')
      await stop.waitFor({ state: 'detached' })
    },
  )
}

test(
  'a voice program that cannot be installed is shown as unavailable with its reason, not offered for download',
  async () => {
    const {
      page,
      workspace,
    } = await openChat({ mock: false })
    await page.route(
      '**/api/voice/warm',
      route => route.fulfill({
        json: {
          lease: 'lease-4',
          phase: 'missing',
          status: {
            ...status({
              phase: 'missing',
              installed: false,
            }),
            server: {
              installed: false,
              available: false,
              phase: 'error',
              bytes: 30_000_000,
              downloadedBytes: 0,
              error: 'No voice program exists for this platform.',
            },
          },
        },
      }),
    )
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    const alert = workspace.getByRole('alert').filter({ hasText: 'No voice program exists for this platform.' })
    await alert.waitFor()
    expect(await alert.getByRole(
      'button',
      { name: 'Download' },
    ).count()).toBe(0)
  },
)

test(
  'a second mic cannot start while another field is recording',
  async () => {
    const sentence = 'Only one recording at a time.'
    const {
      workspace,
      composer,
      stop,
    } = await openChat({ reply: sentence })
    await composer.click()
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await workspace.getByText(
      sentence,
      { exact: true },
    ).last()
      .evaluate(element => {
        const text = element.firstChild!
        getSelection()!.setBaseAndExtent(
          text,
          0,
          text,
          text.textContent!.length,
        )
      })
    const commentMic = workspace.getByRole(
      'button',
      {
        name: 'Dictate comment on selection',
        exact: true,
      },
    )
    await commentMic.click()
    expect(await commentMic.locator('xpath=ancestor::*[@data-voice][1]').getAttribute('data-voice')).toBe('idle')
    expect(await stop.count()).toBe(1)
    expect(await workspace.getByRole(
      'group',
      { name: /^Comment \d+$/ },
    ).count()).toBe(0)
  },
)

test(
  'the recording bars follow audible input, respect reduced motion and release audio on stop or discard',
  async () => {
    const {
      page,
      workspace,
      stop,
    } = await openChat({
      silent: true,
      viewport: PHONE,
    })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    await mic.click()
    await stop.waitFor()
    const levels = () => page.evaluate(() => Array.from(
      document.querySelectorAll('.voice-wave i'),
    ).filter(bar => bar.getClientRects().length)
      .map(
        bar => new DOMMatrixReadOnly(getComputedStyle(bar).transform).d,
      ))
    const silence = await page.evaluate(async () => {
      const samples: number[] = []

      for (let frame = 0; frame < 8; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

        for (const bar of document.querySelectorAll('.voice-wave i')) {
          if (bar.getClientRects().length) {
            samples.push(new DOMMatrixReadOnly(getComputedStyle(bar).transform).d)
          }
        }
      }

      return samples
    })
    expect(silence.length).toBeGreaterThan(0)
    expect(Math.max(...silence)).toBeCloseTo(
      0.1,
      3,
    )
    expect(Math.min(...silence)).toBeCloseTo(
      0.1,
      3,
    )
    const setMicrophoneGain = ({ gain }: { gain: number }) => page.evaluate(
      value => {
        const microphone = (window as MicrophoneTestWindow).voiceGain

        if (!microphone) {
          throw new Error('The recording did not open the test microphone.')
        }

        microphone.gain.value = value
      },
      gain,
    )
    await setMicrophoneGain({ gain: 0.2 })
    await expect.poll(async () => Math.max(...await levels())).toBeGreaterThan(0.2)
    await setMicrophoneGain({ gain: 0.002 })
    await until({
      what: 'the smoothed waveform to settle after input drops below the noise floor',
      check: async () => Math.max(...await levels()) < 0.1005,
    })
    await setMicrophoneGain({ gain: 0.2 })
    await expect.poll(async () => Math.max(...await levels())).toBeGreaterThan(0.2)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(async () => Math.max(...await levels())).toBeCloseTo(
      0.1,
      3,
    )
    const closed = () => page.evaluate(() => (window as MicrophoneTestWindow).voiceCloses)
    await expect.poll(closed).toBe(1)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(async () => Math.max(...await levels())).toBeGreaterThan(0.2)
    await stop.click()
    await expect.poll(() => workspace.locator('.voice-wave').count()).toBe(0)
    await expect.poll(closed).toBe(2)

    await mic.click()
    await stop.waitFor()
    await setMicrophoneGain({ gain: 0.2 })
    await expect.poll(async () => Math.max(...await levels())).toBeGreaterThan(0.2)
    await page.keyboard.press('Escape')
    await mic.waitFor()
    await expect.poll(closed).toBe(3)
  },
)

test(
  'the waveform samples less often and eases back down to silence',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ silent: true })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await composer.click()
    await page.evaluate(() => {
      const state = window as MicrophoneTestWindow
      state.waveformLevel = 0.1
      state.waveformReads = 0

      AnalyserNode.prototype.getFloatTimeDomainData = function (samples) {
        state.waveformReads = (state.waveformReads ?? 0) + 1
        samples.fill(state.waveformLevel ?? 0)
      }
    })
    await page.clock.install({ time: new Date('2024-12-10T08:00:00Z') })
    await page.clock.pauseAt(new Date('2024-12-10T08:00:01Z'))
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()
    await page.clock.runFor(200)
    const read = () => workspace.locator('.voice-wave i').evaluateAll(bars => Math.max(...bars.map(bar =>
      new DOMMatrixReadOnly(getComputedStyle(bar).transform).d)))
    const raised = await read()
    expect(raised).toBeGreaterThan(0.1)
    const reads = await page.evaluate(() => (window as MicrophoneTestWindow).waveformReads)
    expect(reads).toBeLessThan(8)
    await page.evaluate(() => {
      (window as MicrophoneTestWindow).waveformLevel = 0
    })
    await page.clock.runFor(60)
    const falling = await read()
    expect(falling).toBeGreaterThan(0.1)
    expect(falling).toBeLessThan(raised)
    await page.clock.runFor(2000)
    expect(await read()).toBeCloseTo(
      0.1,
      3,
    )
    await page.keyboard.press('Escape')
  },
)

test(
  'discarding while waveform audio resumes never restarts its analyser',
  async () => {
    const {
      page,
      workspace,
      stop,
    } = await openChat({
      silent: true,
      viewport: PHONE,
    })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.evaluate(() => {
      const state = window as MicrophoneTestWindow
      state.waveformReads = 0
      AudioContext.prototype.resume = () => new Promise<void>(resolve => {
        state.resumeWaveform = resolve
      })
      const read = AnalyserNode.prototype.getFloatTimeDomainData

      AnalyserNode.prototype.getFloatTimeDomainData = function (samples) {
        state.waveformReads = (state.waveformReads ?? 0) + 1
        read.call(
          this,
          samples,
        )
      }
    })
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    await mic.click()
    await stop.waitFor()
    await expect.poll(() => page.evaluate(() => {
      const state = window as MicrophoneTestWindow

      return typeof state.resumeWaveform
    })).toBe('function')
    await page.keyboard.press('Escape')
    await mic.waitFor()
    await expect.poll(() => page.evaluate(() => {
      const state = window as MicrophoneTestWindow

      return state.voiceCloses
    })).toBe(1)
    const reads = await page.evaluate(async () => {
      const state = window as MicrophoneTestWindow

      if (!state.resumeWaveform) {
        throw new Error('The waveform did not wait for audio resume.')
      }

      state.resumeWaveform()

      for (let frame = 0; frame < 8; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }

      return state.waveformReads
    })
    expect(reads).toBe(0)
  },
)

for (const width of [
  320,
  390,
  1280,
]) {
  test(
    `${width}px: microphone errors wrap and stay on screen in the composer and selection toolbar`,
    async () => {
      const sentence = 'Dictate a comment on this sentence.'
      const {
        page,
        workspace,
      } = await openChat({
        denied: true,
        viewport: {
          width,
          height: 800,
        },
        touch: width < 1280,
        reply: sentence,
      })
      const alert = workspace.getByRole('alert').filter({ hasText: 'Microphone access is blocked' })

      const fits = async () => {
        await alert.waitFor()
        await expect.poll(() => alert.evaluate(element => {
          const rect = element.getBoundingClientRect()

          const horizontal = rect.left >= 0 && rect.right <= innerWidth
          const vertical = rect.top >= 0 && rect.bottom <= innerHeight
          const wrapped = element.scrollWidth <= element.clientWidth

          return horizontal && vertical && wrapped
        })).toBe(true)
        await alert.getByRole(
          'button',
          { name: 'Dismiss' },
        ).click()
        await alert.waitFor({ state: 'detached' })
      }

      await workspace.getByRole(
        'button',
        {
          name: 'Dictate reply',
          exact: true,
        },
      ).click()
      await fits()
      await workspace.getByText(
        sentence,
        { exact: true },
      ).last()
        .evaluate(element => {
          const text = element.firstChild!
          getSelection()!.setBaseAndExtent(
            text,
            0,
            text,
            text.textContent!.length,
          )
        })
      await workspace.getByRole(
        'button',
        {
          name: 'Dictate comment on selection',
          exact: true,
        },
      ).click()
      await fits()
      await page.close()
    },
  )
}

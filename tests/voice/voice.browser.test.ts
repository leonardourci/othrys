// Runs for: apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/app, apps/web/src/voice
/* eslint-disable othrys/object-params -- Playwright owns the signature of route handlers. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { Locator, Page, Route } from 'playwright-core'
import { logsDir } from '#diagnostics/diagnostics.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { focusFromPill, openTitan, outdatePage } from '../setup/browser/page.ts'
import { nameAtFrontOfBar } from '../setup/browser/titans.ts'

type MicrophoneTestWindow = Window & {
  wake?: {
    requests: number
    releases: number
    held: number
    settle?: () => void
    refuse?: () => void
    hide(): Promise<void>
    show(): void
  }
  microphone?: MediaStream
  voiceGain?: GainNode
  voiceCloses?: number
  resumeWaveform?: () => void
  microphoneAsked?: MediaStreamConstraints[]
  devicesListed?: number
  nothingSpoken?: boolean
  waveformReads?: number
}

const MOCKED = 'This is a mocked transcription of what you said.'
const UNAMPLIFIED_VOICE_GAIN = 0.008
const AUDIO_EDGE_SECONDS = 0.25
const WIDE = {
  width: 1440,
  height: 900,
}
const PHONE = {
  width: 390,
  height: 844,
}

const NARROWEST_PHONE = {
  width: 320,
  height: 800,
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

      state.devicesListed = 0
      const listDevices = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices)

      navigator.mediaDevices.enumerateDevices = () => {
        state.devicesListed = (state.devicesListed ?? 0) + 1

        return listDevices()
      }

      const startRecorder = MediaRecorder.prototype.start

      MediaRecorder.prototype.start = function () {
        this.addEventListener(
          'dataavailable',
          event => {
            const { data } = event
            const spoken = state.nothingSpoken ? new Blob([]) : new Blob([
              data,
              new Uint8Array(1000),
            ])
            Object.defineProperty(
              event,
              'data',
              { value: spoken },
            )
          },
        )
        startRecorder.call(this)
      }

      state.microphoneAsked = []

      navigator.mediaDevices.getUserMedia = async constraints => {
        state.microphoneAsked?.push(constraints ?? {})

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

async function stubWakeLock({
  page,
  mode = 'supported',
}: {
  page: Page
  mode?: 'supported' | 'missing' | 'refused' | 'delayed'
}) {
  await page.evaluate(
    mode => {
      const state = window as MicrophoneTestWindow
      const locks: {
        released: boolean
        release(): Promise<void>
      }[] = []
      const wake = {
        requests: 0,
        releases: 0,
        held: 0,
        settle: undefined as (() => void) | undefined,
        refuse: undefined as (() => void) | undefined,
        hide: async () => {
          Object.defineProperty(
            document,
            'visibilityState',
            {
              configurable: true,
              value: 'hidden',
            },
          )
          await Promise.all(locks.map(lock => lock.release()))
          document.dispatchEvent(new Event('visibilitychange'))
        },
        show: () => {
          Object.defineProperty(
            document,
            'visibilityState',
            {
              configurable: true,
              value: 'visible',
            },
          )
          document.dispatchEvent(new Event('visibilitychange'))
        },
      }
      state.wake = wake
      Object.defineProperty(
        navigator,
        'wakeLock',
        {
          configurable: true,
          value: mode === 'missing' ? undefined : {
            request: async (type: string) => {
              if (type !== 'screen') {
                throw new Error('Expected a screen wake lock')
              }

              wake.requests += 1

              if (mode === 'refused') {
                throw new DOMException(
                  'Power policy',
                  'NotAllowedError',
                )
              }

              if (mode === 'delayed') {
                await new Promise<void>((
                  resolve,
                  reject,
                ) => {
                  wake.settle = resolve
                  wake.refuse = () => reject(new DOMException(
                    'Page hidden',
                    'NotAllowedError',
                  ))
                })
              }

              const lock = {
                released: false,
                release: async () => {
                  if (!lock.released) {
                    lock.released = true
                    wake.releases += 1
                    wake.held -= 1
                  }
                },
              }
              locks.push(lock)
              wake.held += 1

              return lock
            },
          },
        },
      )
    },
    mode,
  )
}

const heldWakeLocks = ({ page }: { page: Page }) =>
  page.evaluate(() => (window as MicrophoneTestWindow).wake?.held)

const selectMessage = ({
  workspace,
  text,
}: {
  workspace: Locator
  text: string
}) => workspace.getByText(
  text,
  { exact: true },
).last()
  .evaluate(element => getSelection()!.selectAllChildren(element))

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
  'dictation keeps the screen awake through pause and transcription, and reacquires it when visible',
  async () => {
    const {
      page,
      composer,
      stop,
    } = await openChat({ mock: false })
    await stubWakeLock({ page })
    const {
      answer,
      unanswered,
    } = await holdClips({ page })
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await expect.poll(() => heldWakeLocks({ page })).toBe(1)
    await page.getByRole(
      'button',
      {
        name: 'Pause recording',
        exact: true,
      },
    ).click()
    expect(await heldWakeLocks({ page })).toBe(1)
    await page.evaluate(() => (window as MicrophoneTestWindow).wake!.hide())
    expect(await heldWakeLocks({ page })).toBe(0)
    await page.evaluate(() => (window as MicrophoneTestWindow).wake!.show())
    await expect.poll(() => heldWakeLocks({ page })).toBe(1)
    await stop.click()
    await expect.poll(unanswered).toBe(1)
    expect(await heldWakeLocks({ page })).toBe(1)
    await answer({ transcript: { text: 'Kept awake' } })
    await expect.poll(() => composer.textContent()).toBe('Kept awake')
    await expect.poll(() => heldWakeLocks({ page })).toBe(0)
  },
)

test.each([
  'cancel',
  'silence',
  'transcription error',
])(
  'dictation releases the screen wake lock on %s',
  async exit => {
    const {
      page,
      composer,
      stop,
      workspace,
    } = await openChat({
      mock: false,
      touch: true,
    })
    await stubWakeLock({ page })
    const { answer } = await holdClips({ page })
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await expect.poll(() => heldWakeLocks({ page })).toBe(1)

    if (exit === 'cancel') {
      await workspace.getByRole(
        'button',
        {
          name: 'Cancel',
          exact: true,
        },
      ).click()
    } else {
      if (exit === 'silence') {
        await page.evaluate(() => {
          (window as MicrophoneTestWindow).nothingSpoken = true
        })
      }

      await stop.click()

      if (exit === 'transcription error') {
        await answer({ transcript: {} })
        await workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
          .waitFor()
      }
    }

    await expect.poll(() => heldWakeLocks({ page })).toBe(0)
    expect(await composer.textContent()).toBe('')
    expect(await microphoneOn({ page })).toBe(false)
  },
)

test.each([
  'missing',
  'refused',
] as const)(
  'dictation still delivers text when wake lock is %s',
  async mode => {
    const {
      page,
      composer,
      stop,
    } = await openChat({})
    await stubWakeLock({
      page,
      mode,
    })
    await composer.press('Alt+KeyT')
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(MOCKED)
    expect(await heldWakeLocks({ page })).toBe(0)
  },
)

test(
  'returning to the page retries a wake lock that was still pending when hidden',
  async () => {
    const {
      page,
      composer,
      stop,
    } = await openChat({})
    await stubWakeLock({
      page,
      mode: 'delayed',
    })
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    const requested = () => page.evaluate(() => (window as MicrophoneTestWindow).wake!.requests)
    await expect.poll(requested).toBe(1)
    await page.evaluate(async () => {
      const wake = (window as MicrophoneTestWindow).wake!
      await wake.hide()
      wake.show()
      wake.refuse!()
    })
    await expect.poll(requested).toBe(2)
    await page.evaluate(() => (window as MicrophoneTestWindow).wake!.settle!())
    await expect.poll(() => heldWakeLocks({ page })).toBe(1)
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe(MOCKED)
    await expect.poll(() => heldWakeLocks({ page })).toBe(0)
  },
)

test(
  'a wake lock granted after cancellation is released and does not follow visibility changes',
  async () => {
    const {
      page,
      composer,
      workspace,
      stop,
    } = await openChat({ touch: true })
    await stubWakeLock({
      page,
      mode: 'delayed',
    })
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    const requested = () => page.evaluate(() => (window as MicrophoneTestWindow).wake!.requests)
    await expect.poll(requested).toBe(1)
    await workspace.getByRole(
      'button',
      {
        name: 'Cancel',
        exact: true,
      },
    ).click()
    await page.evaluate(() => (window as MicrophoneTestWindow).wake!.settle!())
    const released = () => page.evaluate(() => (window as MicrophoneTestWindow).wake!.releases)
    await expect.poll(released).toBe(1)
    await page.evaluate(() => (window as MicrophoneTestWindow).wake!.show())
    expect(await heldWakeLocks({ page })).toBe(0)
    expect(await page.evaluate(() => (window as MicrophoneTestWindow).wake!.requests)).toBe(1)
  },
)

test(
  'dictation goes in at the saved caret or over the selection, also after the field lost focus, never sends, and Option+T or Alt+T toggles it',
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

    await composer.evaluate(field => field.blur())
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
    await selectMessage({
      workspace,
      text: sentence,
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

    const outdated = await outdatePage({ page })
    await othrys.restart()
    await outdated.reconnected
    expect(await outdated.stillOpen()).toBe(true)
    await stop.click()
    await outdated.newBuildLoaded()
    await composer.getByText(MOCKED).waitFor()
  },
)

test(
  'the shortcut pressed at the moment the words appear starts the next recording',
  async () => {
    const {
      page,
      composer,
      stop,
    } = await openChat({ mock: false })
    const { answer } = await holdClips({ page })
    await composer.fill('keep this')
    await composer.press('End')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await composer.evaluate(
      (
        field,
        words,
      ) => {
        const pressOnceWordsAppear = new MutationObserver(() => {
          if (field.textContent?.includes(words)) {
            pressOnceWordsAppear.disconnect()
            field.dispatchEvent(new KeyboardEvent(
              'keydown',
              {
                code: 'KeyT',
                altKey: true,
                bubbles: true,
              },
            ))
          }
        })
        pressOnceWordsAppear.observe(
          field,
          {
            childList: true,
            characterData: true,
            subtree: true,
          },
        )
      },
      'first words',
    )
    await composer.press('Alt+KeyT')
    await stop.waitFor({ state: 'hidden' })
    await answer({ transcript: { text: 'first words' } })
    await stop.click()
    await answer({ transcript: { text: 'and more' } })
    await expect.poll(() => composer.textContent()).toBe('keep this first words and more')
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
    await nameAtFrontOfBar({
      titan,
      name: 'Dictation start',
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
    await nameAtFrontOfBar({
      titan: other,
      name: 'Dictation destination',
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
    await selectMessage({
      workspace,
      text: sentence,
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
    await selectMessage({
      workspace,
      text: sentence,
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
  'with a task chat open and nothing focused the shortcut still starts in Titan’s composer, and in the card’s once the card is the focus window',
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

    await focusFromPill({
      page,
      card: page.locator('[data-floating-card] .card'),
    })
    await page.locator('[data-floating-card]:modal').waitFor()
    await page.keyboard.press('Alt+KeyT')
    await stop.waitFor()
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => worker.textContent()).toBe(`Worker draft ${MOCKED}`)
    expect(await composer.textContent()).toBe(`Titan draft ${MOCKED} ${MOCKED}`)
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
    await selectMessage({
      workspace,
      text: sentence,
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

test(
  'dictation in a comment replaces what was selected when it started',
  async () => {
    const sentence = 'A passage with an editable comment.'
    const {
      page,
      workspace,
    } = await openChat({ reply: sentence })
    await selectMessage({
      workspace,
      text: sentence,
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

    const mic = card.getByRole(
      'button',
      {
        name: 'Dictate comment',
        exact: true,
      },
    )
    await editor.press('Alt+KeyT')
    const stop = card.getByRole(
      'button',
      {
        name: 'Stop and keep',
        exact: true,
      },
    )
    await stop.waitFor()
    await editor.press('Home')
    await page.keyboard.press('Alt+KeyT')
    await expect.poll(() => editor.textContent()).toBe(`one two ${MOCKED}`)
    await mic.waitFor()
  },
)

test(
  'the Cancel button discards the clip and leaves voice mode',
  async () => {
    const {
      workspace,
      composer,
      stop,
    } = await openChat({ touch: true })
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

test.each([
  {
    place: 'the message box',
    label: 'Dictate reply',
    surface: 'message',
  },
  {
    place: 'a comment',
    label: 'Dictate comment',
    surface: 'comment',
  },
  {
    place: 'a selection',
    label: 'Dictate comment on selection',
    surface: 'selection',
  },
])(
  'at $place a recording starts while the mouse button is still down, a press that slides off keeps nothing, and the log names the place',
  async ({
    label,
    surface,
  }) => {
    const sentence = 'Press once and speak.'
    const {
      titan,
      page,
      workspace,
      stop,
    } = await openChat({ reply: sentence })
    await selectMessage({
      workspace,
      text: sentence,
    })

    if (surface === 'comment') {
      await workspace.getByRole(
        'button',
        {
          name: 'Comment on selection',
          exact: true,
        },
      ).click()
    }

    const mic = workspace.getByRole(
      'button',
      {
        name: label,
        exact: true,
      },
    )

    const press = async () => {
      await mic.hover()
      const place = (await mic.boundingBox())!
      await page.mouse.down()
      await stop.waitFor()

      return place
    }

    const {
      x,
      y,
    } = await press()
    await page.mouse.move(
      x,
      y - 200,
    )
    await page.mouse.up()
    await mic.waitFor()
    expect(await microphoneOn({ page })).toBe(false)

    await press()
    await page.mouse.up()
    await stop.click()
    await workspace.getByRole('textbox').filter({ hasText: MOCKED })
      .waitFor()
    expect(await workspace.getByRole('textbox').filter({ hasText: `${MOCKED} ${MOCKED}` })
      .count()).toBe(0)
    const placesLogged = () => dictationsLogged({ titanId: titan.id }).map(line => line.surface)
    await expect.poll(placesLogged).toEqual([
      surface,
      surface,
      surface,
    ])
  },
)

test(
  'on a phone a finger that scrolls over the microphone starts nothing, and a tap does',
  async () => {
    const {
      page,
      workspace,
      stop,
    } = await openChat({
      touch: true,
      viewport: PHONE,
    })
    const mic = workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    )
    const button = (await mic.boundingBox())!
    const x = button.x + button.width / 2
    const y = button.y + button.height / 2
    const finger = await page.context().newCDPSession(page)
    await finger.send(
      'Input.dispatchTouchEvent',
      {
        type: 'touchStart',
        touchPoints: [
          {
            x,
            y,
          },
        ],
      },
    )
    await finger.send(
      'Input.dispatchTouchEvent',
      {
        type: 'touchMove',
        touchPoints: [
          {
            x,
            y: y - 150,
          },
        ],
      },
    )
    await finger.send(
      'Input.dispatchTouchEvent',
      {
        type: 'touchEnd',
        touchPoints: [],
      },
    )
    expect(await page.evaluate(() => (window as MicrophoneTestWindow).microphoneAsked)).toEqual([])
    await mic.tap()
    await stop.waitFor()
  },
)

test(
  'a recording let go before it holds any sound says nothing, sends nothing and leaves the draft alone',
  async () => {
    const {
      page,
      workspace,
      composer,
    } = await openChat({ mock: false })
    const { unanswered } = await holdClips({ page })
    await composer.fill('keep this')
    await page.evaluate(() => {
      (window as MicrophoneTestWindow).nothingSpoken = true
      const start = MediaRecorder.prototype.start

      MediaRecorder.prototype.start = function () {
        start.call(this)
        this.stop()
      }
    })
    await composer.press('Alt+KeyT')
    await expect.poll(() => microphoneOn({ page })).toBe(false)
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).waitFor()
    expect(unanswered()).toBe(0)
    expect(await workspace.getByRole('alert').count()).toBe(0)
    expect(await composer.textContent()).toBe('keep this')
  },
)

test(
  'a recorder that breaks off with an error keeps what was said until then',
  async () => {
    const {
      page,
      composer,
      stop,
    } = await openChat({})
    await stubWakeLock({ page })
    await page.evaluate(() => {
      const start = MediaRecorder.prototype.start

      MediaRecorder.prototype.start = function () {
        start.call(this)
        window.addEventListener(
          'test-recorder-error',
          () => {
            this.dispatchEvent(new Event('error'))
            this.stop()
          },
          { once: true },
        )
      }
    })
    await composer.fill('keep this')
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    await expect.poll(() => heldWakeLocks({ page })).toBe(1)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('test-recorder-error'))
    })
    await expect.poll(() => composer.textContent()).toBe(`keep this ${MOCKED}`)
    await expect.poll(() => heldWakeLocks({ page })).toBe(0)
    expect(await microphoneOn({ page })).toBe(false)
  },
)

test.each([
  {
    platform: 'browser',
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
  model: {
    ...MODEL,
    installed,
  },
  models: [MODEL],
  downloadedBytes: 0,
  totalBytes: MODEL.bytes,
})

type LeaseCall = {
  lease?: string
  release?: boolean
  discard?: boolean
}

const takenAndReleased = ({
  calls,
  discard,
}: {
  calls: LeaseCall[]
  discard?: boolean
}) => {
  const lease = calls[0]?.lease ?? 'no lease'

  return [
    { lease },
    {
      lease,
      release: true,
      discard,
    },
  ]
}

const dictationsLogged = ({ titanId }: { titanId: string }) => readdirSync(logsDir())
  .filter(file => file.endsWith('.jsonl'))
  .flatMap(file => readFileSync(
    join(
      logsDir(),
      file,
    ),
    'utf8',
  ).split('\n'))
  .filter(line => line.includes('"operation":"page.dictation"'))
  .map(line => JSON.parse(line))
  .filter(line => line.titanId === titanId)

test(
  'with the audio service, a mic press takes a lease, stop releases it and the transcript comes from the server, and Retry sends a recording again whose transcription failed',
  async () => {
    const sentence = 'Select this passage after a failed dictation.'
    const {
      titan,
      page,
      workspace,
      composer,
      stop,
    } = await openChat({
      mock: false,
      reply: sentence,
    })
    const warms: LeaseCall[] = []
    const recordings: Buffer[] = []
    let transcript: { text?: string } = { text: 'hello from the service' }
    await page.route(
      '**/api/voice/warm',
      async route => {
        warms.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
            phase: 'ready',
            status: status({ phase: 'ready' }),
          },
        })
      },
    )
    await page.route(
      '**/api/voice/transcribe',
      async route => {
        const form = await new Response(
          new Uint8Array(route.request().postDataBuffer() ?? []),
          { headers: { 'content-type': route.request().headers()['content-type']! } },
        ).formData()
        recordings.push(Buffer.from(await (form.get('audio') as File).arrayBuffer()))
        await route.fulfill({ json: transcript })
      },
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
    expect(warms).toEqual(takenAndReleased({ calls: warms }))
    await expect.poll(() => dictationsLogged({ titanId: titan.id })).toMatchObject([
      {
        name: 'open',
        surface: 'message',
        connection: 'local',
        ms: expect.any(Number),
      },
      {
        name: 'text',
        surface: 'message',
        connection: 'local',
        ms: expect.any(Number),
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
    const failure = workspace.getByRole('alert').filter({ hasText: 'Couldn’t transcribe this recording.' })
    await failure.waitFor()

    transcript = { text: 'and the words that failed' }
    await failure.getByRole(
      'button',
      { name: 'Retry' },
    ).click()
    await expect.poll(() => composer.textContent()).toBe('hello from the service and the words that failed')
    await failure.waitFor({ state: 'detached' })
    const [
      failed,
      retried,
    ] = recordings.slice(-2)
    expect(failed!.length).toBeGreaterThan(0)
    expect(retried!.equals(failed!)).toBe(true)
  },
)

test(
  'the page starts the browser’s audio before the first press without asking for the microphone, and a press asks for it without a phone’s call audio',
  async () => {
    const {
      page,
      composer,
      stop,
    } = await openChat({})
    const asked = () => page.evaluate(() => (window as MicrophoneTestWindow).microphoneAsked)
    await composer.waitFor()
    const listed = () => page.evaluate(() => (window as MicrophoneTestWindow).devicesListed)
    await expect.poll(listed).toBe(1)
    expect(await asked()).toEqual([])
    await composer.press('Alt+KeyT')
    await stop.waitFor()
    expect(await asked()).toEqual([{ audio: { echoCancellation: false } }])
  },
)

const loudness = ({
  page,
  clip,
}: {
  page: Page
  clip: Buffer
}) => page.evaluate(
  async ({
    bytes,
    edgeSeconds,
  }) => {
    const context = new AudioContext()
    const audio = await context.decodeAudioData(new Uint8Array(bytes).buffer)
    await context.close()
    const samples = audio.getChannelData(0)
    const part = Math.floor(audio.sampleRate * edgeSeconds)
    const loudest = (edge: Float32Array) => edge.reduce(
      (
        most,
        sample,
      ) => Math.max(
        most,
        Math.abs(sample),
      ),
      0,
    )

    return {
      beginning: loudest(samples.subarray(
        0,
        part,
      )),
      end: loudest(samples.subarray(-part)),
    }
  },
  {
    bytes: [...clip],
    edgeSeconds: AUDIO_EDGE_SECONDS,
  },
)

async function recordAudioFor({
  page,
  seconds,
}: {
  page: Page
  seconds: number
}) {
  const audioTime = () => page.evaluate(() => {
    const { voiceGain } = window as MicrophoneTestWindow

    return voiceGain!.context.currentTime
  })
  const started = await audioTime()
  await expect.poll(audioTime).toBeGreaterThanOrEqual(started + seconds)
}

test(
  'a press records at once while the audio service is still starting, and the beginning reaches it',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    const ready = Promise.withResolvers<void>()
    const clips: Buffer[] = []
    let answered = false
    await page.route(
      '**/api/voice/warm',
      async route => {
        await ready.promise
        answered = true
        await route.fulfill({
          json: {
            phase: 'loading',
            status: status({ phase: 'loading' }),
          },
        })
      },
    )
    await page.route(
      '**/api/voice/transcribe',
      async route => {
        const form = await new Response(
          new Uint8Array(route.request().postDataBuffer() ?? []),
          { headers: { 'content-type': route.request().headers()['content-type']! } },
        ).formData()
        clips.push(Buffer.from(await (form.get('audio') as File).arrayBuffer()))
        await route.fulfill({ json: { text: 'from the first word on' } })
      },
    )
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    await stop.waitFor()
    await recordAudioFor({
      page,
      seconds: 1,
    })
    expect(answered).toBe(false)
    await page.evaluate(() => {
      (window as MicrophoneTestWindow).voiceGain!.gain.value = 0
    })
    ready.resolve()
    await recordAudioFor({
      page,
      seconds: 2,
    })
    await stop.click()
    await expect.poll(() => composer.textContent()).toBe('from the first word on')
    const {
      beginning,
      end,
    } = await loudness({
      page,
      clip: clips[0]!,
    })
    expect(beginning).toBeGreaterThan(0.5)
    expect(end).toBeLessThan(0.1)
  },
)

test(
  'a press while the audio service is away records, says so at the microphone, and Retry sends the same recording once it is back',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    let away = true
    await page.route(
      '**/api/voice/*',
      route => away ? route.abort() : route.fulfill({ json: { text: 'kept while it was away' } }),
    )
    await composer.fill('Draft.')
    await composer.press('Alt+KeyT')
    await workspace.getByRole('alert').filter({ hasText: 'Audio service unavailable. Your recording is kept.' })
      .waitFor()
    await stop.click()
    const failure = workspace.getByRole('alert').filter({ hasText: /^Audio service unavailable\.Retry/ })
    await failure.waitFor()
    away = false
    await failure.getByRole(
      'button',
      { name: 'Retry' },
    ).click()
    await expect.poll(() => composer.textContent()).toBe('Draft. kept while it was away')
  },
)

const microphoneOn = ({ page }: { page: Page }) => page.evaluate(() => {
  const { microphone } = window as MicrophoneTestWindow

  return microphone?.active
})

async function holdClips({ page }: { page: Page }) {
  const clips: Route[] = []
  const warms: LeaseCall[] = []
  await page.route(
    '**/api/voice/warm',
    route => {
      warms.push(route.request().postDataJSON())

      return route.fulfill({
        json: {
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
    unanswered: () => clips.length,
    answer: async ({ transcript }: { transcript: { text?: string } }) => {
      const clip = await until({
        what: 'a clip to transcribe',
        check: () => clips.shift(),
      })
      await clip.fulfill({ json: transcript })
    },
  }
}

test.each([
  {
    computer: 'quick',
    slowdown: 1,
  },
  {
    computer: 'slow',
    slowdown: 6,
  },
])(
  'on a $computer computer, opening Settings turns the microphone off and what was said still reaches the draft, also after a failed clip is retried',
  async ({ slowdown }) => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    const devTools = await page.context().newCDPSession(page)
    await devTools.send(
      'Emulation.setCPUThrottlingRate',
      { rate: slowdown },
    )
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
    await stubWakeLock({ page })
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

      await expect.poll(() => heldWakeLocks({ page })).toBe(1)
      await openOther()
      await expect.poll(() => heldWakeLocks({ page })).toBe(0)
      await expect.poll(() => microphoneOn({ page })).toBe(false)
      await expect.poll(() => warms).toHaveLength(2)
      expect(warms).toEqual(takenAndReleased({ calls: warms }))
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
    const warms: LeaseCall[] = []
    let clips = 0
    await page.route(
      '**/api/voice/warm',
      async route => {
        warms.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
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
    await expect.poll(() => warms).toHaveLength(2)
    expect(warms).toEqual(takenAndReleased({ calls: warms }))

    await button({ name: 'Continue recording' }).click()
    await button({ name: 'Pause recording' }).waitFor()
    await page.clock.runFor(2000)
    expect(await timer.textContent()).toBe('00:05')
    await stop.click()
    await composer.getByText('before and after the pause').waitFor()
    expect(clips).toBe(1)
    const continued = warms.slice(2)
    expect(continued).toEqual(takenAndReleased({ calls: continued }))
    expect(continued[0]!.lease).not.toBe(warms[0]!.lease)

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
  'a missing model ends the recording and is offered with its size, and after consent and the download what was said becomes text',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    let downloaded = false
    let ready = false
    await page.route(
      '**/api/voice/warm',
      async route => {
        const { release } = route.request().postDataJSON() as LeaseCall

        if (!release) {
          await stop.waitFor()
        }

        await route.fulfill({
          json: {
            phase: 'missing',
            status: status({
              phase: 'missing',
              installed: false,
            }),
          },
        })
      },
    )
    await page.route(
      '**/api/voice/transcribe',
      route => ready
        ? route.fulfill({ json: { text: 'said before the download' } })
        : route.fulfill({
          status: 409,
          json: { code: 'MODEL_MISSING' },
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
    await expect.poll(() => composer.textContent()).toBe('said before the download')
    expect(await mic.isEnabled()).toBe(true)
  },
)

test(
  'Escape while recording keeps the draft and releases the lease as a discard, so the service unloads at once',
  async () => {
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({ mock: false })
    const warms: LeaseCall[] = []
    await page.route(
      '**/api/voice/warm',
      async route => {
        warms.push(route.request().postDataJSON())
        await route.fulfill({
          json: {
            phase: 'ready',
            status: status({ phase: 'ready' }),
          },
        })
      },
    )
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
    await expect.poll(() => warms).toHaveLength(2)
    expect(warms).toEqual(takenAndReleased({
      calls: warms,
      discard: true,
    }))
    expect(await composer.textContent()).toBe('keep this')
  },
)

test(
  'on the narrowest phone the recording controls stay inside the composer and the selection toolbar',
  async () => {
    const sentence = 'Dictate a comment on this sentence.'
    const {
      page,
      workspace,
      composer,
      stop,
    } = await openChat({
      viewport: NARROWEST_PHONE,
      touch: true,
      reply: sentence,
    })

    const inside = async ({ within }: { within: string }) => {
      const button = (await stop.boundingBox())!
      const frame = (await workspace.locator(within).first()
        .boundingBox())!
      expect(button.x).toBeGreaterThanOrEqual(frame.x)
      expect(button.x + button.width).toBeLessThanOrEqual(frame.x + frame.width)
      expect(button.x + button.width).toBeLessThanOrEqual(NARROWEST_PHONE.width)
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

    await selectMessage({
      workspace,
      text: sentence,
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

test(
  'a build without the voice server says so at the microphone and offers no download',
  async () => {
    const {
      page,
      workspace,
    } = await openChat({ mock: false })
    await page.route(
      '**/api/voice/warm',
      route => route.fulfill({
        json: {
          phase: 'missing',
          status: {
            ...status({
              phase: 'missing',
              installed: false,
            }),
            error: 'This Othrys build has no voice server.',
            capabilities: {
              warm: false,
              download: false,
              delete: false,
            },
          },
        },
      }),
    )
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = () => new Promise(() => undefined)
    })
    await workspace.getByRole(
      'button',
      {
        name: 'Dictate reply',
        exact: true,
      },
    ).click()
    const alert = workspace.getByRole('alert').filter({ hasText: 'This Othrys build has no voice server.' })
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
    await selectMessage({
      workspace,
      text: sentence,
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
  'the recording bars rise and fall with a quiet voice, respect reduced motion and release audio on stop or discard',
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
    const loudest = async () => Math.max(...await levels())
    await expect.poll(async () => (await levels()).length).toBeGreaterThan(0)
    const quiet = await loudest()
    const audible = quiet + 0.1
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
    await setMicrophoneGain({ gain: UNAMPLIFIED_VOICE_GAIN })
    await expect.poll(loudest).toBeGreaterThan(audible)
    await setMicrophoneGain({ gain: 0 })
    await expect.poll(loudest).toBeCloseTo(
      quiet,
      3,
    )
    await setMicrophoneGain({ gain: UNAMPLIFIED_VOICE_GAIN })
    await expect.poll(loudest).toBeGreaterThan(audible)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(loudest).toBeCloseTo(
      quiet,
      3,
    )
    const closed = () => page.evaluate(() => (window as MicrophoneTestWindow).voiceCloses)
    await expect.poll(closed).toBe(1)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect.poll(loudest).toBeGreaterThan(audible)
    await stop.click()
    await expect.poll(() => workspace.locator('.voice-wave').count()).toBe(0)
    await expect.poll(closed).toBe(2)

    await mic.click()
    await stop.waitFor()
    await setMicrophoneGain({ gain: UNAMPLIFIED_VOICE_GAIN })
    await expect.poll(loudest).toBeGreaterThan(audible)
    await page.keyboard.press('Escape')
    await mic.waitFor()
    await expect.poll(closed).toBe(3)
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

test(
  'on the narrowest phone microphone errors wrap and stay on screen in the composer and selection toolbar',
  async () => {
    const sentence = 'Dictate a comment on this sentence.'
    const {
      page,
      workspace,
    } = await openChat({
      denied: true,
      viewport: NARROWEST_PHONE,
      touch: true,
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
    await selectMessage({
      workspace,
      text: sentence,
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

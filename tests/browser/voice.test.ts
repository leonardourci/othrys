import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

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

// Chrome has no microphone here: hand the page a tone, or the refusal a blocked microphone gives.
const stubMicrophone = ({
  denied = false,
}: { denied?: boolean } = {}) => async ({ page }: { page: Page }) => {
  await page.addInitScript(
    ({ blocked }) => {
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
        tone.connect(destination)
        tone.start()

        return destination.stream
      }
    },
    { blocked: denied },
  )
}

async function openChat({
  denied,
  viewport = WIDE,
  touch = false,
  reply,
}: {
  denied?: boolean
  viewport?: typeof WIDE
  touch?: boolean
  reply?: string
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

  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport,
    touch,
    beforeLoad: stubMicrophone({ denied }),
  })
  const workspace = page.locator('[data-titan-workspace][data-active=true]')

  return {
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
        name: 'Stop recording',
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
  'a blocked microphone is explained at the mic, keeps the draft and can be dismissed',
  async () => {
    const {
      workspace,
      composer,
    } = await openChat({ denied: true })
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
  },
  {
    name: 'phone on a touch screen',
    viewport: PHONE,
    touch: true,
    toolbar: 'Dictate comment on selection',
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
      await mic.click()
      await stop.waitFor()
      expect(await comments.count()).toBe(0)
      await stop.click()
      await comments.waitFor()
      await expect.poll(() => comments.getByRole('textbox').textContent()).toBe(MOCKED)
      expect(await page.getByRole(
        'button',
        { name: 'Stop recording' },
      ).count()).toBe(0)
    },
  )
}

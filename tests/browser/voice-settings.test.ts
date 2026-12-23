import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { DEFAULT_VOICE, type VoiceServerStatus } from '#voice/model.ts'
import { editSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
let installed = false
let downloading = false
let downloads = 0
let deletions = 0
let capabilities = {
  download: true,
  delete: true,
  warm: true,
}
let invalidStatus = false
let program: VoiceServerStatus | undefined
let holdStatus = false
const statusWaiters: (() => void)[] = []
let engineUrl = ''
const engine = createServer(async (
  req,
  res,
) => {
  if (holdStatus && req.method === 'GET') {
    await new Promise<void>(resolve => statusWaiters.push(resolve))
  }

  if (req.method === 'POST' && req.url === '/voice/download') {
    downloading = true
    downloads += 1
  }

  if (req.method === 'DELETE' && req.url === '/voice/model') {
    installed = false
    deletions += 1
  }

  if (invalidStatus) {
    res.writeHead(200).end('not-json')

    return
  }

  const second = req.url?.startsWith('/second/')
  const model = {
    id: 'cohere-transcribe-2.0',
    name: second ? 'Other engine' : 'Cohere Transcribe 2 (Q8)',
    filename: 'model.gguf',
    bytes: 2352361856,
    license: 'Apache-2.0',
    installed: second ? false : installed,
  }
  let phase = 'missing'
  let downloadedBytes = 0

  if (downloading) {
    phase = 'downloading'
    downloadedBytes = 1176180928
  }

  if (model.installed) {
    phase = 'ready'
    downloadedBytes = 2352361856
  }

  res.writeHead(
    200,
    { 'content-type': 'application/json' },
  ).end(JSON.stringify({
    phase,
    model,
    models: [model],
    downloadedBytes,
    totalBytes: 2352361856,
    capabilities,
    server: program,
  }))
})
beforeAll(async () => {
  await new Promise<void>(resolve => engine.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  process.env.OTHRYS_VOICE_SERVER = join(
    import.meta.dirname,
    '../setup/fixtures/voice-server.mjs',
  )
  othrys = await startOthrys()
  const home = process.env.OTHRYS_HOME

  if (!home) {
    throw new Error('The test harness did not set OTHRYS_HOME')
  }

  process.env.VOICE_FIXTURE_PID = join(
    home,
    'voice-settings.pid',
  )
  engineUrl = `http://127.0.0.1:${(engine.address() as { port: number }).port}`
  editSettings({
    change: ({ document }) => {
      document.global.voice = {
        ...DEFAULT_VOICE,
        serverUrl: engineUrl,
      }
    },
  })
  await until({
    what: 'the fixture voice server selected',
    check: () => othrys.home().settings.settings.voice.serverUrl.startsWith('http://127.0.0.1:'),
  })
})
afterAll(async () => {
  await othrys.stop()
  delete process.env.OTHRYS_VOICE_SERVER
  delete process.env.VOICE_FIXTURE_PID
  await new Promise<void>(resolve => engine.close(() => resolve()))
})

test(
  'Voice settings show ring progress, refresh safely, and persist every idle slider stop',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/`)
    await page.getByRole(
      'textbox',
      { name: 'Search settings' },
    ).fill('Voice')

    await page.getByText(
      'Unload model after',
      { exact: true },
    ).waitFor()
    await page.getByRole(
      'listitem',
      {
        name: 'Cohere Transcribe 2 (Q8) is not downloaded',
        exact: true,
      },
    ).waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Download model',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'progressbar',
      { name: 'Downloading voice model' },
    ).waitFor()
    expect(await page.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
    expect(await page.getByRole(
      'button',
      {
        name: 'Download model',
        exact: true,
      },
    ).isDisabled()).toBe(true)
    downloading = false
    installed = true
    await page.getByRole(
      'listitem',
      {
        name: 'Cohere Transcribe 2 (Q8) installed',
        exact: true,
      },
    ).waitFor()
    expect(downloads).toBe(1)
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).click()
    const confirm = page.getByRole(
      'dialog',
      { name: 'Delete voice model?' },
    )
    await confirm.waitFor()
    expect(await confirm.innerText()).toContain('Cohere Transcribe 2 (Q8)')
    await confirm.getByRole(
      'button',
      {
        name: 'Cancel',
        exact: true,
      },
    ).click()
    expect(deletions).toBe(0)
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).click()
    await confirm.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'listitem',
      {
        name: 'Cohere Transcribe 2 (Q8) is not downloaded',
        exact: true,
      },
    ).waitFor()
    expect(deletions).toBe(1)
    const idle = page.getByRole(
      'slider',
      {
        name: 'Unload model after',
        exact: true,
      },
    )
    expect(await page.getByRole(
      'combobox',
      {
        name: 'Spoken language',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await idle.getAttribute('aria-valuetext')).toBe('5 minutes')
    const policies = [
      'immediately',
      'sec15',
      'min2',
      'min5',
      'min10',
      'min15',
      'hour1',
      'never',
    ]

    for (const width of [
      1280,
      390,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })
      await idle.press('Home')
      let track: {
        x: number
        width: number
      } | undefined

      for (const [
        index,
        policy,
      ] of policies.entries()) {
        if (index) {
          await idle.press('ArrowRight')
        }

        await until({
          what: 'idle policy saved',
          check: () => othrys.home().settings.settings.voice.idleUnload === policy,
        })
        await expect.poll(() => idle.locator('xpath=ancestor::div[@aria-busy]').getAttribute('aria-busy')).toBe('false')
        const bounds = await idle.boundingBox()
        expect(bounds).not.toBeNull()

        if (!track) {
          track = bounds!
        }

        expect(bounds!.x).toBeCloseTo(
          track.x,
          1,
        )
        expect(bounds!.width).toBeCloseTo(
          track.width,
          1,
        )
      }
    }

    await idle.press('Home')
    await until({
      what: 'immediate unload saved',
      check: () => othrys.home().settings.settings.voice.idleUnload === 'immediately',
    })
    await expect.poll(() => idle.locator('xpath=ancestor::div[@aria-busy]').getAttribute('aria-busy')).toBe('false')
    await idle.press('ArrowRight')
    await until({
      what: '15-second unload saved',
      check: () => othrys.home().settings.settings.voice.idleUnload === 'sec15',
    })
    editSettings({
      change: ({ document }) => {
        document.global.voice.language = 'pt'
      },
    })
    await until({
      what: 'language override from settings.json',
      check: () => othrys.home().settings.settings.voice.language === 'pt',
    })
    await page.reload()
    await page.getByRole(
      'textbox',
      { name: 'Search settings' },
    ).fill('Voice')
    expect(await idle.getAttribute('aria-valuetext')).toBe('15 seconds')
    expect(await page.getByRole(
      'combobox',
      {
        name: 'Spoken language',
        exact: true,
      },
    ).count()).toBe(0)
    const refresh = page.getByRole(
      'button',
      {
        name: 'Refresh status',
        exact: true,
      },
    )
    holdStatus = true
    await refresh.click()
    await until({
      what: 'status refresh in flight',
      check: () => statusWaiters.length > 0,
    })

    try {
      expect(await refresh.getAttribute('aria-busy')).toBe('true')
      expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).not.toBe('none')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
    } finally {
      holdStatus = false
      statusWaiters.splice(0).forEach(release => release())
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }

    await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false')
    expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
    program = {
      installed: false,
      available: true,
      phase: 'downloading',
      bytes: 100_000_000,
      downloadedBytes: 50_000_000,
    }
    await refresh.click()
    const models = page.getByRole(
      'list',
      { name: 'Voice models' },
    )
    await models.getByText(
      'Installing the voice server…',
      { exact: true },
    ).waitFor()
    const download = models.getByRole(
      'button',
      {
        name: 'Download model',
        exact: true,
      },
    )
    expect(await download.isDisabled()).toBe(true)
    expect(await models.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('2')
    program = {
      ...program,
      updating: true,
    }
    await refresh.click()
    await models.getByText(
      'Updating the voice server…',
      { exact: true },
    ).waitFor()
    expect(await download.isDisabled()).toBe(true)
    expect(await models.getByRole(
      'progressbar',
      { name: 'Updating the voice server' },
    ).getAttribute('aria-valuenow')).toBe('50')
    program = {
      ...program,
      updating: undefined,
      available: false,
      phase: 'error',
      error: 'No native server is available here.',
    }
    await refresh.click()
    await models.getByRole('alert').filter({ hasText: 'No native server is available here.' })
      .waitFor()
    expect(await download.count()).toBe(0)
    program = undefined
    await refresh.click()
    capabilities = {
      download: false,
      delete: true,
      warm: true,
    }
    installed = true
    await page.getByRole(
      'button',
      {
        name: 'Refresh status',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'listitem',
      {
        name: 'Cohere Transcribe 2 (Q8) installed',
        exact: true,
      },
    ).waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).waitFor()
    capabilities = {
      download: true,
      delete: false,
      warm: true,
    }
    await page.getByRole(
      'button',
      {
        name: 'Refresh status',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).waitFor({ state: 'hidden' })
    capabilities = {
      download: true,
      delete: true,
      warm: true,
    }
    await page.getByRole(
      'button',
      {
        name: 'Refresh status',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).click()
    await confirm.waitFor()
    editSettings({
      change: ({ document }) => {
        document.global.voice.serverUrl = engineUrl + '/second'
      },
    })
    await confirm.waitFor({ state: 'hidden' })
    await page.getByRole(
      'listitem',
      {
        name: 'Other engine is not downloaded',
        exact: true,
      },
    ).waitFor()
    expect(deletions).toBe(1)
    const voiceSection = page.getByRole(
      'region',
      {
        name: 'Voice',
        exact: true,
      },
    )
    expect(await voiceSection.getByRole(
      'combobox',
      {
        name: 'Voice model',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await voiceSection.getByRole(
      'textbox',
      {
        name: 'Voice server URL',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await voiceSection.getByRole(
      'button',
      {
        name: 'Save server',
        exact: true,
      },
    ).count()).toBe(0)
    editSettings({
      change: ({ document }) => {
        document.global.voice.serverUrl = engineUrl
        document.global.voice.model = 'custom-model'
      },
    })
    await until({
      what: 'custom server settings applied from settings.json',
      check: () => othrys.home().settings.settings.voice.serverUrl === engineUrl && othrys.home().settings.settings.voice.model === 'custom-model',
    })
    invalidStatus = true
    await page.clock.install()
    await page.reload()
    await page.getByRole(
      'textbox',
      { name: 'Search settings' },
    ).fill('Voice')
    await page.getByRole('alert').filter({ hasText: 'invalid status' })
      .waitFor()
    expect(await idle.isVisible()).toBe(true)
    invalidStatus = false
    installed = false
    downloading = true
    await page.clock.fastForward(10_000)
    await page.getByRole(
      'progressbar',
      { name: 'Downloading voice model' },
    ).waitFor()
    installed = true
    downloading = false
    await page.getByRole(
      'button',
      {
        name: 'Delete model',
        exact: true,
      },
    ).waitFor()
    editSettings({
      change: ({ document }) => {
        document.global.voice = {
          ...document.global.voice,
          serverUrl: '',
          model: 'cohere-transcribe-2.0',
        }
      },
    })
    await until({
      what: 'bundled server and model restored',
      check: () => othrys.home().settings.settings.voice.serverUrl === '' && othrys.home().settings.settings.voice.model === 'cohere-transcribe-2.0',
    })
  },
)

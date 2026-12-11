import { createServer } from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { DEFAULT_VOICE } from '#voice/model.ts'
import { editSettings } from '../setup/settings-file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
let installed = false
let downloads = 0
let deletions = 0
const engine = createServer((
  req,
  res,
) => {
  if (req.method === 'POST' && req.url === '/voice/download') {
    installed = true
    downloads += 1
  }

  if (req.method === 'DELETE' && req.url === '/voice/model') {
    installed = false
    deletions += 1
  }

  const model = {
    id: 'cohere-transcribe-2.0',
    name: 'Cohere Transcribe 2 (Q8)',
    filename: 'model.gguf',
    bytes: 2352361856,
    license: 'Apache-2.0',
    installed,
  }
  res.writeHead(
    200,
    { 'content-type': 'application/json' },
  ).end(JSON.stringify({
    phase: installed ? 'ready' : 'missing',
    model,
    models: [model],
    downloadedBytes: installed ? 2352361856 : 0,
    totalBytes: 2352361856,
    capabilities: {
      download: true,
      delete: true,
      warm: true,
    },
  }))
})
beforeAll(async () => {
  await new Promise<void>(resolve => engine.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  othrys = await startOthrys()
  editSettings({
    change: ({ document }) => {
      document.global.voice = {
        ...DEFAULT_VOICE,
        serverUrl: `http://127.0.0.1:${(engine.address() as { port: number }).port}`,
      }
    },
  })
  await until({
    what: 'the fixture voice server selected',
    check: () => othrys.home().settings.settings.voice.serverUrl.startsWith('http://127.0.0.1:'),
  })
})
afterAll(() => new Promise<void>(resolve => engine.close(() => resolve())))

test(
  'Voice settings install and delete the model with confirmation and persist language and idle unload',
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
      'Cohere Transcribe 2 (Q8) is not downloaded',
      { exact: true },
    ).waitFor()
    await page.getByRole(
      'button',
      {
        name: 'Download model',
        exact: true,
      },
    ).click()
    await page.getByText(
      'Cohere Transcribe 2 (Q8) installed',
      { exact: true },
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
    expect(await confirm.innerText()).toContain('Handy')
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
    await page.getByText(
      'Cohere Transcribe 2 (Q8) is not downloaded',
      { exact: true },
    ).waitFor()
    expect(deletions).toBe(1)
    await page.getByRole(
      'combobox',
      { name: 'Spoken language' },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Portuguese',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'combobox',
      { name: 'Unload idle voice model after' },
    ).click()
    await page.getByRole(
      'option',
      {
        name: '15 seconds',
        exact: true,
      },
    ).click()
    await until({
      what: 'voice preferences saved',
      check: () => othrys.home().settings.settings.voice.language === 'pt' && othrys.home().settings.settings.voice.idleUnload === 'sec15',
    })
    await page.reload()
    await page.getByRole(
      'textbox',
      { name: 'Search settings' },
    ).fill('Voice')
    expect(await page.getByRole(
      'combobox',
      { name: 'Spoken language' },
    ).innerText()).toContain('Portuguese')
    expect(await page.getByRole(
      'combobox',
      { name: 'Unload idle voice model after' },
    ).innerText()).toContain('15 seconds')
  },
)

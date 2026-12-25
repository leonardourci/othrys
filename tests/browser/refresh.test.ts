// Runs for: apps/server/usage, apps/server/workers, apps/web/src/accounts, apps/web/src/agents, apps/web/src/memory, apps/web/src/settings
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan, outdatePage } from './page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'account usage refresh spins through a held provider read and stops after success or failure, respecting reduced motion',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'refresh-spinner',
      harness: 'claude',
    })
    const card = await titan.task({ key: 'refresh-spinner' })
    await titan.owner({
      args: [
        'titan',
        'usage',
        'refresh',
        '--task',
        card.id,
      ],
    })
    const root = process.env.TMPDIR!
    const quota = join(
      root,
      'othrys-run/bin/quota-axi',
    )
    const original = readFileSync(
      quota,
      'utf8',
    )
    const hold = join(
      root,
      'usage-refresh.hold',
    )
    const entered = join(
      root,
      'usage-refresh.entered',
    )
    const fail = join(
      root,
      'usage-refresh.fail',
    )
    writeFileSync(
      quota,
      `#!/usr/bin/env node
const gateFs = require('node:fs')
const gateHold = ${JSON.stringify(hold)}
if (process.argv.includes('--max-age') && gateFs.existsSync(gateHold)) {
  gateFs.writeFileSync(${JSON.stringify(entered)}, '')
  const gateEnd = Date.now() + 10000
  const gateSleep = new Int32Array(new SharedArrayBuffer(4))
  while (gateFs.existsSync(gateHold) && Date.now() < gateEnd) Atomics.wait(gateSleep, 0, 0, 10)
  if (gateFs.existsSync(${JSON.stringify(fail)})) process.exit(1)
}
${original.replace(
  /^#![^\n]*\n/,
  '',
)}`,
    )
    onTestFinished(() => {
      rmSync(
        hold,
        { force: true },
      )
      rmSync(
        fail,
        { force: true },
      )
      writeFileSync(
        quota,
        original,
      )
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const task = page.locator('[data-task]').filter({ hasText: 'Task refresh-spinner' })
    await task.locator('.card-agent').hover()
    const dialog = page.getByRole(
      'dialog',
      {
        name: 'Agent details',
        exact: true,
      },
    )
    await dialog.waitFor()
    const refresh = dialog.getByRole(
      'button',
      {
        name: 'Refresh plan limits',
        exact: true,
      },
    )

    for (const failed of [
      false,
      true,
    ]) {
      rmSync(
        entered,
        { force: true },
      )
      writeFileSync(
        hold,
        '',
      )

      if (failed) {
        writeFileSync(
          fail,
          '',
        )
      }

      await refresh.click()
      await until({
        what: 'held account usage read',
        check: () => existsSync(entered),
      })

      try {
        expect(await refresh.getAttribute('aria-busy')).toBe('true')
        expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).not.toBe('none')
        await page.emulateMedia({ reducedMotion: 'reduce' })
        expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
      } finally {
        rmSync(
          hold,
          { force: true },
        )
      }

      await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false')
      expect(await refresh.locator('svg').evaluate(icon => getComputedStyle(icon).animationName)).toBe('none')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      rmSync(
        fail,
        { force: true },
      )
    }
  },
)

test(
  'a task title changed while an upgrade restarts the server is saved before the page loads the new build',
  async () => {
    const titan = await othrys.titan()
    const { id } = (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--reason',
        'saved by the owner',
        '--title',
        'Paint the fence',
        '--brief',
        'Use the green paint.',
      ],
    })).card as { id: string }
    // On a slow line the page knows of the new build before its Titan is ready to take edits.
    const greeted = Promise.withResolvers<void>()
    const held: (() => void)[] = []
    let slow = false
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            server.onMessage(message => {
              if (slow && String(message).includes('"type":"latest"')) {
                held.push(() => socket.send(message))

                return
              }

              socket.send(message)

              if (slow && String(message).includes('"type":"hello"')) {
                greeted.resolve()
              }
            })
          },
        )
      },
    })
    const card = page.locator(`[data-titan-workspace][data-active=true] [data-task="${id}"]`)
    await card.locator('.card-open').click()
    await page.locator(`[data-floating-card="${id}"]`).waitFor()
    const outdated = await outdatePage({ page })
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        await page.getByText('Connection lost. Reconnecting automatically.').first()
          .waitFor()
        await card.locator('.card-open').click()
        await card.getByRole(
          'textbox',
          {
            name: 'Task title',
            exact: true,
          },
        ).fill('Paint the fence green')
        await card.locator('.card-state').click()
        slow = true
      },
    })
    await greeted.promise
    await nextFrames({
      page,
      count: 60,
    })
    expect(await outdated.stillOpen()).toBe(true)
    slow = false

    for (const send of held) {
      send()
    }

    await outdated.newBuildLoaded()
    expect((await titan.task({ key: id })).title).toBe('Paint the fence green')
  },
)

test(
  'text typed into an open document while an upgrade restarts the server reaches its file before the page loads the new build',
  async () => {
    const titan = await othrys.titan()
    const path = join(
      othrysHome(),
      'documents/upgrade/errands.md',
    )
    mkdirSync(
      dirname(path),
      { recursive: true },
    )
    writeFileSync(
      path,
      '# Errands of the day\n\nBuy bread.\n',
    )
    othrys.claude.plan({
      titan: titan.id,
      text: 'Where are the errands?',
      reply: 'In documents/upgrade/errands.md',
    })
    await titan.chat({ text: 'Where are the errands?' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`).getByRole(
      'button',
      { name: 'Errands of the day' },
    )
      .click()
    const document = page.getByRole(
      'dialog',
      { name: 'Errands of the day' },
    )
    await document.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const text = document.getByRole(
      'textbox',
      { name: 'Errands of the day text' },
    )
    await expect.poll(() => text.inputValue()).toContain('Buy bread.')
    const outdated = await outdatePage({ page })
    const typed = '# Errands of the day\n\nBuy bread and milk.\n'
    await othrys.restart({
      restored: titan,
      whileStopped: async () => {
        await page.getByText('Connection lost. Reconnecting automatically.').first()
          .waitFor()
        await text.fill(typed)
        await text.blur()
      },
    })
    await outdated.newBuildLoaded()
    expect(readFileSync(
      path,
      'utf8',
    )).toBe(typed)
  },
)

test(
  'the page loads the new build only once a name being typed and unsaved settings.json text are saved',
  async () => {
    const setSize = ({ size }: { size: number }) => editSettings({
      change: ({ document }) => {
        document.global.fontSize = size
      },
    })
    const { fontSize } = savedSettings().global
    setSize({ size: 14 })
    onTestFinished(() => setSize({ size: fontSize }))
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.locator('nav[aria-label="Titan navigation"] [aria-current="page"]').click({ button: 'right' })
    await page.getByRole('menuitem').filter({ hasText: 'Rename' })
      .click()
    const name = page.getByLabel('Titan name')
    const naming = await outdatePage({ page })
    await othrys.restart({
      restored: titan,
      whileStopped: () => name.fill('Harbour'),
    })
    await naming.reconnected
    await name.press('Enter')
    await naming.newBuildLoaded()
    await page.locator('nav[aria-label="Titan navigation"] [aria-current="page"][aria-label^="Harbour"]').waitFor()

    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/appearance/`)
    await page.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    const settings = page.getByRole(
      'textbox',
      { name: 'settings.json text' },
    )
    await until({
      what: 'the settings to be in the field',
      check: async () => (await settings.inputValue()).includes('"fontSize": 14'),
    })
    const typing = await outdatePage({ page })
    await settings.fill((await settings.inputValue()).replace(
      '"fontSize": 14',
      '"fontSize": 16',
    ))
    await othrys.restart({ restored: titan })
    await typing.reconnected
    await page.getByRole(
      'button',
      { name: 'Load now' },
    ).waitFor()
    process.stderr.write(`PICTURE settings ${(await page.screenshot()).toString('base64')} END\n`)
    await page.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    await page.getByRole(
      'button',
      {
        name: 'Save',
        exact: true,
      },
    ).click()
    await typing.newBuildLoaded()
    expect(savedSettings().global.fontSize).toBe(16)
  },
)

test(
  'a cursor left in a name shows that a newer version is ready, in the open window too, and a press loads it at once',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.getByRole(
      'button',
      { name: 'Usage' },
    ).click()
    const usage = page.getByRole(
      'dialog',
      { name: 'Usage' },
    )
    await usage.getByRole(
      'button',
      { name: /^Edit claude/ },
    ).first()
      .click()
    await usage.getByLabel('Account name').fill('Half a na')
    const outdated = await outdatePage({ page })
    await othrys.restart({ restored: titan })
    await outdated.reconnected
    const load = usage.getByRole(
      'button',
      { name: 'Load now' },
    )
    await load.waitFor()
    process.stderr.write(`PICTURE usage ${(await page.screenshot()).toString('base64')} END\n`)
    await page.setViewportSize({
      width: 390,
      height: 844,
    })
    process.stderr.write(`PICTURE phone ${(await page.screenshot()).toString('base64')} END\n`)
    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    expect(await outdated.stillOpen()).toBe(true)
    await load.click()
    await outdated.newBuildLoaded()
  },
)

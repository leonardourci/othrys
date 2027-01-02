// Runs for: apps/web/src/app, apps/web/src/shared/ui, apps/web/src/titan
// Holds: disposable synthetic navigation interaction media, never shipping test coverage.
import { mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { withWriter } from '#store/writer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

const stage = 'before'
let othrys: Othrys
let titan: Titan

beforeAll(async () => {
  othrys = await startOthrys()
  titan = await othrys.titan()
  await titan.owner({
    args: [
      'titan',
      'set',
      '--name',
      'Synthetic review',
    ],
  })
  await titan.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      'preview',
      '--title',
      'Synthetic navigation preview',
    ],
  })
  const task = await titan.task({ key: 'preview' })
  await withWriter({
    titanId: titan.id,
    fn: ({ writer }) => writer.append({
      event: {
        v: 1,
        id: crypto.randomUUID(),
        seq: writer.state.seq + 1,
        at: '2027-01-02T00:00:00Z',
        actor: 'owner',
        cardId: task.id,
        type: 'task.edited',
        data: {
          key: task.key,
          tags: ['Synthetic'],
        },
        labelColors: [
          {
            label: 'Synthetic',
            color: 'blue',
          },
          {
            label: 'navigation-demo',
            color: 'blue',
          },
        ],
      },
    }),
  })
  const folder = titan.folder({ name: 'navigation-demo' })
  await titan.owner({
    args: [
      'project',
      'add',
      folder,
    ],
  })
  await titan.owner({
    args: [
      'push',
      '--key',
      'preview',
      '--file',
      '-',
    ],
    input: JSON.stringify({ project: 'navigation-demo' }),
  })

  for (let index = 0; index < 40; index++) {
    const other = await othrys.titan()
    await other.owner({
      args: [
        'titan',
        'set',
        '--name',
        `Example Titan ${index + 1}`,
      ],
    })
  }
})

for (const theme of [
  'light',
  'dark',
]) {
  for (const viewport of [
    {
      width: 390,
      height: 844,
    },
    {
      width: 1440,
      height: 900,
    },
  ]) {
    test(
      `capture ${stage} navigation at ${viewport.width} in ${theme}`,
      async () => {
        editSettings({
          change: ({ document }) => {
            document.global.theme = theme
          },
        })
        const pictures = join(
          othrysHome(),
          'screenshots',
        )
        mkdirSync(
          pictures,
          { recursive: true },
        )
        const prefix = `navigation-${stage}-${viewport.width}-${theme}`
        const page = await openTitan({
          port: othrys.port(),
          titanId: titan.id,
          engine: 'chromium',
          viewport,
          touch: viewport.width === 390,
          recordVideo: {
            dir: pictures,
            size: viewport,
          },
        })
        await until({
          what: 'the requested capture theme',
          check: async () => await page.locator('html').getAttribute('data-theme') === theme,
        })
        await page.evaluate(() => document.fonts.ready)
        const header = page.locator('header[aria-label="Othrys navigation"]')
        const trigger = header.getByRole(
          'button',
          { name: 'open navigation' },
        )
        const sheet = page.getByRole(
          'dialog',
          {
            name: 'Navigation',
            exact: true,
          },
        )
        const settings = header.getByRole(
          'button',
          {
            name: 'Settings',
            exact: true,
          },
        )

        const capture = async ({ name }: { name: string }) => {
          await nextFrames({
            page,
            count: 24,
          })
          await page.screenshot({
            path: join(
              pictures,
              `${prefix}-${name}.png`,
            ),
          })
        }

        const activate = async () => {
          if (viewport.width === 390) {
            await trigger.tap()
          } else {
            await trigger.click()
          }
        }

        const open = async () => {
          if (!await sheet.isVisible()) {
            await activate()
            await sheet.waitFor()
          }
        }

        const dismiss = async () => {
          await page.keyboard.press('Escape')
          await sheet.waitFor({ state: 'hidden' })
        }

        await open()
        await sheet.getByRole(
          'button',
          { name: /^navigation-demo/ },
        ).click()
        await page.locator('.card').filter({ hasText: 'Synthetic navigation preview' })
          .scrollIntoViewIfNeeded()
        await capture({ name: 'initial' })
        await open()
        await capture({ name: 'opened' })
        await activate()
        await capture({ name: 'second-press' })
        await dismiss()
        await trigger.focus()
        await page.keyboard.press('Enter')
        await capture({ name: 'enter-open' })
        await trigger.focus()
        await page.keyboard.press('Enter')
        await capture({ name: 'enter-repeat' })
        await dismiss()
        await trigger.focus()
        await page.keyboard.press('Space')
        await capture({ name: 'space-open' })
        await trigger.focus()
        await page.keyboard.press('Space')
        await capture({ name: 'space-repeat' })
        await dismiss()
        await open()
        await trigger.focus()
        await page.keyboard.press('Escape')
        await capture({ name: 'escape-focus' })
        await open()
        const box = await sheet.boundingBox()

        if (!box) {
          throw new Error('The capture sheet must be visible')
        }

        await page.mouse.move(
          viewport.width / 2,
          box.y + 20,
        )
        await page.mouse.down()
        await page.mouse.move(
          viewport.width - 10,
          60,
          { steps: 10 },
        )
        await page.mouse.up()
        await capture({ name: 'cross-edge-drag' })
        await open()
        const reverse = await sheet.boundingBox()

        if (!reverse) {
          throw new Error('The reverse drag capture needs its sheet')
        }

        await page.mouse.move(
          viewport.width - 10,
          60,
        )
        await page.mouse.down()
        await page.mouse.move(
          viewport.width / 2,
          reverse.y + 20,
          { steps: 10 },
        )
        await page.mouse.up()
        await capture({ name: 'reverse-cross-edge-drag' })
        await dismiss()
        await open()
        const target = await settings.boundingBox()

        if (!target) {
          throw new Error('The Settings control must be visible')
        }

        if (viewport.width === 390) {
          await page.touchscreen.tap(
            target.x + target.width / 2,
            target.y + target.height / 2,
          )
        } else {
          await page.mouse.click(
            target.x + target.width / 2,
            target.y + target.height / 2,
          )
        }

        await capture({ name: 'backdrop-press' })
        const closeSettings = header.getByRole(
          'button',
          {
            name: 'Close Settings',
            exact: true,
          },
        )

        if (await closeSettings.isVisible()) {
          await closeSettings.click()
        }

        await dismiss()
        await open()
        await trigger.focus()
        await settings.focus()
        await capture({ name: 'outside-focus' })
        await dismiss()
        const badge = header.getByRole(
          'button',
          { name: /more Titans/ },
        )
        await open()
        await badge.click()
        await capture({ name: 'cross-opener' })
        await dismiss()
        await badge.click()
        await sheet.waitFor()
        await page.keyboard.press('Escape')
        await capture({ name: 'badge-escape' })

        if (viewport.width === 390) {
          await settings.click()
          await page.getByRole(
            'navigation',
            { name: 'Settings sections' },
          ).waitFor()
          const settingsOpener = header.getByRole(
            'button',
            {
              name: 'Open navigation',
              exact: true,
            },
          )
          await settingsOpener.click()
          await capture({ name: 'settings-open' })
          await settingsOpener.click()
          await capture({ name: 'settings-repeat' })
          await dismiss()
          await header.getByRole(
            'button',
            {
              name: 'Close Settings',
              exact: true,
            },
          ).click()
        }

        const video = page.video()
        await page.context().close()

        if (video) {
          renameSync(
            await video.path(),
            join(
              pictures,
              `${prefix}.webm`,
            ),
          )
        }
      },
    )
  }
}

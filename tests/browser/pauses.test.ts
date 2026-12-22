import { beforeAll, expect, test } from 'vitest'
import { loadTitan } from '#core/store.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let app: Othrys
beforeAll(async () => {
  app = await startOthrys()
})

for (const width of [
  1440,
  390,
]) {
  test(
    `Titan Stop everything remains available while idle and paused at width ${width}`,
    async () => {
      const titan = await app.titan()
      const page = await openTitan({
        port: app.port(),
        titanId: titan.id,
        viewport: {
          width,
          height: 900,
        },
        touch: width === 390,
        reducedMotion: true,
      })
      const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
      const stop = chat.getByRole(
        'button',
        {
          name: 'Stop everything',
          exact: true,
        },
      )
      await stop.waitFor({ state: 'visible' })
      await stop.click()
      await until({
        what: 'Titan pause to be saved',
        check: () => Boolean(loadTitan({ titanId: titan.id }).state.pause),
      })
      const resume = chat.getByRole(
        'button',
        {
          name: 'Resume',
          exact: true,
        },
      )
      await resume.waitFor({ state: 'visible' })
      await chat.locator('[data-placeholder="Message Titan to resume work"]').waitFor({ state: 'visible' })
      await resume.click()
      await until({
        what: 'Titan pause to clear',
        check: () => !loadTitan({ titanId: titan.id }).state.pause,
      })
      await stop.first().waitFor({ state: 'visible' })
      expect(await chat.getByRole(
        'button',
        {
          name: 'Resume',
          exact: true,
        },
      ).count()).toBe(0)
    },
  )
}

test(
  'a paused project explains why its card waits and Resume clears the shared scope',
  async () => {
    const titan = await app.titan()
    const folder = titan.folder({ name: 'Controls' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'waiting',
        '--title',
        'Waiting card',
        '--project',
        folder,
      ],
    })
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const column = page.locator('[data-column="Controls"]')
    const pause = column.locator('.project-column-heading').getByRole(
      'button',
      {
        name: 'Pause',
        exact: true,
      },
    )
    await pause.click()
    await until({
      what: 'project pause to be saved',
      check: () => Boolean(loadTitan({ titanId: titan.id }).state.projectPauses?.Controls),
    })
    const card = page.locator(`[data-task="${created.card.id}"]`)
    await card.getByText(
      'Waiting · Controls is paused',
      { exact: true },
    ).waitFor()
    await column.locator('.project-column-heading').getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    )
      .click()
    await until({
      what: 'project pause to clear',
      check: () => !loadTitan({ titanId: titan.id }).state.projectPauses?.Controls,
    })
    expect(await card.getByText(
      'Waiting · Controls is paused',
      { exact: true },
    ).count()).toBe(0)
  },
)

test(
  'a grouped column pauses the remaining projects and resumes all of them',
  async () => {
    const titan = await app.titan()
    const first = titan.folder({ name: 'MixedOne' })
    const second = titan.folder({ name: 'MixedTwo' })
    await titan.owner({
      args: [
        'project',
        'add',
        first,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        second,
      ],
    })
    const grouped = await titan.owner({
      args: [
        'project',
        'group',
        'Mixed',
        first,
        second,
      ],
    })
    await titan.owner({
      args: [
        'pause',
        '--project',
        'MixedOne',
      ],
    })
    const saved = loadTitan({ titanId: titan.id }).state.projectPauses?.MixedOne
    const page = await openTitan({
      port: app.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const header = page.locator(`[data-column="${grouped.project.id}"] .project-column-heading`)
    const pause = header.getByRole(
      'button',
      {
        name: 'Pause',
        exact: true,
      },
    )
    await pause.hover()
    await page.getByText(
      'Already paused: MixedOne',
      { exact: true },
    ).waitFor({ state: 'visible' })
    await pause.click()
    await until({
      what: 'both projects to pause',
      check: () => Boolean(loadTitan({ titanId: titan.id }).state.projectPauses?.MixedTwo),
    })
    expect(loadTitan({ titanId: titan.id }).state.projectPauses?.MixedOne).toEqual(saved)
    await header.getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    ).click()
    await until({
      what: 'both project pauses to clear',
      check: () => {
        const state = loadTitan({ titanId: titan.id }).state

        return !state.projectPauses?.MixedOne && !state.projectPauses?.MixedTwo
      },
    })
    await pause.waitFor({ state: 'visible' })
  },
)

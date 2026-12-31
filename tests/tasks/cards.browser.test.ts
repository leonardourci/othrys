// Runs for: apps/server/tasks, apps/web/src/accounts, apps/web/src/pauses, apps/web/src/projects, apps/web/src/tasks
// Holds: hidden and aged-out cards have no board list or restore control and CLI unhide returns a card, every project row and card on screen stays drawn while the rows scroll at desktop and phone widths with nothing scrolling sideways, project requests open and reveal their row, Activity loads and retains all update rows and receives live changes, starting its worker keeps one stored card and the same DOM node, a description over the limit cannot be saved in the form or the editor, the form of a grouped column remembers the repository of its last task, a folded Titan and a closed project row keep showing what waits and what runs, the border between the chat and the rows drags both ways from any height, stops where a card still fits, keeps its width through a reload, gives way in a narrower window and returns to the default on a double click, and a hint on a button inside an open card stays while the pointer moves across the button. A card with more than ten links shows a search field above them once all are open.
import { loadTitan } from '#store/store.ts'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_BRIEF_LENGTH } from '#tasks/model.ts'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
import { nextFrames, openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { nameAtFrontOfBar } from '../setup/browser/titans.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings, savedSettings } from '../setup/settings-file.ts'
import { git } from '../setup/upgrade.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { outputTokens, queueTranscript } from '../setup/transcripts.ts'
import { workerLine } from '../setup/worker-log.ts'

const COLUMN_TASKS = 61
const LONG_DESCRIPTION_LINES = 30
const PHONE = {
  width: 390,
  height: 844,
}
const KEYBOARD_OPEN = {
  width: 390,
  height: 500,
}

const taskLog = ({ task }: { task: string }) => readFileSync(
  join(
    taskFolder({ task }),
    'task.log',
  ),
  'utf8',
).trim()
  .split('\n')
  .flatMap(line => (JSON.parse(line) as {
    event?: {
      type: string
      actor: string
    }
  }).event ?? [])
const PROJECTS = 8
const HISTORY_EDITS = 65
const REVEAL_PROJECTS = 4
const REVEAL_FRAMES = 120

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
// KEEP: The page draws every Titan of the server, so those of earlier tests must be gone.
beforeEach(() => othrys.restart())

async function addRevealProjects({ titan }: { titan: Titan }) {
  const projects: string[] = []

  for (let index = 0; index < REVEAL_PROJECTS; index++) {
    const folder = titan.folder({ name: `Reveal-${index}` })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    projects.push(folder)
  }

  return projects
}

async function newTaskForm({
  page,
  titan,
  column,
}: {
  page: Page
  titan: Titan
  column: string
}) {
  const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
  await workspace.getByRole(
    'button',
    {
      name: `New task in ${column}`,
      exact: true,
    },
  ).click()
  const form = workspace.locator('.task-create')
  await form.waitFor()

  return form
}

test(
  'a closed card wraps a title of up to four lines without cutting it and shows no project badge',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'Workshop' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const title = 'Keep the task title readable, also ThisUnbrokenTaskTitleThatIsWiderThanTheEntireProjectColumn'
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'full-title',
        '--title',
        title,
        '--project',
        project,
      ],
    })
    const task = await titan.task({ key: 'full-title' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const card = page.locator(`[data-task="${task.id}"]`)
    const heading = card.getByRole(
      'button',
      {
        name: title,
        exact: true,
      },
    )
    await heading.waitFor()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    for (const width of [
      1440,
      390,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })
      await card.scrollIntoViewIfNeeded()

      const layout = await heading.evaluate(element => {
        const style = getComputedStyle(element)

        return {
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(style.lineHeight),
          fits: element.scrollWidth <= element.clientWidth
              && element.scrollHeight <= element.clientHeight,
        }
      })
      expect.soft(layout.height).toBeGreaterThan(layout.lineHeight)
      expect.soft(layout.fits).toBe(true)
      expect.soft(await card.getByText(
        'Workshop',
        { exact: true },
      ).count()).toBe(0)
    }
  },
)

test(
  'a pending project reveal resumes when its row arrives',
  async () => {
    const titan = await othrys.titan()
    await addRevealProjects({ titan })
    const arriving = titan.folder({ name: 'Arriving project' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await until({
      what: 'the initial project rows',
      check: async () => await workspace.locator('[data-column]').count() === REVEAL_PROJECTS + 1,
    })
    await workspace.evaluate(
      async (
        element,
        detail,
      ) => {
        element.closest<HTMLElement>('.workspace-axis')!.scrollLeft = 0
        dispatchEvent(new CustomEvent(
          'othrys:workspace-target',
          { detail },
        ))
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      },
      {
        titan: titan.id,
        path: arriving,
      },
    )
    await titan.owner({
      args: [
        'project',
        'add',
        arriving,
      ],
    })
    const column = workspace.locator(`[data-column="${columnOf({ path: arriving })}"]`)
    await column.waitFor()
    await until({
      what: 'the arriving project to reveal itself',
      check: () => column.evaluate(element => {
        const bounds = element.getBoundingClientRect()

        const across = bounds.left >= 0 && bounds.right <= innerWidth
        const down = bounds.top >= 0 && bounds.top < innerHeight

        return across && down && element.dataset.open === 'true'
      }),
    })
  },
)

test(
  'an inactive Titan cannot finish a project reveal over the selected Titan',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()

    await nameAtFrontOfBar({
      titan,
      name: 'Rhea',
    })
    await nameAtFrontOfBar({
      titan: other,
      name: 'Tethys',
    })
    const projects = await addRevealProjects({ titan })
    const project = projects.at(-1)!
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const column = workspace.locator(`[data-column="${columnOf({ path: project })}"]`)
    await column.waitFor()
    await page.locator(`[data-titan-workspace="${other.id}"]`).waitFor()
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({
          workspace: {
            foldedProjects: { [columnOf({ path: project })!]: true },
          },
        }),
      ],
    })
    await until({
      what: 'the project row to close',
      check: () => column.evaluate(element => element.dataset.open === 'false'),
    })
    const switched = await column.evaluate(
      async (
        element,
        detail,
      ) => {
        const destination = document.querySelector<HTMLElement>(
          `[data-titan-workspace="${CSS.escape(detail.other)}"]`,
        )!
        const chip = document.querySelector<HTMLButtonElement>(
          'nav[aria-label="Titan navigation"] button[aria-label="Tethys"]',
        )!
        dispatchEvent(new CustomEvent(
          'othrys:workspace-target',
          {
            detail: {
              titan: detail.titan,
              path: detail.project,
            },
          },
        ))
        let selected = false
        let seen = false
        let settled = 0
        const missing: number[] = []

        for (let frame = 0; frame < detail.frames; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

          if (!selected && element.dataset.open === 'true') {
            chip.click()
            selected = true
          }

          if (!selected || destination.dataset.active !== 'true') {
            continue
          }

          const bounds = destination.getBoundingClientRect()
          const visible = bounds.left >= -1 && bounds.right <= innerWidth + 1

          if (visible) {
            seen = true
            settled++
          }

          if (seen && !visible) {
            missing.push(bounds.left)
          }

          if (settled >= 30) {
            break
          }
        }

        return {
          selected,
          seen,
          settled,
          missing,
          active: destination.dataset.active,
        }
      },
      {
        titan: titan.id,
        project,
        other: other.id,
        frames: REVEAL_FRAMES,
      },
    )
    expect(switched.selected).toBe(true)
    expect(switched.active).toBe('true')
    expect(switched.seen).toBe(true)
    expect(switched.settled).toBeGreaterThanOrEqual(10)
    expect(switched.missing).toEqual([])
  },
)

test(
  'every row and card on screen stays drawn while the project rows scroll, on a phone too, nothing scrolls sideways, and a reveal opens a closed row in view',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'apply',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: Array.from(
          { length: COLUMN_TASKS },
          (
            _,
            index,
          ) => ({
            op: 'task.create',
            key: `scroll-${index}`,
            title: `Scroll task ${index}`,
          }),
        ),
      }),
    })

    const projectPaths: string[] = []

    for (let project = 0; project < PROJECTS; project++) {
      const folder = titan.folder({ name: `Project-${project}` })
      projectPaths.push(folder)
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          `project-${project}`,
          '--title',
          `Project task ${project}`,
          '--project',
          folder,
        ],
      })
    }

    const referenced = await titan.task({ key: 'project-6' })
    const referring = await titan.task({ key: 'project-7' })
    await titan.owner({
      args: [
        'task',
        'brief',
        referring.id,
        '--brief',
        `Open [@Project task 6](othrys-task:${referenced.id})`,
      ],
    })

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const list = workspace.locator('.project-rows')
    await list.getByRole(
      'button',
      {
        name: 'Scroll task 0',
        exact: true,
      },
    ).waitFor()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    for (const width of [
      1440,
      390,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })
      const scrolled = await list.evaluate(async list => {
        const missing = new Set<string>()
        list.scrollIntoView({
          inline: 'start',
          behavior: 'instant',
        })
        await new Promise(requestAnimationFrame)
        const screen = list.getBoundingClientRect()
        const step = list.clientHeight / 2
        const rows = list.querySelectorAll<HTMLElement>('[data-column], [data-task]')

        for (let top = 0; top < list.scrollHeight; top += step) {
          list.scrollTo({
            top,
            behavior: 'instant',
          })
          await new Promise(requestAnimationFrame)

          for (const element of rows) {
            const box = element.getBoundingClientRect()
            const own = element.parentElement!.closest('.project-list')?.getBoundingClientRect()
              ?? screen
            const from = Math.max(
              box.top,
              own.top,
              screen.top,
              0,
            )
            const to = Math.min(
              box.bottom,
              own.bottom,
              screen.bottom,
              innerHeight,
            )
            const drawn = document.elementsFromPoint(
              box.left + box.width / 2,
              (from + to) / 2,
            )

            if (to - from >= 4 && !drawn.some(node => element.contains(node))) {
              missing.add(element.dataset.task ?? element.dataset.column!)
            }
          }
        }

        return {
          missing: [...missing],
          rows: rows.length,
          scrolls: list.scrollHeight > list.clientHeight,
          sideways: list.scrollWidth - list.clientWidth,
        }
      })
      expect(scrolled).toEqual({
        missing: [],
        rows: PROJECTS + 1 + COLUMN_TASKS + PROJECTS,
        scrolls: true,
        sideways: 0,
      })
    }

    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    const finalRow = workspace.locator('[data-column]').last()
    const inView = () => finalRow.evaluate(element => {
      const box = element.getBoundingClientRect()
      const list = element.closest<HTMLElement>('.project-rows')!.getBoundingClientRect()

      const across = box.left >= 0 && box.right <= innerWidth

      return across && box.top >= list.top - 1 && box.top < list.bottom
    })

    const revealFinalProject = async () => {
      await page.locator('.oracle-trigger').click()
      await page.getByRole(
        'combobox',
        { name: 'Oracle' },
      ).fill('Project-7')
      await page.getByRole(
        'option',
        { name: /^Project-7/ },
      ).click()
    }

    await revealFinalProject()
    await until({
      what: 'the requested project to be in view',
      check: inView,
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({
          workspace: {
            collapsed: true,
            foldedProjects: { [columnOf({ path: projectPaths[7]! })!]: true },
          },
        }),
      ],
    })
    await workspace.locator('.project-rows').waitFor({ state: 'detached' })
    await revealFinalProject()
    await until({
      what: 'the closed final project to open in view',
      check: async () => await finalRow.isVisible() && await inView()
        && await finalRow.locator('[data-column-heading]').getAttribute('aria-expanded') === 'true',
    })
    const sourceCard = workspace.locator(`[data-task="${referring.id}"]`)
    await sourceCard.getByRole(
      'button',
      {
        name: 'Project task 7',
        exact: true,
      },
    ).click()
    await sourceCard.getByRole(
      'button',
      { name: /^Open task Project task 6;/ },
    ).click()
    const requested = workspace.locator(`[data-task="${referenced.id}"]`)
    await until({
      what: 'the referenced task to receive focus',
      check: () => requested.evaluate(element => element.contains(document.activeElement)),
    })
    const hiddenFrames = await requested.evaluate(async element => {
      const hidden: number[] = []

      for (let frame = 0; frame < 10; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const bounds = element.getBoundingClientRect()

        const across = bounds.left >= 0 && bounds.right <= innerWidth
        const down = bounds.top >= 0 && bounds.bottom <= innerHeight

        if (!across || !down) {
          hidden.push(bounds.top)
        }
      }

      return hidden
    })
    expect(hiddenFrames).toEqual([])
  },
)

test(
  'Activity opens on the newest updates, loads older ones when scrolled to them, and keeps its rows through changes',
  async () => {
    const titan = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'history',
        '--title',
        'Persistent history',
      ],
    })
    const applyHistory = ({ label }: { label: string }) => titan.owner({
      args: [
        'apply',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: Array.from(
          { length: HISTORY_EDITS },
          (
            _,
            index,
          ) => ({
            op: 'task.brief',
            task: 'history',
            brief: `${label} ${index}`,
          }),
        ),
      }),
    })
    await applyHistory({ label: 'Initial history' })
    await applyHistory({ label: 'Recent history' })
    let refuseOlder = true
    let failOlder: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))
              const older = sent.name === 'task' && sent.args?.[0] === 'updates'
              && sent.args.includes('--before')

              if (older && refuseOlder) {
                refuseOlder = false
                failOlder = () => socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'UPDATES_UNAVAILABLE',
                  error: 'The updates are unavailable',
                }))

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    await page.getByRole(
      'button',
      {
        name: 'Persistent history',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'tab',
      {
        name: 'Activity',
        exact: true,
      },
    ).click()
    const updates = page.locator(`[data-task="${card.id}"] .update-row`)
    const region = page.getByRole(
      'region',
      {
        name: 'Task activity',
        exact: true,
      },
    )

    const failPendingRead = async () => {
      const fail = await until({
        what: 'the older-page response to be pending',
        check: () => failOlder,
      })
      await expect.poll(() => region.getAttribute('aria-busy')).toBe('true')
      await region.getByRole('status').waitFor()
      failOlder = undefined
      fail()
    }

    const panel = page.locator(`[data-task="${card.id}"] [role="tabpanel"]:visible`)
    const scrollToOldest = () => panel.evaluate(element => element.scrollTo({
      top: element.scrollHeight,
      behavior: 'instant',
    }))
    await until({
      what: 'the newest page',
      check: async () => await updates.count() === 50 && await region.getAttribute('aria-busy') === 'false',
    })
    expect(failOlder).toBeUndefined()
    await scrollToOldest()
    await failPendingRead()
    await region.getByRole('alert').waitFor()
    expect(await region.getAttribute('aria-busy')).toBe('false')
    expect(await updates.count()).toBe(50)
    const beforeRetry = await updates.elementHandles()
    await region.getByRole(
      'button',
      {
        name: 'Try again',
        exact: true,
      },
    ).click()
    await until({
      what: 'the older page after retry without scrolling back to it',
      check: async () => await updates.count() >= 100,
    })
    await until({
      what: 'every older update, one page per scroll to the end',
      check: async () => {
        await scrollToOldest()

        return await updates.count() === 131
      },
    })
    expect(await page.evaluate(
      nodes => nodes.every(node => node.isConnected),
      beforeRetry,
    )).toBe(true)
    const originals = await updates.elementHandles()
    const retained = await page.locator(`[data-task="${card.id}"] [role="tabpanel"]:visible`).evaluate(async element => {
      const rows = [...element.querySelectorAll('.update-row')]
      const removed: Node[] = []
      const observer = new MutationObserver(records => {
        for (const record of records) {
          removed.push(...record.removedNodes)
        }
      })
      observer.observe(
        element,
        {
          subtree: true,
          childList: true,
        },
      )

      element.scrollTo({
        top: element.scrollHeight,
        behavior: 'instant',
      })
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const bottom = element.scrollTop
      element.scrollTo({
        top: 0,
        behavior: 'instant',
      })
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      observer.disconnect()

      return {
        retained: rows.every(row => row.isConnected)
          && !rows.some(row => removed.some(node => node.contains(row))),
        bottom,
        top: element.scrollTop,
      }
    })
    expect(retained.retained).toBe(true)
    expect(retained.bottom).toBeGreaterThan(0)
    expect(retained.top).toBe(0)
    await titan.owner({
      args: [
        'task',
        'brief',
        'history',
        '--brief',
        'History updated live',
      ],
    })
    await until({
      what: 'the live update',
      check: async () => await updates.count() === 132,
    })
    refuseOlder = true
    await applyHistory({ label: 'Live burst' })
    await failPendingRead()
    await region.getByRole('alert').waitFor()
    expect(await updates.count()).toBe(132)
    await region.getByRole(
      'button',
      {
        name: 'Try again',
        exact: true,
      },
    ).click()
    await until({
      what: 'every burst update without replacing history',
      check: async () => await updates.count() === 197
        && await region.getAttribute('aria-busy') === 'false',
    })
    const updateIds = await region.evaluate(element => [...element.querySelectorAll('.update-row')]
      .map(row => row.getAttribute('data-update')))
    expect(updateIds).not.toContain(null)
    expect(new Set(updateIds).size).toBe(197)
    expect(await page.evaluate(
      nodes => nodes.every(node => node.isConnected),
      originals,
    )).toBe(true)
  },
)

test(
  'starting a task attaches its worker without creating a second card',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'single-task' })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'One task, one card',
        '--folder',
        folder,
      ],
    })
    const task = created.card.id as string
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const cards = page.locator('[data-task]').filter({ hasText: 'One task, one card' })
    await cards.waitFor()
    await titan.owner({
      args: [
        'task',
        'start',
        task,
        '--harness',
        'codex',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker first turn',
      check: () => worker.answered > 0,
    })
    await page.locator(`[data-task="${task}"] .card-agent[aria-label="Codex"]`).waitFor()
    expect(await cards.count()).toBe(1)
  },
)

test(
  'command notices remain visible after reload and clear after a clean write',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'notice-card',
        '--title',
        'Command notices',
      ],
    })
    const task = (await titan.task({ key: 'notice-card' })).id
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const taskCard = page.locator(`[data-task="${task}"]`)
    await taskCard.locator('.card-open').click()
    const changed = await titan.owner({
      args: [
        'task',
        'tools',
        task,
        '--grant',
        'browser',
        '--actor',
        `worker:${task}`,
      ],
    })
    expect(changed.notices).toBeDefined()
    const notice = 'Tools changed by a worker'
    await taskCard.getByText(
      notice,
      { exact: false },
    ).waitFor()
    await page.reload()
    await page.locator(`[data-task="${task}"]`).getByText(
      notice,
      { exact: false },
    )
      .waitFor()
    await titan.owner({
      args: [
        'apply',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: [
          {
            op: 'task.brief',
            task,
            brief: 'Updated instructions',
          },
        ],
      }),
    })
    await page.locator(`[data-task="${task}"]`).getByText(
      notice,
      { exact: false },
    )
      .waitFor({ state: 'detached' })
  },
)

test(
  'the wheel scrolls the list of a card after a floating task closes, also over the buttons of a card, and the rows where the list has nothing to scroll',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'apply',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        version: 1,
        changes: Array.from(
          { length: COLUMN_TASKS },
          (
            _,
            index,
          ) => ({
            op: 'task.create',
            key: `wheel-${index}`,
            title: `Wheel task ${index}`,
          }),
        ),
      }),
    })
    const folder = titan.folder({ name: 'short' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'The only one here',
        '--project',
        folder,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = page.locator(`[data-titan-workspace="${titan.id}"] [data-column] .card`).first()
    await card.locator('.card-open').click()
    const floatingCard = page.locator('[data-floating-card]')
    await floatingCard.waitFor()
    const scrollBeforeWheel = await card.evaluate(element =>
      element.closest<HTMLElement>('.project-list')!.scrollTop)
    await floatingCard.getByRole(
      'button',
      {
        name: 'Close',
        exact: true,
      },
    ).click()
    await floatingCard.waitFor({ state: 'detached' })
    const shown = await card.boundingBox()

    if (!shown) {
      throw new Error('The closed card is hidden')
    }

    await page.mouse.move(
      shown.x + shown.width / 2,
      shown.y + shown.height / 2,
    )
    await page.mouse.wheel(
      0,
      40,
    )
    await until({
      what: 'the wheel to scroll the list',
      check: async () => await card.evaluate(element =>
        element.closest<HTMLElement>('.project-list')!.scrollTop) > scrollBeforeWheel + 10,
    })

    const visible = page.locator(`[data-titan-workspace="${titan.id}"] [data-column] .card`).nth(6)
    await visible.hover()
    await visible.getByRole(
      'button',
      {
        name: 'Hide',
        exact: true,
      },
    ).hover()
    const scrollBeforeButton = await card.evaluate(element =>
      element.closest<HTMLElement>('.project-list')!.scrollTop)
    await page.mouse.wheel(
      0,
      40,
    )
    await expect.poll(() => card.evaluate(element =>
      element.closest<HTMLElement>('.project-list')!.scrollTop)).toBeGreaterThan(scrollBeforeButton + 10)

    await page.setViewportSize({
      width: 1440,
      height: 560,
    })
    const short = page.locator(`[data-titan-workspace="${titan.id}"] [data-column]`).last()
      .locator('.card')
    await short.scrollIntoViewIfNeeded()
    await short.hover()
    await short.getByRole(
      'button',
      {
        name: 'Hide',
        exact: true,
      },
    ).hover()
    const rowsTop = () => short.evaluate(element => element.closest<HTMLElement>('.project-rows')!.scrollTop)
    const rowsBefore = await rowsTop()
    expect(rowsBefore).toBeGreaterThan(20)
    await page.mouse.wheel(
      0,
      -20,
    )
    await expect.poll(rowsTop).toBeLessThan(rowsBefore)
  },
)

test(
  'a card’s buttons stay reachable past its badge and agent icon, whose tooltips open below them, or beside the card at the bottom of the window',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'reachable' })
    const { id } = await titan.task({ key: 'reachable' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = page.locator(`[data-task="${id}"]`)
    const buttons = card.locator('.card-menu')
    const hide = buttons.getByRole(
      'button',
      {
        name: 'Hide',
        exact: true,
      },
    )
    const tooltips = {
      '.agent-activity': card.locator('.tooltip-anchor:has(.agent-activity)').getByRole('tooltip'),
      '.card-agent': card.getByRole(
        'dialog',
        { name: 'Agent details' },
      ),
    }

    for (const [
      anchor,
      tooltip,
    ] of Object.entries(tooltips)) {
      await card.locator('.card-open').hover()
      await buttons.waitFor()
      await card.locator(anchor).hover()
      await tooltip.waitFor()
      const from = (await card.locator(anchor).boundingBox())!
      expect((await tooltip.boundingBox())!.y).toBeGreaterThanOrEqual(from.y + from.height)
      await hide.hover()
      await tooltip.waitFor({ state: 'detached' })
    }

    const { y } = (await card.boundingBox())!
    await page.setViewportSize({
      width: 1440,
      height: Math.round(y) + 60,
    })
    await card.locator('.card-open').hover()
    await buttons.waitFor()
    await card.locator('.card-agent').hover()
    await tooltips['.card-agent'].waitFor()
    const details = (await tooltips['.card-agent'].boundingBox())!
    const box = (await card.boundingBox())!
    const beside = details.x >= box.x + box.width || details.x + details.width <= box.x
    expect(beside).toBe(true)
    await hide.hover()
  },
)

test(
  'a name pasted over several lines becomes one line of at most 40 characters that never ends in half an emoji, and a chat draft keeps its lines',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const current = page.locator('nav[aria-label="Titan navigation"] [aria-current="page"]')
    await current.click({ button: 'right' })
    await page.getByRole('menuitem').filter({ hasText: 'Rename' })
      .click()
    const field = page.getByLabel('Titan name')
    const longest = 'A'.repeat(40)
    const paste = ({ text }: { text: string }) => field.evaluate(
      (
        element,
        pasted,
      ) => {
        (element as HTMLInputElement).select()
        const clipboardData = new DataTransfer()
        clipboardData.setData(
          'text/plain',
          pasted,
        )
        element.dispatchEvent(new ClipboardEvent(
          'paste',
          {
            bubbles: true,
            cancelable: true,
            clipboardData,
          },
        ))
      },
      text,
    )
    await paste({ text: `${longest.slice(1)}\n🐉` })
    expect(await field.inputValue()).toBe(longest.slice(1))
    await paste({ text: longest.split('').join('\n') })
    expect(await field.inputValue()).toBe(longest)
    await field.press('Enter')
    await page.locator(`nav[aria-label="Titan navigation"] [aria-current="page"][aria-label^="${longest}"]`).waitFor()

    const composer = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'textbox',
      { name: 'Reply to Titan' },
    )
    const prose = [
      '--no-start',
      ...Array(32).fill('Every line remains readable in its field.'),
    ].join('\n')
    await composer.fill(prose)
    expect(await composer.innerText()).toBe(prose)
  },
)

test(
  'Start in the form of a new idea starts its worker without a project',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const form = await newTaskForm({
      page,
      titan,
      column: 'Ideas',
    })
    await form.getByLabel('Task title').fill('Sketch an idea')
    await form.getByLabel(
      'Starting instructions',
      { exact: true },
    ).fill('Sketch the idea')
    await form.getByRole(
      'button',
      { name: 'Start worker' },
    ).click()
    const task = await until({
      what: 'the idea to start a worker',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .find(card => card.title === 'Sketch an idea' && card.agent),
    })
    expect(task.project).toBeUndefined()
  },
)

test(
  'a description over the limit cannot be saved in the form or the editor, which stay open, and saving closes both',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
    })
    const tooLong = 'A'.repeat(MAX_BRIEF_LENGTH + 1)
    const form = await newTaskForm({
      page,
      titan,
      column: 'Ideas',
    })
    const save = form.getByRole(
      'button',
      { name: 'Save task' },
    )
    await form.getByLabel('Task title').fill('Explain the reading list')
    const description = form.getByLabel(
      'Starting instructions',
      { exact: true },
    )
    await description.fill(tooLong)
    await until({
      what: 'Save to be off',
      check: () => save.isDisabled(),
    })
    await description.fill('First words\nand a second line')
    await save.click()
    await form.waitFor({ state: 'detached' })
    const saved = await until({
      what: 'the saved card',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .find(card => card.title === 'Explain the reading list'),
    })
    expect(saved.brief).toBe('First words\nand a second line')

    const open = page.locator(`[data-titan-workspace="${titan.id}"] [data-task="${saved.id}"] .card-open`)
    expect(await open.getAttribute('aria-expanded')).toBe('false')
    const {
      card,
      description: shown,
      descriptionField,
      pressBeside,
    } = await openedCard({
      page,
      task: saved.id,
    })
    await shown.click()
    await expect.poll(() => descriptionField.innerText()).toBe('First words\nand a second line')
    await descriptionField.fill(tooLong)
    await card.locator('.card-section[aria-label="Starting instructions"] p.muted').waitFor()
    await pressBeside()
    await nextFrames({
      page,
      count: 2,
    })
    expect(await descriptionField.count()).toBe(1)
    await descriptionField.fill('Explain the empty state.')
    await pressBeside()
    await descriptionField.waitFor({ state: 'detached' })
    await until({
      what: 'the saved description edit',
      check: () => loadTitan({ titanId: titan.id }).state.cards[saved.id]?.brief === 'Explain the empty state.',
    })
  },
)

test(
  'the form of a grouped column remembers the repository of its last task',
  async () => {
    const titan = await othrys.titan()
    const repositories = await addRevealProjects({ titan })
    await titan.owner({
      args: [
        'project',
        'group',
        'Export',
        ...repositories,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const chosen = columnOf({ path: repositories[1]! })!
    const form = await newTaskForm({
      page,
      titan,
      column: 'Export',
    })
    const repository = form.getByRole(
      'combobox',
      { name: 'Repository' },
    )
    expect(await repository.innerText()).not.toContain(chosen)
    await form.getByLabel('Task title').fill('First grouped export')
    await repository.click()
    await form.getByRole(
      'option',
      {
        name: chosen,
        exact: true,
      },
    ).click()
    await form.getByRole(
      'button',
      { name: 'Save task' },
    ).click()
    await form.waitFor({ state: 'detached' })
    await newTaskForm({
      page,
      titan,
      column: 'Export',
    })
    expect(await repository.innerText()).toContain(chosen)
  },
)

test(
  'a folded Titan and a closed project row keep showing what waits for the owner and what runs',
  async () => {
    const titan = await othrys.titan()
    const projects = await addRevealProjects({ titan })

    for (const key of [
      'fold-asks',
      'fold-running',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          key,
          '--project',
          projects[0],
          '--folder',
          projects[0],
        ],
      })
    }

    await titan.owner({
      args: [
        'send',
        '--task',
        'fold-asks',
        '--to-owner',
        '--text',
        'Which option?',
      ],
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })

    onTestFinished(() => turn.release())
    await titan.owner({
      args: [
        'task',
        'start',
        'fold-running',
        '--in-place',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)

    const showsCounts = async ({ place }: { place: Locator }) => {
      await place.locator('.waiting-count').waitFor()
      await place.locator('.running-count').waitFor()
    }

    const row = workspace.locator(`[data-column="${columnOf({ path: projects[0]! })}"]`)
    await showsCounts({ place: row })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: { collapsed: true } }),
      ],
    })
    const strip = workspace.getByRole(
      'button',
      { name: 'Unfold Titan' },
    )
    await showsCounts({ place: strip })
    expect(await row.isVisible()).toBe(false)
    await strip.click()
    await row.locator('[data-column-heading]').click()
    await row.locator('[data-task]').first()
      .waitFor({ state: 'detached' })
    await showsCounts({ place: row })
  },
)

test(
  'the border between the chat and the rows drags from any height, stops where a card still fits, keeps its width through a reload and moves with the arrow keys',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const chat = workspace.locator('.titan-chat')
    const rows = workspace.getByRole(
      'list',
      { name: 'Projects' },
    )
    const border = workspace.getByRole(
      'separator',
      { name: 'Resize Titan panel' },
    )

    const widthOf = async ({ panel }: { panel: Locator }) => {
      const box = await panel.boundingBox()

      return Math.round(box!.width)
    }

    const chatIs = ({ width }: { width: number }) => until({
      what: `the chat to be ${width} px wide and saved`,
      check: async () => await widthOf({ panel: chat }) === width
        && await border.getAttribute('aria-valuenow') === String(width),
    })

    const lineAt = async ({ height }: { height: number }) => {
      const box = (await chat.boundingBox())!

      return {
        x: box.x + box.width,
        y: box.y + box.height * height,
      }
    }

    const drag = async ({
      by,
      height,
    }: {
      by: number
      height: number
    }) => {
      const {
        x,
        y,
      } = await lineAt({ height })
      await page.mouse.move(
        x,
        y,
      )
      await page.mouse.down()
      await page.mouse.move(
        x + by,
        y,
      )
      await page.mouse.up()
    }

    await rows.waitFor()
    const startWidth = await widthOf({ panel: chat })
    await drag({
      by: 120,
      height: 0.1,
    })
    await chatIs({ width: startWidth + 120 })
    await drag({
      by: -200,
      height: 0.95,
    })
    await chatIs({ width: startWidth - 80 })

    await drag({
      by: 5000,
      height: 0.5,
    })
    const narrowestRows = await widthOf({ panel: rows })
    expect(narrowestRows).toBeGreaterThan(380)
    const widestChat = await widthOf({ panel: chat })
    await chatIs({ width: widestChat })
    await page.reload()
    await chatIs({ width: widestChat })
    expect(await widthOf({ panel: rows })).toBe(narrowestRows)

    await page.setViewportSize({
      width: 1000,
      height: 900,
    })
    await until({
      what: 'the chat to give way in a narrower window',
      check: async () => await widthOf({ panel: rows }) === narrowestRows
        && await widthOf({ panel: chat }) < widestChat,
    })

    const {
      x,
      y,
    } = await lineAt({ height: 0.3 })
    await page.mouse.dblclick(
      x,
      y,
    )
    await chatIs({ width: startWidth })
    await border.focus()
    await page.keyboard.press('ArrowRight')
    await chatIs({ width: startWidth + 8 })
  },
)

test(
  'the owner discards a kept copy from its card after confirming, and its work is saved first',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'kept-copy',
        '--title',
        'Kept copy',
        '--project',
        'shop',
      ],
    })
    const task = (await titan.task({ key: 'kept-copy' })).id as string
    const copy = (await titan.owner({
      args: [
        'task',
        'start',
        task,
      ],
    })).agent.folder as string
    writeFileSync(
      join(
        copy,
        'draft.txt',
      ),
      'unsaved draft\n',
    )
    expect((await titan.owner({
      args: [
        'task',
        'copy',
        task,
        'remove',
      ],
    })).copy.state).toBe('flagged')
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const taskCard = page.locator(`[data-task="${task}"]`)
    await page.setViewportSize({
      width: 390,
      height: 844,
    })
    await taskCard.locator('.card-open').click()
    await taskCard.getByText('The copy is kept: it has uncommitted changes').waitFor()
    await taskCard.getByRole(
      'button',
      { name: 'Discard work…' },
    ).click()
    const dialog = page.getByRole(
      'dialog',
      { name: 'Discard this task\'s work?' },
    )
    await dialog.getByRole(
      'button',
      { name: 'Keep' },
    ).click()
    await dialog.waitFor({ state: 'detached' })
    expect(loadTitan({ titanId: titan.id }).state.cards[task]!.copy!.state).toBe('flagged')

    await taskCard.getByRole(
      'button',
      { name: 'Discard work…' },
    ).click()
    await dialog.getByRole(
      'button',
      { name: 'Save and discard' },
    ).click()
    await until({
      what: 'the copy to be discarded',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task]!.copy!.state === 'removed',
    })
    expect(git({
      cwd: project,
      args: [
        'show',
        `refs/othrys/discarded/${task}:draft.txt`,
      ],
    })).toBe('unsaved draft')
    await taskCard.getByText(`refs/othrys/discarded/${task}`).first()
      .waitFor()
    await taskCard.getByRole(
      'button',
      { name: 'Copy command' },
    ).waitFor()
  },
)

test(
  'a card with many links shows a search field above them once all are open, and Escape empties it before it closes the card',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Linked card',
        '--key',
        'linked',
      ],
    })
    const task = (await titan.task({ key: 'linked' })).id as string
    const titles = [
      'Price list',
      'Old price list',
      ...Array.from(
        { length: 9 },
        (
          _,
          index,
        ) => `Note ${index}`,
      ),
    ]

    for (const [
      index,
      title,
    ] of titles.entries()) {
      await titan.owner({
        args: [
          'link',
          'linked',
          '--url',
          `https://example.com/${index}`,
          '--title',
          title,
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const taskCard = page.locator(`[data-task="${task}"]`)
    await taskCard.locator('.card-open').click()
    const field = taskCard.getByRole(
      'combobox',
      { name: 'Search links' },
    )
    expect(await field.count()).toBe(0)
    await taskCard.getByRole(
      'button',
      { name: '+8 more' },
    ).click()
    const links = taskCard.locator('.card-links.expanded .card-link')
    await field.fill('list old')
    await expect.poll(() => links.allInnerTexts()).toEqual(['Old price list'])
    await field.press('Escape')
    await expect.poll(() => links.count()).toBe(titles.length)
    await field.press('Escape')
    await field.waitFor({ state: 'detached' })
  },
)

test(
  'the Summary tab shows the task\'s worker cost, how long it has been open or took, and its pull requests',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'priced' })
    const task = (await titan.task({ key: 'priced' })).id as string
    await titan.owner({
      args: [
        'link',
        'priced',
        '--url',
        'https://github.com/o/priced/pull/7',
        '--state',
        'merged',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const taskCard = page.locator(`[data-task="${task}"]`)
    await taskCard.locator('.card-open').click()
    const summary = taskCard.getByRole(
      'tabpanel',
      { name: 'Summary' },
    )
    await summary.getByText(/^\$0\.00 worker cost( · [\d.,]+[km]? tokens)? · Open for /).waitFor()
    await summary.locator('.card-link[href="https://github.com/o/priced/pull/7"] .link-merged').waitFor()

    queueTranscript({
      titan: titan.id,
      task,
      turn: {
        startedAt: new Date(0).toISOString(),
        uses: [
          'drawing',
          'computer',
        ],
      },
      records: [outputTokens({ output: 1200 })],
    })
    await summary.getByText('1.2k on drawings · 1.2k on computer use · Open for').waitFor()

    await titan.owner({
      args: [
        'outcome',
        'priced',
        'done',
        '--note',
        'Merged',
        '--actor',
        'titan',
      ],
    })
    await summary.getByText(/^\$0\.00 worker cost.* · Done in /).waitFor()
  },
)

test(
  'an open card keeps its own title plain, says what the owner first asked and on what its worker started, lists a link once and lets an answered question go',
  async () => {
    const titan = await othrys.titan()
    const key = 'plain-words'
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Load the photos',
        '--key',
        key,
        '--folder',
        titan.folder({ name: key }),
        '--brief',
        'Load the photos as people scroll.',
        '--ask',
        'The photos take too long.',
        '--harness',
        'claude',
        '--account',
        'claude:test',
        '--model',
        'opus',
        '--effort',
        'high',
      ],
    })
    await workerLine({
      titan,
      key,
      line: 'link: https://example.com/preview Preview',
    })
    await workerLine({
      titan,
      key,
      line: 'needs-you: Which photo comes first?',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const { id } = await titan.task({ key })
    const card = page.locator(`[data-task="${id}"]`)
    await card.locator('.card-open').click()
    const details = card.locator('.card-details')
    await details.getByText('Load the photos as people scroll.').waitFor()
    expect(await details.locator('.task-reference').count()).toBe(0)
    await details.getByText('Which photo comes first?').waitFor()
    await card.locator('.task-chat .composer-text').fill('The newest one')
    await page.keyboard.press('Enter')
    await details.getByText('Which photo comes first?').waitFor({ state: 'detached' })

    await card.getByRole(
      'tab',
      { name: 'Activity' },
    ).click()
    await details.getByText(
      /^claude:test · Claude Opus .+ · high effort$/,
    ).waitFor()
    const created = details.locator('.update-row').filter({ hasText: 'Created' })
    await created.getByText('Initial request: “The photos take too long.”').waitFor()
    await created.getByText('Load the photos').waitFor()
    expect(await created.locator('.task-reference').count()).toBe(0)
    await details.getByText('Link added').waitFor()
    expect(await details.getByText(
      'Link',
      { exact: true },
    ).count()).toBe(0)
  },
)

test(
  'a hint on a button inside an open card stays while the pointer moves across the button',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      match: ({ text }) => text.includes('Brief for hinted'),
      reply: 'Done',
    })
    await titan.startTask({ key: 'hinted' })
    const task = (await titan.task({ key: 'hinted' })).id
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const taskCard = page.locator(`[data-task="${task}"]`)
    await taskCard.locator('.card-open').click()
    await taskCard.getByRole(
      'tab',
      { name: 'Activity' },
    ).click()
    const agent = taskCard.getByRole(
      'button',
      { name: /^Worker (model|agent): / },
    )
    await agent.hover()
    const hint = page.getByRole('tooltip')
    await hint.waitFor()
    const box = await agent.boundingBox()

    if (!box) {
      throw new Error('The agent button is not visible')
    }

    await page.mouse.move(
      box.x + 2,
      box.y + box.height / 2,
    )
    await nextFrames({
      page,
      count: 2,
    })
    expect(await hint.count()).toBe(1)
    expect(await hint.innerText()).toMatch(/^Worker (model|agent): /)
  },
)

test(
  'a hint stays while something else scrolls, and goes when its own button scrolls away',
  async () => {
    const titan = await othrys.titan()

    for (const title of [
      'First',
      'Second',
      'Third',
      'Fourth',
      'Fifth',
      'Sixth',
    ]) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--title',
          title,
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1000,
        height: 360,
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const card = workspace.locator('[data-task]').first()
    await card.hover()
    const hide = card.getByRole(
      'button',
      {
        name: 'Hide',
        exact: true,
      },
    )
    await hide.hover()
    const hint = page.getByRole('tooltip').filter({ hasText: 'Hide' })
    await hint.waitFor()

    await workspace.locator('.titan-chat').dispatchEvent('scroll')
    await nextFrames({
      page,
      count: 2,
    })
    expect(await hint.count()).toBe(1)

    await card.hover()
    await hide.focus()
    await hint.waitFor()
    await workspace.locator('.project-rows').evaluate(rows => rows.scrollBy({
      top: 10,
      behavior: 'instant',
    }))
    await hint.waitFor({ state: 'detached' })
  },
)

test(
  'hidden cards have no board list or unhide control and return through the CLI',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'shelved',
        '--title',
        'Shelved card',
      ],
    })
    const task = await titan.task({ key: 'shelved' })
    await titan.owner({
      args: [
        'task',
        'hide',
        'shelved',
      ],
    })
    const previous = savedSettings().global.doneAfterHours
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = previous
      },
    }))
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'finished',
        '--title',
        'Finished card',
      ],
    })
    await titan.owner({
      args: [
        'outcome',
        'finished',
        'done',
      ],
    })
    const { id: finished } = await titan.task({ key: 'finished' })
    await until({
      what: 'retention to take the Done card off the board',
      check: () => loadTitan({ titanId: titan.id }).state.cards[finished]?.expired,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = page.locator(`[data-titan="${titan.id}"] [data-task="${task.id}"]`)
    await page.locator(`[data-titan="${titan.id}"] [data-column="ideas"]`).waitFor()
    await expect(card.count()).resolves.toBe(0)
    await expect(page.getByText(
      'Shelved card',
      { exact: true },
    ).count()).resolves.toBe(0)
    await expect(page.getByText(
      'Finished card',
      { exact: true },
    ).count()).resolves.toBe(0)
    await expect(page.getByText(/^Hidden \(\d+\)$/).count()).resolves.toBe(0)
    await expect(page.getByRole(
      'button',
      { name: /Unhide/ },
    ).count()).resolves.toBe(0)

    await titan.owner({
      args: [
        'task',
        'unhide',
        'shelved',
      ],
    })
    await card.waitFor()
    await until({
      what: 'the unhidden card to be saved',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.hidden === false,
    })
  },
)

test(
  'an owner message survives worker instructions and clears after the owner replies',
  async () => {
    const titan = await othrys.titan()
    const main = await titan.chat({ text: 'Review the export decision' })
    await titan.startTask({ key: 'needs-you-message' })
    const task = await titan.task({ key: 'needs-you-message' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--text',
        'Which export should I use?',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const card = page.locator(`[data-task="${task.id}"]`)
    await card.locator('.card-open').click()
    await card.getByRole(
      'heading',
      {
        name: 'Needs you',
        exact: true,
      },
    ).waitFor()
    await card.getByText(
      'Which export should I use?',
      { exact: true },
    ).first()
      .waitFor()
    expect(await card.getByRole(
      'button',
      {
        name: 'Answer',
        exact: true,
      },
    ).count()).toBe(0)
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--text',
        'Continue independent investigation',
        '--about',
        'update',
        '--actor',
        'titan',
      ],
    })
    await card.locator('.task-chat').getByText(
      'Continue independent investigation',
      { exact: true },
    )
      .first()
      .waitFor()
    expect(await card.getByRole(
      'heading',
      {
        name: 'Needs you',
        exact: true,
      },
    ).isVisible()).toBe(true)
    await card.locator('.task-chat .composer-text').fill('Use the CSV export')
    await page.keyboard.press('Enter')
    await until({
      what: 'Titan to receive the owner reply',
      check: () => main.received.some(text => text.includes('Use the CSV export')),
    })
    await card.getByRole(
      'heading',
      {
        name: 'Needs you',
        exact: true,
      },
    ).waitFor({ state: 'hidden' })
  },
)

test(
  'replying on an unstarted decision card tells Titan without starting a worker',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Prepare the export decision' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'export-decision',
        '--title',
        'Choose export format',
      ],
    })
    const task = await titan.task({ key: 'export-decision' })
    await titan.owner({
      args: [
        'send',
        '--task',
        task.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Which export format should I use?',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
    })
    const card = page.locator(`[data-task="${task.id}"]`)
    await card.locator('.card-open').click()
    await card.getByRole(
      'heading',
      {
        name: 'Needs you',
        exact: true,
      },
    ).waitFor()
    await card.locator('.task-chat .composer-text').fill('Use the CSV export')
    await page.keyboard.press('Enter')

    await until({
      what: 'Titan to receive the decision reply',
      check: () => session.received.some(text => text.includes('Use the CSV export')),
    })
    await card.getByRole(
      'heading',
      {
        name: 'Needs you',
        exact: true,
      },
    ).waitFor({ state: 'hidden' })
    await page.reload()
    const title = card.locator('.card-open')

    await title.waitFor()

    if (await page.locator('[data-floating-card]').count() === 0) {
      await title.click()
    }

    const conversation = card.locator('.task-chat')
    await conversation.getByText(
      'Which export format should I use?',
      { exact: true },
    ).waitFor()
    await conversation.getByText(
      'Use the CSV export',
      { exact: true },
    ).waitFor()
    const answered = await titan.task({ key: 'export-decision' })
    expect(answered.agent).toBeUndefined()
    expect(answered.launch).toBeUndefined()
  },
)

test(
  'a new card saves when the owner clicks away, keeps a closed draft and starts with a prompt after its description',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'Library' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const column = columnOf({ path: folder })
    const description = 'Let readers save books and mark them as finished.'
    let releaseStart: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(message.toString())

              if (request.name === 'task' && request.args?.includes('--start')) {
                releaseStart = () => server.send(message)

                return
              }

              server.send(message)
            })
          },
        )
      },
    })

    try {
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const form = workspace.locator('.task-create')
      const outside = workspace.locator('[data-column="ideas"] .project-row-heading')

      const clickAway = async () => {
        const header = await outside.boundingBox()

        if (!header) {
          throw new Error('The Ideas row header is hidden')
        }

        await outside.click({
          position: {
            x: header.width / 2,
            y: header.height / 2,
          },
        })
      }

      const title = form.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      )
      const descriptionField = form.getByRole(
        'textbox',
        {
          name: 'Starting instructions',
          exact: true,
        },
      )
      const openForm = () => workspace.getByRole(
        'button',
        {
          name: `New task in ${column}`,
          exact: true,
        },
      ).click()

      const cardTitled = ({ name }: { name: string }) => {
        const { cards } = loadTitan({ titanId: titan.id }).state

        return Object.values(cards).find(card => card.title === name)
      }

      const promptFirst = async () => {
        await form.getByRole(
          'button',
          {
            name: 'More start options',
            exact: true,
          },
        ).click()
        await page.getByRole(
          'menu',
          { name: 'Start options' },
        ).getByRole(
          'button',
          { name: 'Start with a prompt' },
        )
          .click()
      }

      await openForm()
      expect(await form.getByRole(
        'combobox',
        { name: 'Repository' },
      ).count()).toBe(0)
      await clickAway()
      await expect.poll(() => form.count()).toBe(0)
      const visibleCards = Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .filter(card => !card.hidden)
      expect(visibleCards).toEqual([])

      await openForm()
      await descriptionField.focus()
      await page.evaluate(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }))
      await page.keyboard.type('Typed at once')
      expect(await title.inputValue()).toBe('')
      expect(await descriptionField.innerText()).toBe('Typed at once')
      await descriptionField.fill('')
      await title.fill('Add a reading list')
      await descriptionField.fill(description)
      await form.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await expect.poll(() => form.count()).toBe(0)
      await openForm()
      expect(await title.inputValue()).toBe('Add a reading list')
      expect(await descriptionField.innerText()).toBe(description)

      await promptFirst()
      expect(await form.getByLabel('Start context').innerText()).toBe(`${description} · ${column} memory`)
      await form.getByRole(
        'textbox',
        {
          name: 'Initial prompt',
          exact: true,
        },
      ).fill('Start with a minimal list.')
      await clickAway()
      const saved = await until({
        what: 'the card saved on click-away',
        check: () => cardTitled({ name: 'Add a reading list' }),
      })
      expect(saved).toMatchObject({
        brief: description,
        unstarted: 'saved by the owner',
      })
      expect(saved.agent).toBeUndefined()
      expect(saved.replies ?? []).toHaveLength(0)
      expect(taskLog({ task: saved.id })).toContainEqual(expect.objectContaining({
        type: 'task.created',
        actor: 'web',
      }))
      await workspace.locator(`[data-task="${saved.id}"] .card-open`).click()
      await expect.poll(() => workspace.locator(`[data-task="${saved.id}"]`).getByRole(
        'textbox',
        {
          name: 'Message worker',
          exact: true,
        },
      )
        .innerText()).toBe('Start with a minimal list.')

      await openForm()
      await title.fill('Add a shelf')
      await descriptionField.fill('Group saved books by shelf.')
      await promptFirst()
      await form.getByRole(
        'textbox',
        {
          name: 'Initial prompt',
          exact: true,
        },
      ).fill('Start with one shelf.')
      await form.getByRole(
        'button',
        {
          name: 'Start agent',
          exact: true,
        },
      ).click()
      await until({
        what: 'the start to leave the page',
        check: () => !!releaseStart,
      })
      const starting = workspace.locator('[data-task]').filter({ hasText: 'Add a shelf' })
      expect(await starting.locator('.agent-activity').getAttribute('aria-label')).toBe('Starting…')
      releaseStart?.()
      const started = await until({
        what: 'the started card',
        check: () => cardTitled({ name: 'Add a shelf' })?.agent && cardTitled({ name: 'Add a shelf' }),
      })
      const worker = await titan.agent({ cwd: started.agent!.cwd })
      await until({
        what: 'the first prompt to reach the worker',
        check: () => worker.answered === 1,
      })
      const opening = worker.received[0] ?? ''
      expect(opening.indexOf('Group saved books by shelf.')).toBeGreaterThan(-1)
      expect(opening.indexOf('Group saved books by shelf.')).toBeLessThan(opening.indexOf('Start with one shelf.'))
      expect(taskLog({ task: started.id }).filter(event => event.actor === 'web')
        .map(event => event.type)).toEqual(expect.arrayContaining([
        'task.created',
        'card.replied',
        'task.launched',
      ]))
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a new card keeps what was typed through a reload, a dropped save and a refused one, saves once, and lets the owner save another card before it is confirmed',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'Archive' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const column = columnOf({ path: folder })
    let next: 'drop' | 'refuse' | 'hold' | 'pass' = 'pass'
    let release: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))
              const create = sent.name === 'task' && sent.args?.[0] === 'create'

              if (create && next === 'drop') {
                next = 'pass'
                socket.close()

                return
              }

              if (create && next === 'refuse') {
                next = 'pass'
                socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'CONFLICT',
                  error: 'Synthetic create refused',
                  saved: false,
                }))

                return
              }

              if (create && next === 'hold') {
                next = 'pass'
                release = () => server.send(message)

                return
              }

              server.send(message)
            })
          },
        )
      },
    })

    try {
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const form = workspace.locator('.task-create')
      const title = form.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      )
      const description = form.getByRole(
        'textbox',
        {
          name: 'Starting instructions',
          exact: true,
        },
      )
      const save = form.getByRole(
        'button',
        {
          name: 'Save task',
          exact: true,
        },
      )
      const openForm = () => workspace.getByRole(
        'button',
        {
          name: `New task in ${column}`,
          exact: true,
        },
      ).click()

      const titled = ({ name }: { name: string }) => {
        const { cards } = loadTitan({ titanId: titan.id }).state

        return Object.values(cards).filter(card => card.title === name)
      }

      await openForm()
      await title.fill('Kept through a reload')
      await page.reload()
      expect(await title.inputValue()).toBe('Kept through a reload')

      next = 'drop'
      await save.click()
      await page.reload()
      await openForm()
      expect(await title.inputValue()).toBe('Kept through a reload')
      await save.click()
      await until({
        what: 'the save after the dropped one to reach the server',
        check: () => titled({ name: 'Kept through a reload' }).length === 1,
      })
      const reloadedCards = workspace.locator('[data-task]').filter({ hasText: 'Kept through a reload' })
      await expect.poll(() => reloadedCards.count()).toBe(1)

      next = 'refuse'
      await openForm()
      await title.fill('Kept through a refusal')
      await description.fill('The server said no the first time.')
      await save.click()
      await expect.poll(() => title.inputValue()).toBe('Kept through a refusal')
      expect(await description.innerText()).toBe('The server said no the first time.')
      await save.click()
      await until({
        what: 'the retried save to reach the server',
        check: () => titled({ name: 'Kept through a refusal' }).length === 1,
      })
      await expect.poll(() => form.count()).toBe(0)
      await openForm()
      expect(await title.inputValue()).toBe('')
      expect(titled({ name: 'Kept through a reload' })).toHaveLength(1)

      next = 'hold'
      await title.fill('Saved while the server is slow')
      await save.click()
      await openForm()
      expect(await title.inputValue()).toBe('Saved while the server is slow')
      await save.click()
      await openForm()
      await title.fill('Written before the first was confirmed')
      await save.click()
      await expect.poll(() => form.count()).toBe(0)
      release?.()
      await until({
        what: 'the second card to reach the server',
        check: () => titled({ name: 'Written before the first was confirmed' }).length === 1,
      })
      expect(titled({ name: 'Saved while the server is slow' })).toHaveLength(1)
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a new card whose save the server took starts empty after a reload, whether its state or its receipt arrived first',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'Ledger' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const column = columnOf({ path: folder })
    const order: {
      saved: string
      hold: 'receipt' | 'state'
    } = {
      saved: '',
      hold: 'receipt',
    }
    let createId: string | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message))

              if (sent.name === 'task' && sent.args?.[0] === 'create') {
                createId = sent.id
              }

              server.send(message)
            })
            server.onMessage(message => {
              const text = String(message)
              const received = JSON.parse(text)
              const receipt = received.type === 'receipt' && received.id === createId
              const state = !receipt && !!order.saved && text.includes(order.saved)

              if (receipt && order.hold === 'receipt' || state && order.hold === 'state') {
                return
              }

              socket.send(message)
            })
          },
        )
      },
    })

    try {
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const form = workspace.locator('.task-create')
      const title = form.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      )
      const description = form.getByRole(
        'textbox',
        {
          name: 'Starting instructions',
          exact: true,
        },
      )
      const openForm = () => workspace.getByRole(
        'button',
        {
          name: `New task in ${column}`,
          exact: true,
        },
      ).click()

      const save = async ({
        saved,
        hold,
        type,
      }: {
        saved: string
        hold: 'receipt' | 'state'
        type(): Promise<void>
      }) => {
        Object.assign(
          order,
          {
            saved,
            hold,
          },
        )
        await type()
        await form.getByRole(
          'button',
          {
            name: 'Save task',
            exact: true,
          },
        ).click()
        await until({
          what: `the server to take "${saved}"`,
          check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
            .some(card => card.title === saved),
        })

        if (hold === 'receipt') {
          await workspace.locator(
            '[data-task^="task-"]',
            { hasText: saved },
          ).first()
            .waitFor()
        }

        await expect.poll(() => form.count()).toBe(0)
        await expect.poll(() => page.getByRole(
          'button',
          {
            name: 'Dismiss notification',
            exact: true,
          },
        ).count()).toBe(0)
        order.saved = ''
        await page.reload()
        await workspace.getByRole(
          'button',
          {
            name: `New task in ${column}`,
            exact: true,
          },
        ).waitFor()
        expect(await form.count()).toBe(0)
        await openForm()
      }

      await openForm()
      await save({
        saved: 'State before its receipt',
        hold: 'receipt',
        type: () => title.fill('State before its receipt'),
      })
      await expect.poll(() => title.inputValue()).toBe('')

      await save({
        saved: 'Receipt before its state',
        hold: 'state',
        type: () => title.fill('Receipt before its state'),
      })
      await expect.poll(() => title.inputValue()).toBe('')

      await save({
        saved: 'A description without a title',
        hold: 'receipt',
        type: () => description.fill('A description without a title'),
      })
      await expect.poll(async () => (await description.innerText()).trim()).toBe('')
      await description.fill('One card per save')
      await form.getByRole(
        'button',
        {
          name: 'Save task',
          exact: true,
        },
      ).click()
      await until({
        what: 'the last save to reach the server',
        check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
          .some(card => card.title === 'One card per save'),
      })

      const titles = Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .map(card => card.title)
        .filter(title => title !== 'Titan')

      expect(titles.sort()).toEqual([
        'A description without a title',
        'One card per save',
        'Receipt before its state',
        'State before its receipt',
      ])
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a new card saves in a row that shows only the sub-task of a hidden task',
  async () => {
    const titan = await othrys.titan()

    for (const args of [
      [
        'create',
        '--no-start',
        '--key',
        'hidden-parent',
        '--title',
        'Hidden task',
      ],
      [
        'create',
        '--no-start',
        '--key',
        'shown-child',
        '--title',
        'Its sub-task',
        '--parent',
        'hidden-parent',
      ],
      [
        'hide',
        'hidden-parent',
      ],
    ]) {
      await titan.owner({
        args: [
          'task',
          ...args,
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByText('Its sub-task').first()
      .waitFor()
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    const form = workspace.locator('.task-create')
    await form.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Beside the sub-task')
    await form.getByRole(
      'button',
      {
        name: 'Save task',
        exact: true,
      },
    ).click()
    await until({
      what: 'the new card to be saved',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .some(card => card.title === 'Beside the sub-task'),
    })
  },
)

test(
  'pressing + in another Titan opens its empty new card form and saves the open one in the Titan it was typed in',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()

    await nameAtFrontOfBar({
      titan,
      name: 'Dione',
    })
    await nameAtFrontOfBar({
      titan: other,
      name: 'Phoebe',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const ideas = ({ id }: { id: string }) => page.locator(`[data-titan-workspace="${id}"]`).getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    )
    const title = ({ id }: { id: string }) => page.locator(`[data-titan-workspace="${id}"] .task-create`).getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    )
    const titles = ({ id }: { id: string }) => Object.values(loadTitan({ titanId: id }).state.cards)
      .map(card => card.title)

    try {
      await ideas({ id: titan.id }).click()
      await title({ id: titan.id }).fill('Typed before opening another Titan')
      await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${other.id}/`)
      await ideas({ id: other.id }).click()
      expect(await title({ id: other.id }).inputValue()).toBe('')
      await until({
        what: 'the first Titan to save its open form',
        check: () => titles({ id: titan.id }).includes('Typed before opening another Titan'),
      })
      expect(titles({ id: other.id })).not.toContain('Typed before opening another Titan')

      await title({ id: other.id }).fill('Typed before switching back')
      await page.getByRole(
        'navigation',
        { name: 'Titan navigation' },
      )
        .getByRole(
          'button',
          {
            name: 'Dione',
            exact: true,
          },
        )
        .click()
      await ideas({ id: titan.id }).click()
      expect(await title({ id: titan.id }).inputValue()).toBe('')
      await until({
        what: 'the second Titan to save its open form',
        check: () => titles({ id: other.id }).includes('Typed before switching back'),
      })
      expect(titles({ id: titan.id })).not.toContain('Typed before switching back')
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a card edit left open in another Titan is saved by the first click after a reload',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Before the edit',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    try {
      const edited = page.locator(`[data-task="${card.id}"]`)
      await edited.locator('.card-open').click()
      await page.locator(`[data-floating-card="${card.id}"]`).waitFor()
      await edited.locator('.card-open').click()
      await edited.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      ).fill('Typed before the reload')
      await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${other.id}/`)
      await page.locator(`[data-titan-workspace="${other.id}"]`).getByRole(
        'button',
        {
          name: 'New task in Ideas',
          exact: true,
        },
      )
        .click()
      await until({
        what: 'the edit to be saved',
        check: async () => (await titan.task({ key: card.id })).title === 'Typed before the reload',
      })
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a saved card is renamed in the open card and starts from its hover tip or from a message in the open card',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'Shelf' })
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const saveCard = async ({
      title,
      brief,
    }: {
      title: string
      brief: string
    }) => (await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--reason',
        'saved by the owner',
        '--title',
        title,
        '--brief',
        brief,
        '--project',
        folder,
      ],
    })).card as { id: string }
    const prompted = await saveCard({
      title: 'Add a reading list',
      brief: 'Let readers save books.',
    })
    const plain = await saveCard({
      title: 'Add a shelf',
      brief: 'Group saved books by shelf.',
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    try {
      const workspace = page.locator('[data-titan-workspace][data-active=true]')
      const cardOf = ({ id }: { id: string }) => workspace.locator(`[data-task="${id}"]`)
      const button = ({
        within,
        name,
      }: {
        within: ReturnType<typeof cardOf>
        name: string
      }) => within.getByRole(
        'button',
        {
          name,
          exact: true,
        },
      )
      const promptedCard = cardOf({ id: prompted.id })
      expect(await promptedCard.innerText()).not.toContain('Let readers save books.')

      await promptedCard.locator('.card-open').click()
      await page.locator(`[data-floating-card="${prompted.id}"]`).waitFor()
      await promptedCard.locator('.card-open').click()
      await promptedCard.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      ).fill('Add a reading list for members')
      await promptedCard.locator('.card-state').click()
      await until({
        what: 'the edit saved on leaving',
        check: async () => (await titan.task({ key: prompted.id })).title === 'Add a reading list for members',
      })
      expect(taskLog({ task: prompted.id })).toContainEqual(expect.objectContaining({
        type: 'task.edited',
        actor: 'web',
      }))
      await button({
        within: promptedCard,
        name: 'Close',
      }).click()
      await page.locator(`[data-floating-card="${prompted.id}"]`).waitFor({ state: 'detached' })

      const opening = async ({ id }: { id: string }) => {
        const started = await until({
          what: 'the saved card to start',
          check: () => loadTitan({ titanId: titan.id }).state.cards[id]?.agent,
        })
        const worker = await titan.agent({ cwd: started.cwd })
        await until({
          what: 'the first message to reach the worker',
          check: () => worker.answered === 1,
        })

        return worker.received[0] ?? ''
      }

      const plainCard = cardOf({ id: plain.id })
      await plainCard.hover()
      await button({
        within: plainCard,
        name: 'Start',
      }).dblclick()
      const plainOpening = await opening({ id: plain.id })
      expect(plainOpening).toContain('Group saved books by shelf.')
      expect(plainOpening.split('Group saved books by shelf.')).toHaveLength(2)
      expect(loadTitan({ titanId: titan.id }).state.cards[plain.id]?.sessionIds).toHaveLength(1)

      await promptedCard.locator('.card-open').click()
      await promptedCard.getByRole(
        'textbox',
        {
          name: 'Message worker',
          exact: true,
        },
      ).fill('Start with the list page.')
      await button({
        within: promptedCard,
        name: 'Send to worker',
      }).click()
      const promptedOpening = await opening({ id: prompted.id })
      expect(promptedOpening).toContain('Let readers save books.')
      expect(promptedOpening.indexOf('Let readers save books.')).toBeLessThan(promptedOpening.indexOf('Start with the list page.'))
    } finally {
      await page.context().close()
    }
  },
)

const openedCard = async ({
  page,
  task,
}: {
  page: Page
  task: string
}) => {
  await page.locator(`[data-task="${task}"] .card-open`).click()
  const card = page.locator(`[data-floating-card="${task}"]`)
  await card.waitFor()

  return {
    card,
    title: card.locator('.card-open'),
    titleField: card.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ),
    description: card.locator('.card-section[aria-label="Starting instructions"]').getByRole('group'),
    descriptionField: card.getByRole(
      'textbox',
      {
        name: 'Starting instructions',
        exact: true,
      },
    ),
    pressBeside: () => card.locator('.card-state').click(),
  }
}

test(
  'what the owner types in a title or description stays while Titan changes the same text, a text they only looked at keeps Titan’s change, Escape drops the edit and a task without a description takes one',
  async () => {
    const titan = await othrys.titan()

    const saved = async () => {
      const { task } = await titan.owner({
        args: [
          'task',
          'show',
          'shared-text',
          '--full',
        ],
      })

      return {
        title: task.title,
        brief: task.brief ?? '',
      }
    }

    const change = ({ args }: { args: string[] }) => titan.owner({
      args: [
        'task',
        ...args,
      ],
    })
    await change({
      args: [
        'create',
        '--no-start',
        '--key',
        'shared-text',
        '--title',
        'Sort the shelves',
      ],
    })
    const { id } = await titan.task({ key: 'shared-text' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const opened = await openedCard({
      page,
      task: id,
    })

    await opened.description.click()
    await opened.descriptionField.pressSequentially('Start with')
    await change({
      args: [
        'brief',
        id,
        '--brief=Written by Titan.',
      ],
    })
    await expect.poll(async () => (await saved()).brief).toBe('Written by Titan.')
    await opened.descriptionField.pressSequentially(' the poems.')
    await opened.pressBeside()
    await expect.poll(async () => (await saved()).brief).toBe('Start with the poems.')
    await opened.description.getByText('Start with the poems.').waitFor()

    await opened.description.click()
    await opened.descriptionField.waitFor()
    await change({
      args: [
        'brief',
        id,
        '--brief=Changed by a worker.',
      ],
    })
    await opened.pressBeside()
    await opened.description.getByText('Changed by a worker.').waitFor()
    expect((await saved()).brief).toBe('Changed by a worker.')

    await opened.title.click()
    await opened.titleField.fill('Dropped')
    await opened.titleField.press('Escape')
    await opened.title.click()
    expect(await opened.titleField.inputValue()).toBe('Sort the shelves')
    await opened.titleField.fill('Sort the poems')
    await opened.titleField.press('Enter')
    await expect.poll(async () => (await saved()).title).toBe('Sort the poems')
    expect(await opened.title.evaluate(element => element === document.activeElement)).toBe(true)
  },
)

test(
  'on a phone, the caret in a long description stays above the keyboard',
  async () => {
    const titan = await othrys.titan()
    const lines = Array.from(
      { length: LONG_DESCRIPTION_LINES },
      (
        _,
        index,
      ) => `Line ${index + 1} says what to look at next.`,
    )
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'long-text',
        '--title',
        'Read the whole list',
        '--brief',
        lines.join('\n\n'),
      ],
    })
    const { id } = await titan.task({ key: 'long-text' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    const { descriptionField } = await openedCard({
      page,
      task: id,
    })
    await page.touchscreen.tap(
      PHONE.width / 2,
      PHONE.height - 80,
    )
    await descriptionField.waitFor()
    const caret = () => page.evaluate(() =>
      getSelection()!.getRangeAt(0).getBoundingClientRect().bottom)
    expect(await caret()).toBeGreaterThan(KEYBOARD_OPEN.height)

    await page.setViewportSize(KEYBOARD_OPEN)
    await expect.poll(caret).toBeLessThan(KEYBOARD_OPEN.height)
  },
)

test(
  'a saved card whose start failed starts after an edit, once for a double press',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'Ladder' })
    const movedFolder = `${folder}-moved`
    await titan.owner({
      args: [
        'project',
        'add',
        folder,
      ],
    })
    const { card } = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--reason',
        'saved by the owner',
        '--title',
        'Add a ladder',
        '--brief',
        'Reach the books.',
        '--project',
        folder,
      ],
    })
    const id = card.id as string
    const saved = () => loadTitan({ titanId: titan.id }).state.cards[id]
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const shown = page.locator(`[data-titan-workspace][data-active=true] [data-task="${id}"]`)
    const start = shown.getByRole(
      'button',
      {
        name: 'Start',
        exact: true,
      },
    )
    renameSync(
      folder,
      movedFolder,
    )
    await shown.hover()
    await start.click()
    await until({
      what: 'the start to fail without the project folder',
      check: () => saved()?.replies?.some(reply => reply.state === 'failed'),
    })
    renameSync(
      movedFolder,
      folder,
    )
    await titan.owner({
      args: [
        'task',
        'brief',
        id,
        '--brief',
        'Reach the top shelf.',
      ],
    })
    await until({
      what: 'the new description to be saved',
      check: () => saved()?.brief === 'Reach the top shelf.',
    })

    await shown.hover()
    await start.dblclick()
    const agent = await until({
      what: 'the edited card to start',
      check: () => saved()?.agent,
    })
    const worker = await titan.agent({ cwd: agent.cwd })
    await until({
      what: 'the description to reach the worker',
      check: () => worker.answered === 1,
    })
    expect(worker.received[0]?.split('Reach the top shelf.')).toHaveLength(2)
    expect(saved()?.sessionIds).toHaveLength(1)
  },
)

test(
  'a card started at a level shows that level’s bars beside its agent and names the level, and one started by name shows none',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Started at hard',
        '--key',
        'by-level',
        '--folder',
        titan.folder({ name: 'by-level' }),
        '--brief',
        'Brief for the levelled task',
        '--level',
        'hard',
      ],
    })
    await titan.startTask({ key: 'by-name' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const levelled = page.locator(
      'article.card',
      { hasText: 'Started at hard' },
    ).locator('.card-agent')
    const named = page.locator(
      'article.card',
      { hasText: 'Task by-name' },
    ).locator('.card-agent')

    await levelled.locator('svg[data-level="hard"]').waitFor()
    expect(await levelled.getAttribute('aria-label')).toMatch(/, level hard$/)
    await named.waitFor()
    expect(await named.locator('svg.level-bars').count()).toBe(0)
  },
)

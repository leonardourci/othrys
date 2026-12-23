import { loadTitan } from '#core/store.ts'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_BRIEF_LENGTH } from '#tasks/model.ts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { nextFrames, openTitan } from './page.ts'
import { chrome, fillComposer } from './chrome.ts'
import { startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { createProject } from '../setup/projects.ts'
import { columnOf, editSettings, savedSettings } from '../setup/settings-file.ts'
import { git } from '../setup/upgrade.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { writeFileSync } from 'node:fs'

const COLUMN_TASKS = 61

const taskLog = ({ task }: { task: string }) => readFileSync(
  join(
    taskFolder({ task }),
    'task.log',
  ),
  'utf8',
).trim()
  .split('\n')
  .map(line => (JSON.parse(line) as {
    event: {
      type: string
      actor: string
    }
  }).event)
const PROJECTS = 8
const HISTORY_EDITS = 65
const REVEAL_PROJECTS = 4
const REVEAL_FRAMES = 120
const SCROLL_INPUT_FRAMES = 90

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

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

test(
  'task cards show full titles without project badges',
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
    const title = 'Keep the entire task title readable, including ThisUnbrokenTaskTitleMustWrapEvenWhenItIsWiderThanTheEntireProjectColumnWithoutAnySpacesOrHyphens'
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

      for (const theme of [
        'light',
        'dark',
      ]) {
        await titan.owner({
          args: [
            'view',
            'set',
            '--json',
            JSON.stringify({ theme }),
          ],
        })
        await until({
          what: 'the selected theme',
          check: () => page.locator('html').getAttribute('data-theme')
            .then(value => value === theme),
        })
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
    }
  },
)

test(
  'a pending project reveal resumes when its column arrives',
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
      what: 'the initial project columns',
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

        return bounds.left >= 0 && bounds.right <= innerWidth
      }),
    })
  },
)

test(
  'an inactive Titan cannot finish a project reveal over the selected Titan',
  async () => {
    const titan = await othrys.titan()
    const projects = await addRevealProjects({ titan })
    const other = await othrys.titan()
    const project = projects.at(-1)!
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const column = workspace.locator(`[data-column="${columnOf({ path: project })}"]`)
    await column.waitFor()
    await page.locator(`[data-titan-workspace="${other.id}"]`).waitFor()
    const expandedWidth = await column.evaluate(element => element.getBoundingClientRect().width)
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
      what: 'the project to finish folding',
      check: () => column.evaluate(element => element.getBoundingClientRect().width <= 49),
    })
    const switched = await column.evaluate(
      async (
        element,
        detail,
      ) => {
        const foldedWidth = element.getBoundingClientRect().width
        const destination = document.querySelector<HTMLElement>(
          `[data-titan-workspace="${CSS.escape(detail.other)}"]`,
        )!
        const chip = document.querySelector<HTMLButtonElement>(
          `button[data-sort-kind="titan"][data-sort-id="${CSS.escape(detail.other)}"]`,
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
          const projectBounds = element.getBoundingClientRect()
          const width = projectBounds.width
          const opened = width > foldedWidth + 1
          const outside = projectBounds.left < 0 || projectBounds.right > innerWidth

          if (!selected && opened && outside) {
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
          }

          if (seen && !visible) {
            missing.push(bounds.left)
          }

          settled = Math.abs(width - detail.expandedWidth) <= 1 ? settled + 1 : 0

          if (seen && settled >= 10) {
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
        expandedWidth,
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
  'scrolling across projects and a full column keeps every column and task mounted without gaps',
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
    const column = workspace.locator('[data-column="ideas"] .column-cards')
    await column.getByRole(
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
      const stability = await workspace.evaluate(async workspace => {
        const axis = workspace.closest<HTMLElement>('.workspace-axis')!
        const column = workspace.querySelector<HTMLElement>('[data-column="ideas"] .column-cards')!
        const columns = [...workspace.querySelectorAll<HTMLElement>('[data-column]')]
        const cards = [...workspace.querySelectorAll<HTMLElement>('[data-task]')]
        const original = [
          ...columns,
          ...cards,
        ]
        const failures: string[] = []
        const columnTop = column.getBoundingClientRect().top
        const taskOffsets = new Map(cards.filter(card => column.contains(card)).map(card => [
          card,
          card.getBoundingClientRect().top - columnTop + column.scrollTop,
        ]))

        const sample = () => {
          const current = [...workspace.querySelectorAll('[data-column], [data-task]')]

          const replaced = original.some(node => !node.isConnected || !current.includes(node))

          if (current.length !== original.length || replaced) {
            failures.push('A column or card was removed or replaced')
          }

          const currentColumnTop = column.getBoundingClientRect().top

          for (const [
            card,
            offset,
          ] of taskOffsets) {
            const currentTop = card.getBoundingClientRect().top
            const currentOffset = currentTop - currentColumnTop + column.scrollTop

            if (Math.abs(currentOffset - offset) > 1) {
              failures.push(`Card moved inside its column: ${card.dataset.task}`)
            }
          }

          for (const element of [
            ...columns,
            ...cards,
          ]) {
            const box = element.getBoundingClientRect()
            const parent = element.closest('.column-cards')?.getBoundingClientRect()
            const top = Math.max(
              box.top,
              parent?.top ?? 0,
              0,
            )
            const bottom = Math.min(
              box.bottom,
              parent?.bottom ?? innerHeight,
              innerHeight,
            )
            const left = Math.max(
              box.left,
              0,
            )
            const right = Math.min(
              box.right,
              innerWidth,
            )

            if (bottom - top < 4 || right - left < 4) {
              continue
            }

            let opacity = 1

            for (
              let ancestor: HTMLElement | null = element;
              ancestor;
              ancestor = ancestor.parentElement
            ) {
              opacity *= Number(getComputedStyle(ancestor).opacity)
            }

            if (opacity === 0) {
              const identity = element.dataset.task ?? element.dataset.column
              failures.push(`Transparent visible content: ${identity}`)
            }

            const painted = document.elementsFromPoint(
              (left + right) / 2,
              (top + bottom) / 2,
            )

            if (!painted.some(node => element === node || element.contains(node))) {
              failures.push(`Missing visible content: ${element.dataset.task ?? element.dataset.column}`)
            }
          }
        }

        const observer = new MutationObserver(records => {
          for (const record of records) {
            for (const removed of record.removedNodes) {
              if (original.some(node => removed.contains(node))) {
                failures.push('A column or card was detached during scrolling')
              }
            }
          }
        })
        observer.observe(
          workspace,
          {
            childList: true,
            subtree: true,
          },
        )
        const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => {
          sample()
          resolve()
        }))

        const travel = async ({
          element,
          horizontal,
        }: {
          element: HTMLElement
          horizontal: boolean
        }) => {
          const maximum = horizontal ? element.scrollWidth - element.clientWidth
            : element.scrollHeight - element.clientHeight
          const step = (horizontal ? element.clientWidth : element.clientHeight) / 2

          if (step === 0) {
            throw new Error('The scroller has no visible area')
          }

          const sweeps: {
            offset: number
            maximum: number
          }[][] = []

          for (const direction of [
            1,
            -1,
          ]) {
            const positions: {
              offset: number
              maximum: number
            }[] = []

            for (let distance = 0; distance <= maximum + step; distance += step) {
              const offset = Math.min(
                distance,
                maximum,
              )
              const position = direction === 1 ? offset : maximum - offset
              element.scrollTo({
                left: horizontal ? position : element.scrollLeft,
                top: horizontal ? element.scrollTop : position,
                behavior: 'instant',
              })
              await frame()
              positions.push({
                offset: horizontal ? element.scrollLeft : element.scrollTop,
                maximum: horizontal ? element.scrollWidth - element.clientWidth
                  : element.scrollHeight - element.clientHeight,
              })
            }

            sweeps.push(positions)
          }

          return {
            maximum,
            sweeps,
          }
        }

        const sideways = await travel({
          element: axis,
          horizontal: true,
        })
        column.closest<HTMLElement>('[data-column]')!.scrollIntoView({
          inline: 'start',
          behavior: 'instant',
        })
        await frame()
        const down = await travel({
          element: column,
          horizontal: false,
        })
        observer.disconnect()

        return {
          failures: [...new Set(failures)],
          columns: columns.length,
          cards: cards.length,
          sideways,
          down,
        }
      })
      expect(stability.columns).toBe(9)
      expect(stability.cards).toBe(69)
      expect(stability.failures).toEqual([])
      expect(stability.sideways.maximum).toBeGreaterThan(width)
      expect(stability.down.maximum).toBeGreaterThan(0)

      for (const travel of [
        stability.sideways,
        stability.down,
      ]) {
        expect(travel.sweeps[0]?.[0]?.offset).toBe(0)
        const forward = travel.sweeps[0]!.at(-1)!
        const backward = travel.sweeps[1]![0]!
        expect(forward.offset).toBeCloseTo(
          forward.maximum,
          0,
        )
        expect(backward.offset).toBeCloseTo(
          backward.maximum,
          0,
        )
        expect(travel.sweeps[1]?.at(-1)?.offset).toBe(0)
      }
    }

    await page.setViewportSize({
      width: 1440,
      height: 900,
    })
    await page.locator('.titan-chip[aria-current="page"]').click()
    await page.getByRole(
      'menuitem',
      { name: /^Project-7/ },
    ).click()
    await until({
      what: 'the requested project to be in view',
      check: () => workspace.locator('[data-column]').last()
        .evaluate(element => {
          const box = element.getBoundingClientRect()

          return box.left >= 0 && box.right <= innerWidth
        }),
    })
    const finalColumn = workspace.locator('[data-column]').last()
    await finalColumn.evaluate(column => {
      const axis = column.closest<HTMLElement>('.workspace-axis')

      if (!axis) {
        throw new Error('The project column has no horizontal scroller')
      }

      axis.style.width = `${column.getBoundingClientRect().width}px`
      axis.scrollLeft = 0
    })
    await page.locator('.titan-chip[aria-current="page"]').click()
    await page.getByRole(
      'menuitem',
      { name: /^Project-7/ },
    ).click()
    await until({
      what: 'the requested project to fit when it fills the scroller',
      check: () => finalColumn.evaluate(column => {
        const axis = column.closest<HTMLElement>('.workspace-axis')

        if (!axis) {
          return false
        }

        const left = axis.getBoundingClientRect().left + axis.clientLeft
        const bounds = column.getBoundingClientRect()

        return Math.abs(bounds.left - left) <= 1
          && Math.abs(bounds.right - left - axis.clientWidth) <= 1
      }),
    })
    await finalColumn.evaluate(column => {
      column.closest<HTMLElement>('.workspace-axis')?.style.removeProperty('width')
    })
    const unfoldingProject = workspace.locator(`[data-column="${columnOf({ path: projectPaths[0]! })}"]`)
    const expandedProjectWidth = await unfoldingProject.evaluate(element =>
      element.getBoundingClientRect().width)

    for (const item of [
      'Fold all projects',
      'Fold Titan',
    ]) {
      await page.locator('.titan-chip[aria-current="page"]').click()
      await page.getByRole(
        'menuitem',
        {
          name: item,
          exact: true,
        },
      ).click()
    }

    await page.locator('.titan-chip[aria-current="page"]').click()
    await page.getByRole(
      'menuitem',
      { name: /^Project-7/ },
    ).click()
    await until({
      what: 'the folded final project to unfold fully in view',
      check: () => workspace.locator('[data-column]').last()
        .evaluate(element => {
          const box = element.getBoundingClientRect()

          return box.width > 300 && box.left >= 0 && box.right <= innerWidth
        }),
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

    const assertRequestedTaskVisible = async () => {
      await until({
        what: 'the referenced task to receive focus',
        check: () => requested.evaluate(element => element.contains(document.activeElement)),
      })
      const hiddenFrames = await requested.evaluate(async element => {
        const frames: {
          left: number
          right: number
          visibleLeft: number
          visibleRight: number
        }[] = []
        const axis = element.closest<HTMLElement>('.workspace-axis')

        if (!axis) {
          throw new Error('The requested task has no horizontal scroller')
        }

        for (let frame = 0; frame < 10; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          const bounds = element.getBoundingClientRect()
          const scrollerLeft = axis.getBoundingClientRect().left + axis.clientLeft
          frames.push({
            left: bounds.left,
            right: bounds.right,
            visibleLeft: Math.max(
              0,
              scrollerLeft,
            ),
            visibleRight: Math.min(
              innerWidth,
              scrollerLeft + axis.clientWidth,
            ),
          })
        }

        return frames.filter(frame =>
          frame.left < frame.visibleLeft || frame.right > frame.visibleRight)
      })
      expect(hiddenFrames).toEqual([])
    }

    await assertRequestedTaskVisible()
    await page.evaluate(
      async ({
        titan,
        project,
        columnName,
        task,
        frames,
      }) => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }

        const workspace = document.querySelector<HTMLElement>(
          `[data-titan-workspace="${CSS.escape(titan)}"]`,
        )!
        const column = workspace.querySelector<HTMLElement>(`[data-column="${CSS.escape(columnName)}"]`)!
        const axis = workspace.closest<HTMLElement>('.workspace-axis')!
        const pastColumn = column.getBoundingClientRect().right
          - axis.getBoundingClientRect().left + 1
        axis.scrollTo({
          left: axis.scrollLeft + pastColumn,
          behavior: 'instant',
        })
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const foldedWidth = column.getBoundingClientRect().width
        dispatchEvent(new CustomEvent(
          'othrys:workspace-target',
          {
            detail: {
              titan,
              path: project,
            },
          },
        ))

        for (let frame = 0; frame < frames; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          const bounds = column.getBoundingClientRect()
          const width = bounds.width
          const outside = bounds.left < 0 || bounds.right > innerWidth

          if (width > foldedWidth + 1 && outside) {
            dispatchEvent(new CustomEvent(
              'othrys:workspace-target',
              {
                detail: {
                  titan,
                  id: task,
                },
              },
            ))

            return
          }
        }

        throw new Error('The project did not begin unfolding before the task request')
      },
      {
        titan: titan.id,
        project: projectPaths[0],
        columnName: columnOf({ path: projectPaths[0]! })!,
        task: referenced.id,
        frames: REVEAL_FRAMES,
      },
    )
    await until({
      what: 'the interrupted project to finish unfolding',
      check: () => unfoldingProject.evaluate(
        (
          element,
          width,
        ) =>
          Math.abs(element.getBoundingClientRect().width - width) <= 1,
        expandedProjectWidth,
      ),
    })
    await assertRequestedTaskVisible()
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
        name: 'Task updates',
        exact: true,
      },
    )

    const failPendingRead = async () => {
      const fail = await until({
        what: 'the older-page response to be pending',
        check: () => failOlder,
      })
      expect(await region.getAttribute('aria-busy')).toBe('true')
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
  'an open task fills its column height and follows a viewport resize',
  async () => {
    const titan = await othrys.titan()
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Read the worker chat',
      ],
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ cardHeights: { [created.card.id]: 440 } }),
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.getByRole(
      'button',
      {
        name: 'Read the worker chat',
        exact: true,
      },
    ).click()
    const card = page.locator('[data-task].selected')
    await card.waitFor()

    const fillsColumn = () => card.evaluate(element => {
      const column = element.closest<HTMLElement>('.column-cards')

      if (!column) {
        throw new Error('The open card is outside its project column')
      }

      const spacing = getComputedStyle(column)
      const padding = parseFloat(spacing.paddingTop) + parseFloat(spacing.paddingBottom)
      const available = column.clientHeight - padding

      return {
        available,
        height: element.getBoundingClientRect().height,
      }
    })
    const columnHeight = await until({
      what: 'the open card to fill its column',
      check: async () => {
        const {
          available,
          height,
        } = await fillsColumn()

        return Math.abs(height - available) <= 1 ? available : false
      },
    })
    await page.setViewportSize({
      width: 1440,
      height: 1100,
    })
    await until({
      what: 'the open card to fill the resized column',
      check: async () => {
        const {
          available,
          height,
        } = await fillsColumn()

        return height > columnHeight + 1 && available > columnHeight
          && Math.abs(height - available) <= 1
      },
    })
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
    const taskCard = page.locator(`[data-task="${task}"]`)
    const card = await taskCard.elementHandle()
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
    expect(Object.values(loadTitan({
      titanId: titan.id,
    }).state.cards).filter(card => card.title === 'One task, one card')
      .map(card => ({ id: card.id }))).toEqual([{ id: task }])
    await taskCard.locator('.card-agent[aria-label="Codex"]').waitFor()

    expect(await taskCard.evaluate(
      (
        element,
        original,
      ) => element === original,
      card,
    )).toBe(true)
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
  'closing a task keeps workspace wheel scrolling available',
  async () => {
    const titan = await othrys.titan()
    await addRevealProjects({ titan })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Scroll after closing',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const card = page.locator(`[data-titan-workspace="${titan.id}"] .card`)
    await card.locator('.card-open').click()
    await page.locator(`[data-titan-workspace="${titan.id}"] .card.selected`).waitFor()
    const scrollBeforeWheel = await card.evaluate(
      async (
        element,
        frames,
      ) => {
        const axis = element.closest<HTMLElement>('.workspace-axis')
        const column = element.closest<HTMLElement>('[data-column]')
        const close = element.querySelector<HTMLElement>('.card-open')

        if (!axis || !column || !close) {
          throw new Error('Could not find the card controls or workspace')
        }

        const expandedWidth = column.getBoundingClientRect().width
        let previousWidth = expandedWidth
        close.click()

        for (let frame = 0; frame < frames; frame++) {
          await new Promise(requestAnimationFrame)
          const width = column.getBoundingClientRect().width

          if (width < expandedWidth && width === previousWidth) {
            return axis.scrollLeft
          }

          previousWidth = width
        }

        throw new Error('the closing card never settled')
      },
      SCROLL_INPUT_FRAMES,
    )
    const shown = await card.boundingBox()

    if (!shown) {
      throw new Error('The closed card is hidden')
    }

    await page.mouse.move(
      shown.x + shown.width / 2,
      shown.y + shown.height / 2,
    )
    await page.mouse.wheel(
      40,
      0,
    )
    await until({
      what: 'the wheel to scroll the workspace',
      check: async () => await card.evaluate(element => {
        const axis = element.closest<HTMLElement>('.workspace-axis')

        if (!axis) {
          throw new Error('Could not find the workspace')
        }

        return axis.scrollLeft
      }) > scrollBeforeWheel + 10,
    })
  },
)

test(
  'Titan names and chat drafts keep pasted text readable in a narrow workspace',
  async () => {
    const titan = await othrys.titan()
    await chrome({ script: `await page.open(${JSON.stringify(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)});` })
    await chrome({
      args: [
        'emulate',
        '--viewport',
        '900x844',
      ],
    })
    onTestFinished(async () => {
      await chrome({ args: ['emulate'] })
    })
    const name = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const prose = [
      '--no-start',
      ...Array(32).fill('Every line remains readable in its field.'),
    ].join('\n')
    const result = JSON.parse(await chrome({
      script: `
    await page.wait('[data-titan-workspace="${titan.id}"] [aria-label="Reply to Titan"]');
    await page.click('[data-titan-workspace="${titan.id}"] .titan-title');
    const renameAtEmojiBoundary = await page.eval(() => {
      const field = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Titan name"]');
      field.select();
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', ${JSON.stringify(`${name.slice(1)}\n🐉`)});
      field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
      return field.value;
    });
    await page.eval(() => {
      const field = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Titan name"]');
      field.select();
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', ${JSON.stringify(name.split('').join('\n'))});
      field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    });
    const renameFits = await page.eval(() => { const field = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Titan name"]'); return field.scrollWidth <= field.clientWidth + 1 && field.scrollHeight <= field.clientHeight + 1; });
    await page.press('Enter');
    await page.wait('[data-titan-workspace="${titan.id}"] .titan-title[aria-label="Edit ${name}"]');
    ${fillComposer({
      selector: `[data-titan-workspace="${titan.id}"] [aria-label="Reply to Titan"]`,
      text: prose,
    })}
    await page.press('Shift+Enter');
    const chatDraft = await page.eval(() => {
      const field = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Reply to Titan"]');
      return {
        bounded: field.scrollHeight > field.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(field).overflowY) && field.getBoundingClientRect().height <= Math.min(innerHeight / 2, 480),
        text: field.textContent,
      };
    });
    ${fillComposer({
      selector: `[data-titan-workspace="${titan.id}"] [aria-label="Reply to Titan"]`,
      text: '',
    })}
    console.log(JSON.stringify({ renameAtEmojiBoundary, renameFits, chatDraft }));
  `,
    }))
    expect(result).toMatchObject({
      renameAtEmojiBoundary: name.slice(1),
      renameFits: true,
    })
    expect(result.chatDraft).toEqual({
      bounded: true,
      text: `${prose}\n\n`,
    })
  },
)

test(
  'an idea starts its worker from the Ideas column without a project, in a scratch folder of its own',
  async () => {
    const titan = await othrys.titan()
    await chrome({
      script: `
    await page.open(${JSON.stringify(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)});
    await page.wait('[data-titan-workspace="${titan.id}"] [aria-label="New task in Ideas"]');
    await page.click('[data-titan-workspace="${titan.id}"] [aria-label="New task in Ideas"]');
    await page.fill('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Task title"]', 'Sketch an idea');
    ${fillComposer({
      selector: `[data-titan-workspace="${titan.id}"] .task-create [aria-label="Description"]`,
      text: 'Sketch the idea',
    })}
    await page.wait('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Start worker"]:not(:disabled)', 5000);
    await page.click('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Start worker"]');
  `,
    })
    const task = await until({
      what: 'the idea to start a worker',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.cards)
        .find(card => card.title === 'Sketch an idea' && card.agent),
    })
    expect(task.project).toBeUndefined()
    expect(task.agent!.cwd).toBe(realpathSync(join(
      process.env.OTHRYS_HOME!,
      'runtime',
      'tasks',
      task.id,
      'scratch',
    )))
  },
)

test(
  'saving a task leaves its card closed and its writing fields readable',
  async () => {
    const titan = await othrys.titan()
    await chrome({ script: `await page.open(${JSON.stringify(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)});` })
    await chrome({
      args: [
        'emulate',
        '--viewport',
        '390x844',
      ],
    })
    onTestFinished(async () => {
      await chrome({ args: ['emulate'] })
    })
    const title = 'Keep this task closed while its complete title wraps and stays readable throughout the narrow project column'
    const prose = [
      '--no-start',
      ...Array(32).fill('Every line remains readable in its field.'),
    ].join('\n')
    const result = JSON.parse(await chrome({
      script: `
    await page.wait('[data-titan-workspace="${titan.id}"] [aria-label="New task in Ideas"]');
    await page.click('[data-titan-workspace="${titan.id}"] [aria-label="New task in Ideas"]');
    const titleHeight = await page.eval(() => document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Task title"]').getBoundingClientRect().height);
    await page.fill('[data-titan-workspace="${titan.id}"] [aria-label="Task title"]', ${JSON.stringify(title.slice('Keep'.length))});
    await page.eval(() => {
      const field = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Task title"]');
      field.setSelectionRange(0, 0);
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'Ke\\nep');
      field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    });
    await page.press('Shift+Enter');
    ${fillComposer({
      selector: `[data-titan-workspace="${titan.id}"] [aria-label="Description"]`,
      text: 'A'.repeat(MAX_BRIEF_LENGTH + 1),
    })}
    await page.wait('[data-titan-workspace="${titan.id}"] .task-create button:disabled');
    const canSaveOversizedDescription = await page.eval(() => {
      const form = document.querySelector('[data-titan-workspace="${titan.id}"] .task-create');
      return Array.from(form.querySelectorAll('button')).some(button => button.getAttribute('aria-label') === 'Save task' && !button.disabled);
    });
    if (canSaveOversizedDescription) throw new Error('Save task accepts an oversized description');
    ${fillComposer({
      selector: `[data-titan-workspace="${titan.id}"] [aria-label="Description"]`,
      text: prose,
    })}
    await page.press('Shift+Enter');
    const fields = await page.eval(() => {
      const title = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Task title"]');
      const description = document.querySelector('[data-titan-workspace="${titan.id}"] [aria-label="Description"]');
      return { titleHeight: title.getBoundingClientRect().height, titleFits: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1, titleAfterShiftEnter: title.value, pasteCaret: title.selectionStart, askGrows: description.scrollHeight <= description.clientHeight + 1 && description.getBoundingClientRect().height > innerHeight / 2, multiLine: description.textContent.endsWith('\\n') };
    });
    const reachability = await page.eval(async () => {
      const form = document.querySelector('[data-titan-workspace="${titan.id}"] .task-create');
      const surface = form.closest('.project-cards');
      surface.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      surface.scrollTo({ top: surface.scrollHeight, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(resolve));
      const bounds = surface.getBoundingClientRect();
      const top = Math.max(bounds.top, 0);
      const bottom = Math.min(bounds.bottom, innerHeight);
      const ask = form.querySelector('[aria-label="Description"]');
      const askBounds = ask.getBoundingClientRect();
      const style = getComputedStyle(ask);
      const lineHeight = parseFloat(style.lineHeight);
      const lineBottom = askBounds.bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
      const askHit = document.elementFromPoint(askBounds.left + askBounds.width / 2, lineBottom - lineHeight / 2);
      const save = [...form.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === 'Save task');
      const button = save.getBoundingClientRect();
      const saveHit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
      return {
        askEndVisible: lineBottom <= bottom && lineBottom - lineHeight >= top && askHit === ask,
        saveReachable: getComputedStyle(surface).overflowY === 'auto' && surface.scrollHeight > surface.clientHeight && button.top >= top && button.bottom <= bottom && save.contains(saveHit),
      };
    });
    await page.eval(() => {
      const save = [...document.querySelectorAll('[data-titan-workspace="${titan.id}"] .task-create button')].find(button => button.getAttribute('aria-label') === 'Save task');
      if (!save || save.disabled) throw new Error('Save task is unavailable');
      save.click();
    });
    await page.wait('[data-titan-workspace="${titan.id}"]:not(:has(.task-create)) .card-open');
    const card = await page.eval(() => {
      const card = document.querySelector('[data-titan-workspace="${titan.id}"] .card-open');
      const form = document.querySelector('[data-titan-workspace="${titan.id}"] .task-create');
      return { id: card.closest('[data-task]').dataset.task, expanded: card.getAttribute('aria-expanded'), column: card.closest('[data-column]').dataset.column, title: card.textContent, formClosed: form === null, focusLabel: document.activeElement?.getAttribute('aria-label') };
    });
    console.log(JSON.stringify({ fields: { ...fields, ...reachability, titleGrows: fields.titleHeight > titleHeight }, card }));
  `,
    }))
    expect(result.fields).toMatchObject({
      titleFits: true,
      titleGrows: true,
      pasteCaret: 'Keep'.length,
      titleAfterShiftEnter: title,
      askGrows: true,
      askEndVisible: true,
      saveReachable: true,
      multiLine: true,
    })
    expect(result.card).toEqual({
      id: expect.any(String),
      expanded: 'false',
      column: 'ideas',
      title,
      formClosed: true,
      focusLabel: 'Ideas',
    })
    const saved = await titan.task({
      key: result.card.id,
    })
    const initialDescription = await chrome({
      script: `
    await page.click('[data-titan-workspace="${titan.id}"] .card-open');
    await page.wait('dialog.task-modal .card.selected');
    await page.click('dialog.task-modal .card.selected [role="tab"][id$="-tab-activity"]');
    await page.click('dialog.task-modal .card.selected [role="tab"][id$="-tab-chat"]');
    await page.eval(() => document.querySelector('dialog.task-modal .card.selected').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    await page.wait('dialog.task-modal [aria-label="Edit task"]');
    await page.click('dialog.task-modal [aria-label="Edit task"]');
    await page.wait('.task-editor [aria-label="Description"]');
    console.log(await page.eval(() => JSON.stringify(document.querySelector('.task-editor [aria-label="Description"]').textContent)));
  `,
    })
    expect(JSON.parse(initialDescription)).toBe(`${prose}\n\n`)
    const editedDescription = `${prose}\nExplain the empty state and its next action.\n`
    await chrome({
      script: `
    ${fillComposer({
      selector: '.task-editor [aria-label="Description"]',
      text: 'A'.repeat(MAX_BRIEF_LENGTH + 1),
    })}
    await page.wait('.task-editor p.muted');
    await page.eval(() => document.querySelector('dialog.task-modal .card.selected .card-state').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    if (!await page.eval(() => !!document.querySelector('.task-editor'))) throw new Error('Leaving closed an edit that cannot be saved');
    ${fillComposer({
      selector: '.task-editor [aria-label="Description"]',
      text: editedDescription,
    })}
    await page.eval(() => document.querySelector('dialog.task-modal .card.selected .card-state').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await page.wait('dialog.task-modal .card.selected .card-panel');
  `,
    })
    await until({
      what: 'the saved description edit',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          saved.id,
          '--full',
        ],
      })).task.brief === editedDescription,
    })
    expect(await chrome({
      script: `
    await page.click('dialog.task-modal [role="tab"][id$="-tab-context"]');
    console.log(await page.eval(() => document.querySelector('dialog.task-modal [aria-label="Description"].card-section')?.textContent));
    await page.click('dialog.task-modal [aria-label="Close"]');
  `,
    })).toContain('Explain the empty state and its next action.')
    const repositories = await addRevealProjects({ titan })
    await titan.owner({
      args: [
        'project',
        'group',
        'Export',
        ...repositories,
      ],
    })
    const existing = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Existing export',
        '--project',
        repositories[0]!,
      ],
    })
    const group = loadTitan({ titanId: titan.id }).state.projects![0]!.group!.id
    await chrome({
      script: `
    await page.click('[data-titan-workspace="${titan.id}"] [aria-label="New task in Export"]');
    await page.fill('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Task title"]', 'First grouped export');
    await page.click('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Repository"]');
    await page.click('[data-titan-workspace="${titan.id}"] .task-create [role="option"][aria-label="${columnOf({ path: repositories[1]! })}"]');
    await page.eval(() => [...document.querySelectorAll('[data-titan-workspace="${titan.id}"] .task-create button')].find(button => button.getAttribute('aria-label') === 'Save task').click());
    await page.wait('[data-column="${group}"] [data-task]:not([data-task="${existing.card.id}"]) .card-open');
    await page.click('[data-titan-workspace="${titan.id}"] [aria-label="New task in Export"]');
    const remembered = await page.eval(() => document.querySelector('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Repository"]').textContent);
    if (!remembered.includes(${JSON.stringify(columnOf({ path: repositories[1]! }))})) throw new Error('The grouped column forgot its last project: ' + remembered);
    await page.click('[data-titan-workspace="${titan.id}"] .task-create [aria-label="Close"]');
    console.log(await page.eval(() => JSON.stringify([...document.querySelectorAll('[data-column="${group}"] [data-task]')].map(card => card.dataset.task))));
  `,
    }).then(ordered => {
      expect(JSON.parse(ordered).at(-1)).toBe(existing.card.id)
    })
  },
)

test(
  'a folded Titan keeps one upright strip that unfolds it, and folded project columns keep their marks aligned',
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

    onTestFinished(async () => {
      turn.release()
      await chrome({ args: ['emulate'] })
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'fold-running',
        '--in-place',
      ],
    })
    await chrome({ script: `await page.open(${JSON.stringify(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)});` })
    await chrome({
      args: [
        'emulate',
        '--viewport',
        '1440x900',
      ],
    })
    const workspace = `[data-titan-workspace="${titan.id}"]`
    const uprightCounts = `({ roots }) => ['.waiting-count', '.running-count > span'].every(selector => {
        const counts = roots.flatMap(root => [...root.querySelectorAll(selector)]);
        return counts.length > 0 && counts.every(count =>
          count.getBoundingClientRect().width > 0 && getComputedStyle(count).writingMode === 'horizontal-tb'
        );
      })`

    const fold = ({ item }: { item: string }) => chrome({
      script: `
    await page.click('.titan-chip[aria-current="page"]');
    await page.wait('[role="menu"] [role="menuitem"]');
    await page.eval(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(item => (item.getAttribute('aria-label') ?? item.textContent) === ${JSON.stringify(item)}).click());
  `,
    })

    const expandedWorkspaceWidth = Number(await chrome({
      script: `
    await page.wait('${workspace} [data-column] .running-count');
    await page.wait('${workspace} [data-column] .waiting-count');
    console.log(await page.eval(() => document.querySelector('${workspace}').getBoundingClientRect().width));
  `,
    }))
    await fold({ item: 'Fold Titan' })
    const strip = JSON.parse(await chrome({
      script: `
    await page.wait('${workspace} [aria-label="Unfold Titan"]');
    console.log(await page.eval(async () => {
      const workspace = document.querySelector('${workspace}');
      const strip = workspace.querySelector('[aria-label="Unfold Titan"]');
      const box = workspace.getBoundingClientRect();
      const marks = [...strip.querySelectorAll('.titan-label, .waiting-count, .running-count > *')].map(mark => mark.getBoundingClientRect());
      const center = (box.left + box.right) / 2;
      return JSON.stringify({
        thin: box.width <= 60,
        bodyHidden: workspace.querySelector('main').getClientRects().length === 0,
        upright: (${uprightCounts})({ roots: [strip] }),
        aligned: marks.length === 4 && marks.every(mark => Math.abs((mark.left + mark.right) / 2 - center) <= 1),
        contained: marks.every(mark => mark.left >= box.left && mark.right <= box.right),
      });
    }));
  `,
    }))
    expect(strip).toEqual({
      thin: true,
      bodyHidden: true,
      upright: true,
      aligned: true,
      contained: true,
    })
    const columns = JSON.parse(await chrome({
      script: `
    await page.click('${workspace} [aria-label="Unfold Titan"]');
    await page.wait('${workspace} main .project-column');
    console.log(await page.eval(async () => {
      const workspace = document.querySelector('${workspace}');
      await new Promise(requestAnimationFrame);
      return JSON.stringify({ unfolded: workspace.getBoundingClientRect().width === ${expandedWorkspaceWidth} });
    }));
  `,
    }))
    expect(columns).toEqual({ unfolded: true })
    await fold({ item: 'Fold all projects' })
    const folded = JSON.parse(await chrome({
      script: `
    await page.wait('${workspace} [aria-label="Unfold Ideas"]');
    console.log(await page.eval(async () => {
      await new Promise(requestAnimationFrame);
      const workspace = document.querySelector('${workspace}');
      const columns = [...workspace.querySelectorAll('.project-column')];
      const folded = columns.length === 5 && columns.every(column => {
        const box = column.getBoundingClientRect();
        const center = (box.left + box.right) / 2;
        const marks = [...column.querySelectorAll('.project-column-heading button > svg, .project-column-heading button > strong, .waiting-count, .running-count > *')];
        const cards = column.querySelector('.column-cards');
        return box.width > 0 && box.width <= 49 && cards.getClientRects().length === 0 && marks.length > 0 && marks.every(mark => {
          const bounds = mark.getBoundingClientRect();
          return bounds.left >= box.left && bounds.right <= box.right && Math.abs((bounds.left + bounds.right) / 2 - center) <= 1;
        });
      });
      return JSON.stringify({ folded, upright: (${uprightCounts})({ roots: columns }) });
    }));
  `,
    }))
    expect(folded).toEqual({
      folded: true,
      upright: true,
    })
  },
)

test(
  'open columns fill the board on a wide screen, whichever ones are folded',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'Fill project' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 2560,
        height: 900,
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await workspace.locator(`[data-column="${columnOf({ path: project })}"]`).waitFor()
    const columns = [
      'ideas',
      columnOf({ path: project })!,
    ]
    const setView = ({ folds }: { folds: object }) => titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ workspace: folds }),
      ],
    })
    const gap = () => workspace.evaluate(element => {
      const style = getComputedStyle(element)
      const inner = element.getBoundingClientRect().right
        - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
      const edges = [...element.querySelectorAll('.workspace-chat, [data-column]')]
        .map(column => column.getBoundingClientRect().right)

      return inner - Math.max(...edges)
    })

    await setView({
      folds: {
        foldedProjects: Object.fromEntries(columns.map(id => [
          id,
          true,
        ])),
      },
    })
    await until({
      what: 'the chat to fill the board beside folded projects',
      check: async () => await workspace.locator('[data-column].folded').count() === columns.length
        && Math.abs(await gap()) <= 1,
    })
    const chat = workspace.locator('.titan-chat')
    const filled = await chat.evaluate(element => element.getBoundingClientRect().width)
    const separator = workspace.getByRole(
      'separator',
      { name: 'Resize Titan panel' },
    )
    const savedWidth = await separator.getAttribute('aria-valuenow')
    const handle = await separator.boundingBox()

    if (!handle) {
      throw new Error('The Titan resize handle is hidden')
    }

    const handleX = handle.x + handle.width / 2
    const handleY = handle.y + handle.height / 2
    await page.mouse.move(
      handleX,
      handleY,
    )
    await page.mouse.down()
    await page.mouse.move(
      handleX - 40,
      handleY,
    )
    await until({
      what: 'the filled chat to narrow during a resize',
      check: async () => Math.round(await chat.evaluate(element =>
        element.getBoundingClientRect().width) - filled) === -40,
    })
    await page.mouse.move(
      handleX + 40,
      handleY,
    )
    await until({
      what: 'the filled chat to follow the resize handle',
      check: async () => Math.round(await chat.evaluate(element =>
        element.getBoundingClientRect().width) - filled) === 40,
    })
    await page.mouse.move(
      handleX,
      handleY,
    )
    await page.mouse.up()
    await until({
      what: 'a drag back to its start to leave the chat as it was',
      check: async () => await separator.getAttribute('aria-valuenow') === savedWidth
        && Math.abs(await chat.evaluate(element =>
          element.getBoundingClientRect().width) - filled) < 1,
    })

    await setView({
      folds: {
        chatCollapsed: true,
        foldedProjects: Object.fromEntries(columns.map(id => [
          id,
          false,
        ])),
      },
    })
    await until({
      what: 'the open projects to fill the board beside the folded chat',
      check: async () => await workspace.locator('.workspace-chat.collapsed').count() === 1
        && await workspace.locator('[data-column].folded').count() === 0
        && Math.abs(await gap()) <= 1,
    })
  },
)

test(
  'the whole right edge of the Titan panel and of a column resizes it',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'Edge project' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 900,
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    await workspace.locator(`[data-column="${columnOf({ path: project })}"]`).waitFor()
    const edges = [
      {
        panel: workspace.locator('.titan-chat'),
        name: 'Resize Titan panel',
        edge: 'top',
      },
      {
        panel: workspace.locator(`[data-column="${columnOf({ path: project })}"]`),
        name: 'Resize Edge project',
        edge: 'bottom',
      },
    ]

    const requestedWidths = new Map<string, number>()

    for (const {
      panel,
      name,
      edge,
    } of edges) {
      const separator = workspace.getByRole(
        'separator',
        { name },
      )
      const box = await panel.boundingBox()

      if (!box) {
        throw new Error(`${name} has no panel`)
      }

      const dragDistance = 40
      const expectedWidth = Math.round(box.width) - dragDistance
      requestedWidths.set(
        name,
        expectedWidth,
      )
      const x = box.x + box.width - 0.5
      const y = edge === 'top' ? box.y + 0.5 : box.y + box.height - 0.5
      const lineColor = () => separator.evaluate(element =>
        getComputedStyle(
          element,
          '::after',
        ).backgroundColor)
      const restingColor = await lineColor()
      await page.mouse.move(
        x,
        y,
      )
      await until({
        what: `${name} to highlight on hover`,
        check: async () => await lineColor() !== restingColor,
      })
      await page.mouse.down()
      await page.mouse.move(
        x - dragDistance,
        y,
      )
      await until({
        what: `a drag far from the middle of the edge to narrow ${name}`,
        check: async () => Math.round(await panel.evaluate(element =>
          element.getBoundingClientRect().width)) === expectedWidth,
      })
      await page.mouse.up()
      await until({
        what: `${name} to retain the requested width after release`,
        check: async () => await separator.getAttribute('aria-valuenow') === String(expectedWidth),
      })
      await page.mouse.move(
        0,
        0,
      )
      await until({
        what: `${name} to stop highlighting once the mouse leaves after a drag`,
        check: async () => await lineColor() === restingColor,
      })
      await page.keyboard.press('Tab')
      const resizedBox = await panel.boundingBox()

      if (!resizedBox) {
        throw new Error(`${name} has no resized panel`)
      }

      const resizedX = resizedBox.x + resizedBox.width - 0.5
      const resizedY = edge === 'top' ? resizedBox.y + 0.5 : resizedBox.y + resizedBox.height - 0.5
      await page.mouse.move(
        resizedX,
        resizedY,
      )
      await page.mouse.down()
      await page.mouse.up()
      await until({
        what: `${name} to receive focus from the click`,
        check: () => separator.evaluate(element => element === document.activeElement),
      })
      await page.mouse.move(
        0,
        0,
      )
      await until({
        what: `${name} to stop highlighting once the mouse leaves after a click`,
        check: async () => await lineColor() === restingColor,
      })
    }

    for (const { name } of edges) {
      const separator = workspace.getByRole(
        'separator',
        { name },
      )
      await separator.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await until({
        what: `${name} to show the edge highlight on keyboard focus`,
        check: async () => await separator.evaluate(element => {
          const color = getComputedStyle(
            element,
            '::after',
          ).backgroundColor

          return element.matches(':focus-visible') && color !== 'rgba(0, 0, 0, 0)'
        }),
      })
    }

    await page.reload()

    for (const [
      name,
      width,
    ] of requestedWidths) {
      const separator = workspace.getByRole(
        'separator',
        { name },
      )
      await until({
        what: `${name} to restore the saved width after reload`,
        check: async () => await separator.getAttribute('aria-valuenow') === String(width),
      })
    }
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
    await summary.getByText(/^\$0\.00 worker cost( · [\d.,]+[km]? tokens)? · Done in /).waitFor()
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
      { name: /^Worker agent: / },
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
    expect(await hint.innerText()).toMatch(/^Worker agent: /)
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

    if (await title.getAttribute('aria-expanded') !== 'true') {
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
      const outside = workspace.locator('[data-column="ideas"]')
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
          name: 'Description',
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
      await outside.click({
        position: {
          x: 20,
          y: 200,
        },
      })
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
      await outside.click({
        position: {
          x: 20,
          y: 200,
        },
      })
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
  'a new card keeps what was typed through a reload, a dropped save and a refused one, and saves once',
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
    let next: 'drop' | 'refuse' | 'pass' = 'pass'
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
          name: 'Description',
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
          name: 'Description',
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
  'a new card keeps its text in its own Titan when another Titan opens the same column',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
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

      const openIdeas = async () => {
        const button = workspace.getByRole(
          'button',
          {
            name: 'New task in Ideas',
            exact: true,
          },
        )
        await button.waitFor()

        if (!await form.count()) {
          await button.click()
        }
      }

      await openIdeas()
      await title.fill('Only in the first Titan')
      await form.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${other.id}/`)
      await openIdeas()
      expect(await title.inputValue()).toBe('')
      expect(await page.locator(`[data-titan-workspace="${titan.id}"] .task-create`).count()).toBe(0)

      await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)
      await openIdeas()
      await expect.poll(() => title.inputValue()).toBe('Only in the first Titan')
    } finally {
      await page.context().close()
    }
  },
)

test(
  'a saved card edits in place, saves on leaving and starts with the agent its menu names',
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
    let refuseStart = true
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
              const promptStart = sent.name === 'task' && sent.args?.[0] === 'send'
                && sent.args.includes('--text=Start with the list page.')

              if (promptStart && refuseStart) {
                refuseStart = false
                socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'CONFLICT',
                  error: 'Synthetic start refused',
                  saved: false,
                }))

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
      expect(await promptedCard.innerText()).toContain('Let readers save books.')

      await button({
        within: promptedCard,
        name: 'Edit title and description',
      }).click()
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
        name: 'More start options',
      }).click()
      await page.getByRole(
        'menu',
        { name: 'Start options' },
      ).getByRole(
        'button',
        { name: 'Start with a prompt' },
      )
        .click()
      expect(await promptedCard.getByLabel('Start context').innerText()).toBe(`Let readers save books. · ${columnOf({ path: folder })} memory`)
      await promptedCard.getByRole(
        'textbox',
        {
          name: 'Initial prompt',
          exact: true,
        },
      ).fill('Start with the list page.')
      const promptField = promptedCard.getByRole(
        'textbox',
        {
          name: 'Initial prompt',
          exact: true,
        },
      )
      await button({
        within: promptedCard,
        name: 'Start agent',
      }).click()
      await expect.poll(() => promptField.innerText()).toBe('Start with the list page.')
      expect(refuseStart).toBe(false)
      await button({
        within: promptedCard,
        name: 'Start agent',
      }).click()

      const plainCard = cardOf({ id: plain.id })
      await button({
        within: plainCard,
        name: 'More start options',
      }).click()
      const startItem = page.getByRole(
        'menu',
        { name: 'Start options' },
      ).getByRole('button')
        .first()
      expect(await startItem.innerText()).toMatch(/^Start · \S/)
      await startItem.click()

      for (const {
        id,
        brief,
        prompt,
      } of [
          {
            id: prompted.id,
            brief: 'Let readers save books.',
            prompt: 'Start with the list page.',
          },
          {
            id: plain.id,
            brief: 'Group saved books by shelf.',
          },
        ]) {
        const started = await until({
          what: 'the saved card to start',
          check: () => loadTitan({ titanId: titan.id }).state.cards[id]?.agent,
        })
        const worker = await titan.agent({ cwd: started.cwd })
        await until({
          what: 'the first message to reach the worker',
          check: () => worker.answered === 1,
        })
        const opening = worker.received[0] ?? ''
        expect(opening.split(brief)).toHaveLength(2)

        if (prompt) {
          expect(opening.indexOf(brief)).toBeLessThan(opening.indexOf(prompt))
        }
      }
    } finally {
      await page.context().close()
    }
  },
)

test(
  'identity probe (throwaway)',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    try {
      const dump = async ({ label }: { label: string }) => console.log(`IDENTITY-PROBE ${label} ${JSON.stringify(await page.evaluate(() => ({
        meta: document.querySelector('meta[name=othrys-titan]')?.getAttribute('content'),
        keys: Object.keys(sessionStorage).map(key => [key.slice(0, 160), (sessionStorage.getItem(key) ?? '').slice(0, 120)]),
      })))}`)

      for (const id of [titan.id, other.id]) {
        await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${id}/`)
        const workspace = page.locator(`[data-titan-workspace="${id}"]`)
        await workspace.getByRole('button', { name: 'New task in Ideas', exact: true }).click()
        await workspace.locator('.task-create').waitFor()
        await page.waitForTimeout(500)
        await dump({ label: id })
      }

      await page.reload()
      await page.waitForTimeout(1000)
      await dump({ label: 'after-reload' })
    } finally {
      await page.context().close()
    }
  },
)

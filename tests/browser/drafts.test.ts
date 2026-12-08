import { draftsDir } from '#titan/drafts/files.ts'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { logsDir } from '#core/diagnostics.ts'
import { beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { TITAN_CARD } from '#titan/identity.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})
const composerOf = ({ page }: { page: Page }) => page.locator('[data-titan-workspace][data-active=true]').getByRole(
  'textbox',
  {
    name: 'Reply to Titan',
    exact: true,
  },
)

test(
  'two isolated devices share drafts, recover offline edits after reload, and sending clears every device',
  async () => {
    const titan = await othrys.titan()
    let transmitting = true
    const phone = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              if (transmitting) {
                server.send(message)
              }
            })
          },
        )
      },
    })
    const laptop = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const phoneComposer = composerOf({ page: phone })
    const laptopComposer = composerOf({ page: laptop })
    await phoneComposer.fill('Start on the phone')
    await expect.poll(() => laptopComposer.innerText()).toBe('Start on the phone')
    await laptopComposer.fill('Continue on the laptop')
    await expect.poll(() => phoneComposer.innerText()).toBe('Continue on the laptop')
    await phone.reload()
    await expect.poll(() => phoneComposer.innerText()).toBe('Continue on the laptop')

    const path = join(
      draftsDir({ titanId: titan.id }),
      `${encodeURIComponent(TITAN_CARD)}.json`,
    )
    const saved = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
    writeFileSync(
      path,
      JSON.stringify({
        ...saved,
        text: 'Edited directly in the draft file',
      }),
    )
    await expect.poll(() => phoneComposer.innerText()).toBe('Edited directly in the draft file')
    await expect.poll(() => laptopComposer.innerText()).toBe('Edited directly in the draft file')

    transmitting = false
    await phone.context().setOffline(true)
    await phoneComposer.fill('Offline phone edit')
    await until({
      what: 'offline draft cache',
      check: () => phone.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((
          resolve,
          reject,
        ) => {
          const request = indexedDB.open(
            'othrys-composer-drafts',
            1,
          )
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const drafts = await new Promise<{ text: string }[]>((
          resolve,
          reject,
        ) => {
          const request = database.transaction('drafts').objectStore('drafts')
            .getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        database.close()

        return drafts.some(draft => draft.text === 'Offline phone edit')
      }),
    })
    expect(await laptopComposer.innerText()).toBe('Edited directly in the draft file')
    await phone.evaluate(
      ({ key }) => localStorage.setItem(
        key,
        JSON.stringify({
          id: 'recovery-note',
          messageId: 'older-message',
          block: 0,
          offset: 0,
          quote: 'an older reply',
          text: 'Keep recovery text too',
        }),
      ),
      { key: `othrys:${titan.id}:comments:${encodeURIComponent(TITAN_CARD)}:recovery-note` },
    )
    const phoneUrl = phone.url()
    await phone.goto('about:blank')
    transmitting = true
    await phone.context().setOffline(false)
    await phone.goto(phoneUrl)
    await expect.poll(() => phoneComposer.innerText()).toBe('Offline phone edit')
    await expect.poll(() => laptopComposer.innerText()).toBe('Offline phone edit')
    await until({
      what: 'recovered text together with migrated comment',
      check: () => {
        const draft = othrys.home().scopes[titan.id]?.drafts[TITAN_CARD]

        return draft?.text === 'Offline phone edit' && draft.comments.some(comment => comment.text === 'Keep recovery text too')
      },
    })

    await laptop.locator('[data-titan-workspace][data-active=true]').getByRole(
      'button',
      {
        name: 'Send reply',
        exact: true,
      },
    )
      .click()
    await expect.poll(() => phoneComposer.innerText()).toBe('')
    await phone.reload()
    await expect.poll(() => phoneComposer.innerText()).toBe('')
    await until({
      what: 'cleared draft on disk and socket',
      check: () => othrys.home().scopes[titan.id]?.drafts[TITAN_CARD]?.text === '',
    })
  },
)

test(
  'a refused background save logs its failure and keeps the composer editable without an error banner',
  async () => {
    const titan = await othrys.titan()
    const blocked = join(
      draftsDir({ titanId: titan.id }),
      `${encodeURIComponent(TITAN_CARD)}.json`,
    )
    mkdirSync(
      blocked,
      { recursive: true },
    )
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const composer = composerOf({ page })
    await composer.fill('Keep this draft')
    await until({
      what: 'failed draft save logged',
      check: () => readdirSync(logsDir()).filter(file => file.endsWith('.jsonl'))
        .some(file => {
          const lines = readFileSync(
            join(
              logsDir(),
              file,
            ),
            'utf8',
          )

          return lines.split('\n').some(line => line.includes('"operation":"page.draft-save"')
            && line.includes(`"titanId":"${titan.id}"`))
        }),
    })
    expect(await composer.innerText()).toBe('Keep this draft')
    expect(await page.getByText(
      /EISDIR|ENOTDIR|illegal operation|rename.*drafts/,
      { exact: true },
    ).count()).toBe(0)
    await composer.fill('Still editable')
    expect(await composer.innerText()).toBe('Still editable')
    rmSync(
      blocked,
      { recursive: true },
    )
  },
)

test(
  'task text and the latest migrated comment reach a second device and remain cleared after send and reload',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'draft-worker',
        '--title',
        'Draft worker',
      ],
    })
    const card = await titan.task({ key: 'draft-worker' })
    const phone = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const origin = new URL(phone.url()).origin
    const installation = await phone.locator('meta[name=othrys-installation]').getAttribute('content')
    const legacyList = `${origin}:${installation}:${titan.id}:${card.id}:comments`
    const legacyKey = `${legacyList}:${encodeURIComponent(TITAN_CARD)}:legacy-note`
    await phone.evaluate(
      ({
        key,
        list,
        chat,
      }) => {
        const comment = {
          id: 'legacy-note',
          messageId: 'older-message',
          block: 0,
          offset: 0,
          quote: 'an older reply',
          text: 'Keep this note',
        }
        localStorage.setItem(
          key,
          JSON.stringify(comment),
        )
        localStorage.setItem(
          list,
          JSON.stringify({
            [chat]: [
              {
                ...comment,
                text: 'Older revision',
              },
            ],
          }),
        )
      },
      {
        key: legacyKey,
        list: legacyList,
        chat: TITAN_CARD,
      },
    )
    const laptop = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    for (const page of [
      phone,
      laptop,
    ]) {
      await page.locator(`[data-task="${card.id}"] .card-open`).click()
    }

    const taskComposer = ({ page }: { page: Page }) => page.locator(`[data-task="${card.id}"]`).getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await until({
      what: 'migrated comment in server draft',
      check: () => othrys.home().scopes[titan.id]?.drafts[card.id]?.comments[0]?.text === 'Keep this note',
    })
    await expect.poll(() => phone.evaluate(
      ({ key }) => localStorage.getItem(key),
      { key: legacyKey },
    )).toBeNull()
    await taskComposer({ page: phone }).fill('Task draft from phone')
    await expect.poll(() => taskComposer({ page: laptop }).innerText()).toBe('Task draft from phone')
    await laptop.locator(`[data-task="${card.id}"]`).getByRole(
      'button',
      {
        name: 'Send to worker',
        exact: true,
      },
    )
      .click()
    await expect.poll(() => taskComposer({ page: phone }).innerText()).toBe('')
    await until({
      what: 'task draft and comments cleared',
      check: () => {
        const draft = othrys.home().scopes[titan.id]?.drafts[card.id]

        return draft?.text === '' && draft.comments.length === 0
      },
    })
    await phone.reload()
    await expect.poll(() => taskComposer({ page: phone }).innerText()).toBe('')
    expect(othrys.home().scopes[titan.id].drafts[card.id].comments).toEqual([])
  },
)

test(
  'a task-creation prompt survives reload on its own device and clears after Save task',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await workspace.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Keep a local form')
    const description = workspace.getByRole(
      'textbox',
      {
        name: 'Description',
        exact: true,
      },
    )
    await description.fill('An unsent creation prompt')
    await until({
      what: 'creation prompt persisted',
      check: () => Object.values(othrys.home().scopes[titan.id]?.drafts ?? {}).some(draft => draft.text === 'An unsent creation prompt'),
    })
    await page.reload()
    await expect.poll(() => description.innerText()).toBe('An unsent creation prompt')
    await workspace.getByRole(
      'button',
      {
        name: 'Save task',
        exact: true,
      },
    ).click()
    await until({
      what: 'saved creation prompt cleared',
      check: () => Object.values(othrys.home().scopes[titan.id]?.drafts ?? {}).every(draft => draft.text !== 'An unsent creation prompt'),
    })
  },
)

test(
  'a draft typed into a provisional task follows its confirmed chat identity',
  async () => {
    const titan = await othrys.titan()
    let releaseCreate: (() => void) | undefined
    const phone = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(message.toString())

              if (request.name === 'task' && request.args?.[0] === 'create') {
                releaseCreate = () => server.send(message)

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const laptop = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = phone.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await workspace.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Draft through confirmation')
    await workspace.getByRole(
      'button',
      {
        name: 'Save task',
        exact: true,
      },
    ).click()
    const pending = workspace.locator('[data-task]').filter({
      has: phone.getByText(
        'Draft through confirmation',
        { exact: true },
      ),
    })
    await pending.locator('.card-open').click()
    const temporaryId = await pending.getAttribute('data-task')

    if (!temporaryId) {
      throw new Error('The provisional task has no identity')
    }

    const field = pending.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await field.fill('Typed before confirmation')
    const mountedField = await field.elementHandle()
    await until({
      what: 'held task creation',
      check: () => !!releaseCreate,
    })

    if (!releaseCreate) {
      throw new Error('Task creation was not held')
    }

    releaseCreate()
    await until({
      what: 'confirmed task identity',
      check: () => !!othrys.home().scopes[titan.id]?.state.keys[temporaryId],
    })
    const confirmedId = othrys.home().scopes[titan.id].state.keys[temporaryId]
    await until({
      what: 'draft under confirmed identity',
      check: () => othrys.home().scopes[titan.id]?.drafts[confirmedId]?.text === 'Typed before confirmation',
    })
    expect(await mountedField.evaluate(element => element.isConnected)).toBe(true)
    await mountedField.dispose()
    const otherTask = laptop.locator(`[data-task="${confirmedId}"]`)
    await otherTask.locator('.card-open').click()
    const otherField = otherTask.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await expect.poll(() => otherField.innerText()).toBe('Typed before confirmation')
    await otherField.fill('Edited on the second device')
    await expect.poll(() => field.innerText()).toBe('Edited on the second device')
    await phone.reload()
    await expect.poll(() => field.innerText()).toBe('Edited on the second device')
  },
)

test(
  'a cached task draft survives reload before creation confirmation reaches its device',
  async () => {
    const titan = await othrys.titan()
    let withholding = false
    let creationId: string | undefined
    const phone = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          '**/*',
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const request = JSON.parse(message.toString())

              if (request.name === 'task' && request.args?.[0] === 'create') {
                withholding = true
                creationId = request.id
              }

              server.send(message)
            })
            server.onMessage(message => {
              const response = JSON.parse(message.toString())

              if (withholding && (response.type === 'home.delta' || response.type === 'receipt' && response.id === creationId)) {
                return
              }

              socket.send(message)
            })
          },
        )
      },
    })
    const workspace = phone.locator('[data-titan-workspace][data-active=true]')
    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    await workspace.getByRole(
      'textbox',
      {
        name: 'Task title',
        exact: true,
      },
    ).fill('Reload before confirmation')
    await workspace.getByRole(
      'button',
      {
        name: 'Save task',
        exact: true,
      },
    ).click()
    const pending = workspace.locator('[data-task]').filter({
      has: phone.getByText(
        'Reload before confirmation',
        { exact: true },
      ),
    })
    await pending.locator('.card-open').click()
    const temporaryId = await pending.getAttribute('data-task')

    if (!temporaryId) {
      throw new Error('The provisional task has no identity')
    }

    await pending.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    ).fill('Recover after uncertain delivery')
    await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await until({
      what: 'provisional draft recovery copy',
      check: () => phone.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((
          resolve,
          reject,
        ) => {
          const request = indexedDB.open(
            'othrys-composer-drafts',
            1,
          )
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const drafts = await new Promise<{ text: string }[]>((
          resolve,
          reject,
        ) => {
          const request = database.transaction('drafts').objectStore('drafts')
            .getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        database.close()

        return drafts.some(draft => draft.text === 'Recover after uncertain delivery')
      }),
    })
    await until({
      what: 'server accepted task creation',
      check: () => !!othrys.home().scopes[titan.id]?.state.keys[temporaryId],
    })
    const confirmedId = othrys.home().scopes[titan.id].state.keys[temporaryId]
    expect(await pending.getAttribute('data-task')).toBe(temporaryId)
    const url = phone.url()
    await phone.goto('about:blank')
    withholding = false
    await phone.goto(url)
    const confirmed = phone.locator(`[data-task="${confirmedId}"]`)
    const toggle = confirmed.locator('.card-open')

    if (await toggle.getAttribute('aria-expanded') !== 'true') {
      await toggle.click()
    }

    await expect.poll(() => confirmed.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    ).innerText()).toBe('Recover after uncertain delivery')
    await until({
      what: 'recovered draft saved under confirmed chat',
      check: () => othrys.home().scopes[titan.id]?.drafts[confirmedId]?.text === 'Recover after uncertain delivery',
    })
  },
)

for (const engine of [
  'chromium',
  'webkit',
] as const) {
  test(
    `${engine}: typing stays immediate while a draft save is deferred and the next save carries the newest text`,
    async () => {
      const titan = await othrys.titan()
      const release = Promise.withResolvers<void>()
      let newestSaveReceived = false
      const attempts: {
        id: string
        text: string
      }[] = []
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        beforeLoad: async ({ page }) => {
          await page.routeWebSocket(
            '**/*',
            socket => {
              const server = socket.connectToServer()
              socket.onMessage(async message => {
                const request = JSON.parse(message.toString()) as {
                  name?: string
                  scope?: string
                  id: string
                  args: string[]
                }

                if (request.name === 'draft' && request.scope === titan.id) {
                  const draft = JSON.parse(request.args[1]) as { text: string }
                  attempts.push({
                    id: request.id,
                    text: draft.text,
                  })

                  if (attempts.length === 1) {
                    await release.promise
                  }
                }

                server.send(message)
              })
              server.onMessage(message => {
                const response = JSON.parse(message.toString()) as {
                  type: string
                  id?: string
                }
                socket.send(message)

                if (response.type === 'receipt' && response.id === attempts[1]?.id) {
                  newestSaveReceived = true
                }
              })
            },
          )
        },
      })
      const field = composerOf({ page })

      try {
        await field.fill('A')
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
        await until({
          what: 'first draft save held',
          check: () => attempts.length === 1,
        })
        let text = 'A'

        for (const character of 'BCDEFG') {
          await field.pressSequentially(character)
          text += character
          expect(await field.innerText()).toBe(text)
        }

        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
        expect(attempts.map(attempt => attempt.text)).toEqual(['A'])
        release.resolve()
        await until({
          what: 'newest draft save received',
          check: () => newestSaveReceived,
        })
        expect(attempts.map(attempt => attempt.text)).toEqual([
          'A',
          'ABCDEFG',
        ])
        expect(await field.innerText()).toBe('ABCDEFG')
      } finally {
        release.resolve()
      }
    },
  )
}

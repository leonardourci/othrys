import { flushLogs, logsDir, type LogLine } from '#core/diagnostics.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test, vi } from 'vitest'
import { draftsDir } from '#titan/drafts/files.ts'
import { createDraftStore, watchDraftLifecycle } from '#web-titan/draft-store.ts'
import type { ComposerDraft } from '#titan/drafts/model.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { openHomePage } from './setup/home-page.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'draft saves push text and comments to another device, reject older edits and survive restart and file edits',
  async () => {
    const titan = await othrys.titan()
    const first = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    const second = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    const draft: ComposerDraft = {
      text: 'Phone draft',
      comments: [
        {
          id: 'comment',
          messageId: 'message',
          block: 0,
          offset: 0,
          quote: 'quote',
          text: 'a note',
        },
      ],
      edited: 100,
      id: 'phone',
    }
    const save = ({
      value,
      chat = TITAN_CARD,
    }: {
      value: ComposerDraft
      chat?: string
    }) => first.send({
      name: 'draft',
      args: [
        chat,
        JSON.stringify(
          value,
          null,
          2,
        ),
      ],
    })
    expect(await save({ value: draft })).toMatchObject({
      type: 'receipt',
      draft,
    })
    expect(await save({
      value: draft,
      chat: 'constructor',
    })).toMatchObject({
      type: 'receipt',
      draft,
    })
    await until({
      what: 'second device draft',
      check: () => second.read().home.scopes[titan.id]?.drafts[TITAN_CARD]?.text === 'Phone draft',
    })
    expect(second.read().home.scopes[titan.id].drafts[TITAN_CARD].comments).toEqual(draft.comments)
    const latest = {
      ...draft,
      text: 'Laptop edit',
      edited: 102,
      id: 'laptop',
    }
    await save({ value: latest })
    expect(await save({ value: latest })).toMatchObject({ draft: latest })
    expect(await save({
      value: {
        ...draft,
        text: 'Delayed offline edit',
        edited: 101,
      },
    })).toMatchObject({ draft: latest })
    await flushLogs()
    const measured = readdirSync(logsDir()).filter(file => file.endsWith('.jsonl'))
      .flatMap(file =>
        readFileSync(
          join(
            logsDir(),
            file,
          ),
          'utf8',
        ).trim()
          .split('\n')
          .map(line => JSON.parse(line) as LogLine))
      .filter(line => line.operation === 'draft.save' && line.titanId === titan.id && line.name === TITAN_CARD)
    expect(measured).toHaveLength(2)
    expect(measured[0].bytes).toBe(Buffer.byteLength(JSON.stringify(draft)))
    expect(measured[0].sincePreviousMs).toBeUndefined()
    expect(measured[1].bytes).toBe(Buffer.byteLength(JSON.stringify(latest)))
    expect(typeof measured[1].sincePreviousMs).toBe('number')
    expect(measured[1].sincePreviousMs).toBeGreaterThanOrEqual(0)
    const winner = {
      ...draft,
      text: 'Tie winner',
      edited: 102,
      id: 'z',
    }
    const loser = {
      ...draft,
      text: 'Tie loser',
      edited: 102,
      id: 'a',
    }
    await save({
      chat: 'tie-forward',
      value: loser,
    })
    expect(await save({
      chat: 'tie-forward',
      value: winner,
    })).toMatchObject({ draft: winner })
    await save({
      chat: 'tie-reverse',
      value: winner,
    })
    expect(await save({
      chat: 'tie-reverse',
      value: loser,
    })).toMatchObject({ draft: winner })
    const clear = {
      text: '',
      comments: [],
      edited: 103,
      id: 'clear',
    }
    await save({ value: clear })
    await save({
      value: draft,
      chat: 'task-other',
    })
    await save({
      value: draft,
      chat: 'new:portable',
    })
    expect(JSON.parse(readFileSync(
      join(
        draftsDir({ titanId: titan.id }),
        'new%3Aportable.json',
      ),
      'utf8',
    ))).toEqual(draft)
    await until({
      what: 'cleared Titan draft and separate task draft',
      check: () => {
        const drafts = second.read().home.scopes[titan.id]?.drafts

        return drafts?.[TITAN_CARD]?.id === 'clear' && drafts['task-other']?.id === draft.id
          && drafts['new:portable']?.id === draft.id
      },
    })
    expect(second.read().home.scopes[titan.id].drafts[TITAN_CARD]).toEqual(clear)
    expect(await save({ value: draft })).toMatchObject({ draft: clear })
    expect(second.read().home.scopes[titan.id].drafts['task-other']).toEqual(draft)
    expect(JSON.parse(readFileSync(
      join(
        draftsDir({ titanId: titan.id }),
        `${encodeURIComponent(TITAN_CARD)}.json`,
      ),
      'utf8',
    ))).toEqual(clear)
    expect(await save({
      value: draft,
      chat: '../escape',
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
    expect(await save({
      value: draft,
      chat: ':'.repeat(200),
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
    first.close()
    second.close()
    await othrys.restart()
    const restored = await openHomePage({
      port: othrys.port(),
      titanId: titan.id,
    })
    expect(restored.read().home.scopes[titan.id].drafts[TITAN_CARD]).toEqual(clear)
    writeFileSync(
      join(
        draftsDir({ titanId: titan.id }),
        `${encodeURIComponent(TITAN_CARD)}.json`,
      ),
      JSON.stringify({
        ...latest,
        edited: 104,
      }),
    )
    await until({
      what: 'file edit pushed',
      check: () => restored.read().home.scopes[titan.id]?.drafts[TITAN_CARD]?.edited === 104,
    })
    writeFileSync(
      join(
        draftsDir({ titanId: titan.id }),
        'broken.json',
      ),
      '{',
    )
    const malformed = {
      ...latest,
      comments: [null],
    }
    expect(await restored.send({
      name: 'draft',
      args: [
        'invalid',
        JSON.stringify(malformed),
      ],
    })).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })
    expect(await restored.send({
      name: 'draft',
      args: [
        'broken',
        JSON.stringify(latest),
      ],
    })).toMatchObject({ type: 'error' })
    expect(await restored.send({
      name: 'draft',
      args: [
        'after-broken-file',
        JSON.stringify(latest),
      ],
    })).toMatchObject({ type: 'receipt' })
    await until({
      what: 'valid draft beside malformed file',
      check: () => restored.read().home.scopes[titan.id]?.drafts['after-broken-file']?.text === 'Laptop edit',
    })
    restored.close()
  },
)

test(
  'typing stays synchronous while saving waits, reconnect sends the local draft, and a failed save only logs',
  async () => {
    vi.useFakeTimers()
    const page = new EventTarget()
    const visibility = Object.assign(
      new EventTarget(),
      { visibilityState: 'visible' },
    )
    vi.stubGlobal(
      'window',
      page,
    )
    vi.stubGlobal(
      'document',
      visibility,
    )
    let stop: (() => void) | undefined

    try {
      let complete = ({ saved }: { saved?: ComposerDraft } = {}): void => {
        throw new Error(saved ? `No pending draft save for ${saved.id}` : 'Expected a pending draft save')
      }

      let disconnectSave = (): void => {
        throw new Error('Expected a pending draft save')
      }

      const cached: ComposerDraft[] = []
      const saves: ComposerDraft[] = []
      const errors: unknown[] = []
      let refusing = false
      const store = createDraftStore({
        save: ({ draft }) => {
          saves.push(draft)

          if (refusing) {
            return Promise.reject(new Error('Disk unavailable'))
          }

          return new Promise((
            resolve,
            reject,
          ) => {
            complete = ({ saved } = {}) => {
              resolve(saved ?? draft)
            }

            disconnectSave = () => {
              reject(new Error('Connection lost'))
            }
          })
        },
        cache: ({ draft }) => {
          cached.push(draft)
        },
        failed: ({ error }) => errors.push(error),
      })
      stop = watchDraftLifecycle({ drafts: store })
      store.connect({ connected: true })
      store.setDraft({ text: 'first key' })
      expect(store.read().text).toBe('first key')
      expect(saves).toHaveLength(0)
      expect(cached).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(499)
      expect(cached).toHaveLength(0)
      expect(saves).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(cached).toHaveLength(1)
      expect(saves).toHaveLength(1)
      store.setDraft({ text: 'typed while save pending' })
      expect(store.read().text).toBe('typed while save pending')
      complete()
      await vi.advanceTimersByTimeAsync(0)
      expect(saves).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(500)
      expect(store.read().text).toBe('typed while save pending')
      complete()
      await vi.advanceTimersByTimeAsync(0)
      store.connect({ connected: false })
      store.setDraft({ text: 'offline edit' })
      await vi.advanceTimersByTimeAsync(500)
      expect(saves).toHaveLength(2)
      store.receive({ draft: saves[0] })
      expect(store.read().text).toBe('offline edit')
      store.connect({ connected: true })
      expect(saves[2].text).toBe('offline edit')
      store.connect({ connected: false })
      store.connect({ connected: true })
      disconnectSave()
      await vi.advanceTimersByTimeAsync(0)
      expect(saves[3]?.text).toBe('offline edit')
      const remoteEdit = {
        ...saves[3],
        text: 'Newer remote edit',
        edited: saves[3].edited + 1,
        id: 'remote',
      }
      store.receive({ draft: remoteEdit })
      store.receive({
        draft: {
          ...remoteEdit,
          text: 'Edited on disk',
        },
      })
      complete({ saved: remoteEdit })
      await vi.advanceTimersByTimeAsync(0)
      expect(store.read().text).toBe('Edited on disk')
      refusing = true
      store.setDraft({ text: 'retained after failure' })
      await vi.advanceTimersByTimeAsync(500)
      expect(errors).toContainEqual(new Error('Disk unavailable'))
      expect(store.read().text).toBe('retained after failure')
      store.setDraft({ text: 'still editable' })
      expect(store.read().text).toBe('still editable')
      store.connect({ connected: false })
      page.dispatchEvent(new Event('pagehide'))
      expect(cached.at(-1)?.text).toBe('still editable')
      const previousWrites = cached.length
      store.setDraft({ text: 'cache when hidden' })
      expect(cached).toHaveLength(previousWrites)
      visibility.dispatchEvent(new Event('visibilitychange'))
      expect(cached).toHaveLength(previousWrites)
      visibility.visibilityState = 'hidden'
      visibility.dispatchEvent(new Event('visibilitychange'))
      expect(cached.at(-1)?.text).toBe('cache when hidden')

      refusing = false
      store.connect({ connected: true })
      const attemptsBeforeRebind = saves.length
      store.connect({
        connected: true,
        rebound: true,
      })
      complete({
        saved: {
          ...store.read(),
          text: 'Receipt from the previous chat',
          edited: store.read().edited + 1,
        },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(saves).toHaveLength(attemptsBeforeRebind + 1)
      expect(saves.at(-1)?.text).toBe('cache when hidden')
      expect(store.read().text).toBe('cache when hidden')
      complete()
      await vi.advanceTimersByTimeAsync(0)
    } finally {
      stop?.()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  },
)

test(
  'a failed draft file write returns a refusal without changing the saved draft',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    mkdirSync(
      join(
        draftsDir({ titanId: titan.id }),
        'blocked.json',
      ),
      { recursive: true },
    )
    expect(await page.send({
      name: 'draft',
      args: [
        'blocked',
        JSON.stringify({
          text: 'keep locally',
          comments: [],
          edited: 1,
          id: 'edit',
        }),
      ],
    })).toMatchObject({ type: 'error' })
    page.close()
  },
)

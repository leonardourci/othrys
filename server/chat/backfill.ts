import { TitanError } from '#store/errors.ts'
import { log } from '#core/diagnostics.ts'
import { toolSummary } from '#titan/thread-wire.ts'
import { chatRow } from './rows.ts'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openedNativeHome } from '#core/native-home.ts'
import { prepareEvents, scanEvents } from '#core/event-log.ts'
import type { TitanState } from '#core/model.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { unavailableTranscript } from '#titan/native-window.ts'
import { recordEntries, threadSources } from '#titan/transcripts-read.ts'
import { cardSessionId } from '#workers/session-attachments.ts'
import { effectiveDispatch, loginFolder } from '#workers/dispatch-config.ts'
import { readTranscript } from '#workers/transcript-read.ts'
import { eventEntries, transcriptChat } from './capture.ts'
import { expandChat } from './read.ts'
import { backfillDir, chatDir, countChatLines, commitHistory, stageChat, toolPreview, type ChatLine } from './log.ts'

const READ_BYTES = 1024 * 1024

interface SourceState {
  session: string
  path?: string
  done?: boolean
  entries?: number
  unavailable?: string
}

const BACKFILL_VERSION = 5

interface BackfillState {
  version: number
  sources: Record<string, SourceState>
  events?: { entries: number }
  committed?: {
    expected: number
    written: number
  }
}

const statePath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'backfill.json',
)

export function readBackfillState({ titanId }: { titanId: string }): BackfillState {
  const path = statePath({ titanId })

  if (existsSync(path)) {
    const saved = JSON.parse(readFileSync(
      path,
      'utf8',
    )) as BackfillState

    if (saved.version === BACKFILL_VERSION) {
      return saved
    }
  }

  return {
    version: BACKFILL_VERSION,
    sources: {},
  }
}

function saveState({
  titanId,
  state,
}: {
  titanId: string
  state: BackfillState
}) {
  privateDir({ dir: chatDir({ titanId }) })
  replaceFile({
    path: statePath({ titanId }),
    text: JSON.stringify(
      state,
      null,
      1,
    ),
  })
}

function loginFolders(): string[] {
  const registered = Object.values(effectiveDispatch().accounts)
    .map(account => loginFolder({ account }))

  return [
    ...new Set([
      ...registered,
      join(
        homedir(),
        '.claude',
      ),
      join(
        homedir(),
        '.codex',
      ),
      join(
        homedir(),
        '.pi',
        'agent',
      ),
    ]),
  ]
}

async function children({ path }: { path: string }): Promise<string[]> {
  try {
    return await readdir(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && [
      'ENOENT',
      'ENOTDIR',
      'EACCES',
      'EPERM',
    ].includes(String(error.code))) {
      return []
    }

    throw error
  }
}

async function locate({ session }: { session: string }): Promise<string | undefined> {
  const [
    provider,
    id,
  ] = session.split(/:(.*)/s)

  if (!id || id.includes('/')) {
    return undefined
  }

  let compressed: string | undefined

  for (const folder of loginFolders()) {
    if (provider === 'claude-code' || provider === 'claude') {
      for (const project of await children({
        path: join(
          folder,
          'projects',
        ),
      })) {
        const path = join(
          folder,
          'projects',
          project,
          `${id}.jsonl`,
        )

        if (existsSync(path)) {
          return path
        }
      }
    } else if (provider === 'codex') {
      const root = join(
        folder,
        'sessions',
      )

      for (const year of await children({ path: root })) {
        for (const month of await children({
          path: join(
            root,
            year,
          ),
        })) {
          for (const day of await children({
            path: join(
              root,
              year,
              month,
            ),
          })) {
            const dir = join(
              root,
              year,
              month,
              day,
            )

            for (const name of await children({ path: dir })) {
              const plain = name.replace(
                /\.zst$/,
                '',
              )

              if (plain !== `${id}.jsonl` && !plain.endsWith(`-${id}.jsonl`)) {
                continue
              }

              const path = join(
                dir,
                name,
              )

              if (plain === name) {
                return path
              }

              compressed = path
            }
          }
        }
      }
    } else if (provider === 'pi') {
      // Pi keeps a session as sessions/--<folder>--/<time>_<id>.jsonl.
      const root = join(
        folder,
        'sessions',
      )

      for (const cwd of await children({ path: root })) {
        const name = (await children({
          path: join(
            root,
            cwd,
          ),
        })).find(file => file.endsWith(`_${id}.jsonl`))

        if (name) {
          return join(
            root,
            cwd,
            name,
          )
        }
      }
    }
  }

  return compressed
}

function historySources({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): SourceState[] {
  const card = state.cards[TITAN_CARD]
  const recorded = new Map<string, string | undefined>()

  for (const source of card ? threadSources({
    titanId,
    state,
    card,
  }) : []) {
    if (source.session) {
      recorded.set(
        source.session,
        source.path,
      )
    }
  }

  const current = card && cardSessionId({ card })
  const sessions = new Set(state.titanSessions ?? [])

  if (current) {
    sessions.add(current)
  }

  return [...sessions].map(session => ({
    session,
    path: recorded.get(session),
  }))
}

async function stageTranscript({
  titanId,
  active,
  source,
  file,
  state,
}: {
  titanId: string
  state(): TitanState
  source: Required<Pick<SourceState, 'session' | 'path'>>
  file: string
  active(): boolean
}): Promise<number | undefined> {
  let position = 0
  let count = 0

  let identity = ''
  let through: number | undefined

  do {
    if (!active()) {
      return undefined
    }

    let read

    try {
      read = readTranscript({
        cursor: {
          source: source.path,
          identity,
          pos: position,
        },
        through,
        maxBytes: READ_BYTES,
      })
    } catch (error) {
      if (unavailableTranscript({ error })) {
        return undefined
      }

      throw error
    }

    if (!read || read.reset) {
      return undefined
    }

    identity = read.identity

    if (through === undefined) {
      through = read.size
    }

    if (read.end === position) {
      return count
    }

    const entries = transcriptChat({
      state: state(),
      entries: read.lines.flatMap(line => recordEntries({
        record: line.record,
        offset: line.pos,
        path: source.path,
        session: source.session,
        tools: true,
        thinking: false,
      })),
    })

    await stageChat({
      dir: chatDir({ titanId }),
      entries,
      file,
    })
    count += entries.length
    position = read.end
  } while (position < through)

  return count
}

function restoredText({
  titanId,
  line,
}: {
  titanId: string
  line: ChatLine
}): string {
  if (!line.full) {
    return line.text
  }

  const text = expandChat({
    titanId,
    pointer: line.full,
  })
  const matchesSummary = line.kind === 'tool' && toolPreview({ text }) === line.text

  if (!text.startsWith(line.text) && !matchesSummary) {
    throw new TitanError({
      code: 'chat_backfill_mismatch',
      message: `Chat output ${line.full} does not match the saved preview for ${line.id}`,
    })
  }

  return text
}

function restoreLine({
  titanId,
  line,
}: {
  titanId: string
  line: ChatLine
}): ChatLine {
  if (line.kind === 'tool') {
    let entry = chatRow({ line })
    const call = entry.role !== 'tool'
    let summary = line.summary

    if (call && !summary) {
      try {
        const text = restoredText({
          titanId,
          line,
        })
        entry = chatRow({
          line: {
            ...line,
            text,
          },
        })
      } catch (error) {
        const unavailable = error instanceof TitanError && [
          'NOT_FOUND',
          'VALIDATION_ERROR',
          'chat_backfill_mismatch',
        ].includes(error.code)

        if (!unavailable) {
          throw error
        }

        log({
          level: 'warn',
          operation: 'chat.backfill.tool',
          titanId,
          error,
        })
      }

      summary = toolSummary({ entry })
    }

    return {
      ...line,
      summary,
      text: line.full ? toolPreview({ text: line.text }) : line.text,
    }
  }

  if (!line.full) {
    return line
  }

  const text = restoredText({
    titanId,
    line,
  })

  const inline = {
    ...line,
    text,
  }
  delete inline.full

  return inline
}

async function importChatHistory({
  titanId,
  state,
}: {
  titanId: string
  state(): TitanState
}): Promise<void> {
  const progress = readBackfillState({ titanId })

  if (progress.committed) {
    return
  }

  const home = openedNativeHome()

  if (!home) {
    return
  }

  const active = () => openedNativeHome() === home
  await prepareEvents({ titanId })

  if (!active()) {
    return
  }

  const directory = backfillDir({ dir: chatDir({ titanId }) })
  privateDir({ dir: directory })

  const staged: string[] = []
  const sources = historySources({
    titanId,
    state: state(),
  })

  for (const source of sources) {
    if (!active()) {
      return
    }

    const file = join(
      directory,
      `source-${encodeURIComponent(source.session)}.jsonl`,
    )
    const held = progress.sources[source.session]

    if (held?.done && await countChatLines({ path: file }) === held.entries) {
      staged.push(file)
      continue
    }

    const path = source.path && existsSync(source.path)
      ? source.path
      : await locate({ session: source.session })

    if (!active()) {
      return
    }

    if (!path || path.endsWith('.zst')) {
      progress.sources[source.session] = {
        session: source.session,
        path,
        unavailable: path ? 'the transcript is compressed' : 'no readable transcript found in any login folder',
      }
      continue
    }

    rmSync(
      file,
      { force: true },
    )
    const entries = await stageTranscript({
      titanId,
      active,
      state,
      source: {
        session: source.session,
        path,
      },
      file,
    })

    if (!active()) {
      return
    }

    if (entries === undefined) {
      progress.sources[source.session] = {
        session: source.session,
        path,
        unavailable: 'could not read a consistent transcript',
      }
      continue
    }

    progress.sources[source.session] = {
      session: source.session,
      path,
      done: true,
      entries,
    }
    saveState({
      titanId,
      state: progress,
    })
    staged.push(file)
  }

  const eventsFile = join(
    directory,
    'events.jsonl',
  )

  const savedEvents = progress.events

  const eventsComplete = savedEvents && await countChatLines({
    path: eventsFile,
  }) === savedEvents.entries

  if (!active()) {
    return
  }

  if (!eventsComplete) {
    rmSync(
      eventsFile,
      { force: true },
    )
    const entries = eventEntries({
      events: [
        ...scanEvents({
          titanId,
          types: ['titan.message'],
        }),
      ],
    })

    await stageChat({
      dir: chatDir({ titanId }),
      entries,
      file: eventsFile,
    })

    if (!active()) {
      return
    }

    progress.events = { entries: entries.length }
    saveState({
      titanId,
      state: progress,
    })
  }

  staged.push(eventsFile)

  progress.committed = await commitHistory({
    dir: chatDir({ titanId }),
    staged,
    restoreLine: ({ line }) => restoreLine({
      titanId,
      line,
    }),
  })

  if (active()) {
    saveState({
      titanId,
      state: progress,
    })
  }
}

const pendingImports = new Map<string, Promise<void>>()

export async function backfillChat({
  titanId,
  state,
}: {
  titanId: string
  state(): TitanState
}): Promise<void> {
  const home = openedNativeHome()
  const key = chatDir({ titanId })
  const pending = pendingImports.get(key)

  if (pending) {
    await pending

    if (home && openedNativeHome() === home && !readBackfillState({ titanId }).committed) {
      await backfillChat({
        titanId,
        state,
      })
    }

    return
  }

  const importing = importChatHistory({
    titanId,
    state,
  })
  pendingImports.set(
    key,
    importing,
  )

  try {
    await importing
  } finally {
    pendingImports.delete(key)
  }
}

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { scanEvents } from '#core/event-log.ts'
import type { TitanState } from '#core/model.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { recordEntries, threadSources } from '#titan/transcripts-read.ts'
import { cardSessionId } from '#workers/session-attachments.ts'
import { effectiveDispatch, loginFolder } from '#workers/dispatch-config.ts'
import { readTranscript } from '#workers/transcript-read.ts'
import { eventEntries, transcriptChat } from './capture.ts'
import { chatDir, commitHistory, stageChat } from './log.ts'

const READ_BYTES = 1024 * 1024

interface SourceState {
  session: string
  path?: string
  done?: boolean
  entries?: number
  unavailable?: string
}

interface BackfillState {
  version: 1
  sources: Record<string, SourceState>
  events?: { entries: number }
  committed?: {
    expected: number
    written: number
  }
}

const backfillDir = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'backfill',
)

const statePath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'backfill.json',
)

function readState({ titanId }: { titanId: string }): BackfillState {
  const path = statePath({ titanId })

  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(
        path,
        'utf8',
      )) as BackfillState
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }
    }
  }

  return {
    version: 1,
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

// Every login folder Othrys knows, registered or default, since a Titan may have run under any of them.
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
    ]),
  ]
}

function children({ path }: { path: string }): string[] {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

// Where a session's transcript is in any login folder, when the path Othrys recorded is gone.
function locate({ session }: { session: string }): string | undefined {
  const [
    provider,
    id,
  ] = session.split(/:(.*)/s)

  for (const folder of loginFolders()) {
    if (provider === 'claude-code') {
      for (const project of children({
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

      for (const year of children({ path: root })) {
        for (const month of children({
          path: join(
            root,
            year,
          ),
        })) {
          for (const day of children({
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
            const name = children({ path: dir }).find(file => file.includes(id) && file.endsWith('.jsonl'))

            if (name) {
              return join(
                dir,
                name,
              )
            }
          }
        }
      }
    }
  }

  return undefined
}

// Every session Titan ever ran, with its transcript wherever it is now; one that cannot be read is listed, not skipped silently.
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
  const sessions = new Set([
    ...state.titanSessions ?? [],
    ...recorded.keys(),
    ...current ? [current] : [],
  ])

  return [...sessions].map((session): SourceState => {
    const path = recorded.get(session)
    const found = path && existsSync(path) ? path : locate({ session })

    if (!found) {
      return {
        session,
        unavailable: 'no transcript found in any login folder',
      }
    }

    return found.endsWith('.zst') ? {
      session,
      path: found,
      unavailable: 'the transcript is compressed',
    } : {
      session,
      path: found,
    }
  })
}

async function stageTranscript({
  titanId,
  source,
  file,
}: {
  titanId: string
  source: Required<Pick<SourceState, 'session' | 'path'>>
  file: string
}): Promise<number> {
  let position = 0
  let count = 0

  for (;;) {
    const read = readTranscript({
      cursor: {
        source: source.path,
        identity: '',
        pos: position,
      },
      maxBytes: READ_BYTES,
    })

    if (!read || read.end === position) {
      return count
    }

    const entries = transcriptChat({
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
      titanId,
      entries,
      file,
    })
    count += entries.length
    position = read.end
  }
}

// Brings every past session and owner message into the chat log, once. Each source is staged on its own and recorded as done, so an
// interrupted run goes on from the next one; the commit adds what the log lacks and leaves every original file as it was.
export async function backfillChat({
  titanId,
  state,
}: {
  titanId: string
  state: TitanState
}): Promise<void> {
  const progress = readState({ titanId })

  if (progress.committed) {
    return
  }

  const directory = backfillDir({ titanId })
  mkdirSync(
    directory,
    {
      recursive: true,
      mode: 0o700,
    },
  )

  const staged: string[] = []

  for (const [
    index,
    source,
  ] of historySources({
      titanId,
      state,
    }).entries()) {
    const file = join(
      directory,
      `source-${index}.jsonl`,
    )
    const held = progress.sources[source.session]

    if (source.unavailable || !source.path) {
      progress.sources[source.session] = source
      continue
    }

    if (!held?.done || held.path !== source.path) {
      rmSync(
        file,
        { force: true },
      )
      progress.sources[source.session] = {
        ...source,
        done: true,
        entries: await stageTranscript({
          titanId,
          source: {
            session: source.session,
            path: source.path,
          },
          file,
        }),
      }
      saveState({
        titanId,
        state: progress,
      })
    }

    staged.push(file)
  }

  const eventsFile = join(
    directory,
    'events.jsonl',
  )

  if (!progress.events) {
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
      titanId,
      entries,
      file: eventsFile,
    })
    progress.events = { entries: entries.length }
    saveState({
      titanId,
      state: progress,
    })
  }

  staged.push(eventsFile)

  const committed = await commitHistory({
    titanId,
    staged,
  })

  if (committed.expected !== committed.written) {
    throw new Error(`The chat log holds ${committed.written} lines after the backfill, expected ${committed.expected}`)
  }

  progress.committed = committed
  saveState({
    titanId,
    state: progress,
  })
}

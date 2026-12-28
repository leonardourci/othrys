import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendJournal } from '#store/journal.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { z } from 'zod'
import { nightEventSchema, type NightEvent, type SavedNight } from './model.ts'
import { hypnosDir } from './paths.ts'
import { foldNight } from './reduce.ts'

export interface NightReadIssue {
  path: string
  workspaceId?: string
}

export function readNights(): {
  nights: SavedNight[]
  issues: NightReadIssue[]
} {
  const root = hypnosDir()
  const nights: SavedNight[] = []
  const issues: NightReadIssue[] = []

  if (!existsSync(root)) {
    return {
      nights,
      issues,
    }
  }

  let entries

  try {
    entries = readdirSync(
      root,
      { withFileTypes: true },
    )
  } catch {
    return {
      nights,
      issues: [{ path: root }],
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }

    const path = join(
      root,
      entry.name,
      'night.log',
    )

    if (!existsSync(path)) {
      continue
    }

    let workspaceId: string | undefined

    try {
      const text = readFileSync(
        path,
        'utf8',
      )
      const lines = text.split('\n')

      if (!text.endsWith('\n')) {
        lines.pop()
      }

      const events: NightEvent[] = []

      for (const line of lines.filter(line => line.trim())) {
        const value: unknown = JSON.parse(line)

        if (!events.length) {
          const identity = z.object({ night: z.object({ workspaceId: z.uuid() }) }).safeParse(value)

          if (identity.success) {
            workspaceId = identity.data.night.workspaceId
          }
        }

        events.push(nightEventSchema.parse(value))
      }

      const night = foldNight({ events })

      if (!night && events.length) {
        throw new Error('The night log has no start')
      }

      if (!night) {
        continue
      }

      if (night.folder !== entry.name) {
        throw new Error('The night folder differs from its log')
      }

      const saved = {
        night,
        events,
      }
      projectNight({ saved })
      nights.push(saved)
    } catch {
      issues.push({
        path,
        workspaceId,
      })
    }
  }

  nights.sort((
    a,
    b,
  ) => a.night.order - b.night.order)

  return {
    nights,
    issues,
  }
}

function projectNight({ saved }: { saved: SavedNight }): void {
  replaceFile({
    path: join(
      hypnosDir(),
      saved.night.folder,
      'night.json',
    ),
    text: `${JSON.stringify(
      saved.night,
      null,
      2,
    )}\n`,
  })
}

export function appendNight({
  saved,
  event,
}: {
  saved: SavedNight
  event: NightEvent
}): void {
  if (saved.events.some(previous => previous.id === event.id)) {
    return
  }

  const events = [
    ...saved.events,
    event,
  ]
  const night = foldNight({ events })!
  const dir = join(
    hypnosDir(),
    night.folder,
  )
  privateDir({
    dir,
    durable: true,
  })
  const path = join(
    dir,
    'night.log',
  )

  if (existsSync(path)) {
    const text = readFileSync(
      path,
      'utf8',
    )

    if (!text.endsWith('\n')) {
      const boundary = text.lastIndexOf('\n') + 1
      replaceFile({
        path: join(
          dir,
          'night.torn',
        ),
        text: text.slice(boundary),
      })
      replaceFile({
        path,
        text: text.slice(
          0,
          boundary,
        ),
      })
    }
  }

  appendJournal({
    path,
    entry: event,
  })
  saved.night = night
  saved.events = events
  projectNight({ saved })
}

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { taskFolder } from './task-folder.ts'
import { updateSettingsFile } from '#settings/file.ts'
import { attachProject } from '#projects/settings.ts'
import type { RepoProject } from '#projects/model.ts'
import type { Othrys } from './othrys.ts'
import { closeNativeHomes } from '#core/native-home.ts'

export async function legacyDuplicate({
  othrys,
  id,
  projects,
}: {
  othrys: Othrys
  id: string
  projects: Pick<RepoProject, 'path' | 'landing'>[]
}) {
  const titan = await othrys.titan({ id })
  updateSettingsFile({
    meta: {
      actor: 'cli',
      at: '2026-10-21T10:01:00Z',
    },
    update: ({ document }) => projects.reduce(
      (
        saved,
        project,
      ) => attachProject({
        document: saved,
        titanId: id,
        path: project.path,
        change: project.landing ? { landing: project.landing } : {},
      }),
      document,
    ),
  })

  return titan
}

export async function legacyTaskPause({
  task,
  titan,
}: {
  task: string
  titan: string
}): Promise<string> {
  await closeNativeHomes()

  const folder = taskFolder({ task })
  const path = join(
    folder,
    'task.log',
  )
  let held: string | undefined
  const entries = readFileSync(
    path,
    'utf8',
  ).trimEnd()
    .split('\n')
    .map(line => {
      const entry = JSON.parse(line)
      const event = entry.event

      if (event?.type === 'scope.pause' && event.data.scope.task === task) {
        const pause = event.data.pause
        event.type = pause ? 'task.held' : 'task.released'
        event.data = pause ? { reason: pause.reason } : {
          hold: held,
          message: {
            id: 'legacy-owner-resume',
            at: entry.at,
            text: 'Resume this work',
          },
        }
        entry.t = pause ? 'hold' : 'release'
      }

      for (const change of entry.change ?? []) {
        if (change.path[0] === 'card' && change.path[1] === 'pause') {
          held = change.value?.id
          change.path[1] = 'hold'
        }

        if (change.path[0] === 'card' && change.value?.pause) {
          held = change.value.pause.id
          change.value.hold = change.value.pause
          delete change.value.pause
        }
      }

      return JSON.stringify(entry)
    })
  const text = `${entries.join('\n')}\n`
  writeFileSync(
    path,
    text,
  )

  for (const name of [
    'state.json',
    'runtime.json',
    'snapshot.json',
  ]) {
    rmSync(
      join(
        folder,
        name,
      ),
      { force: true },
    )
  }

  rmSync(
    join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan,
      'snapshot.json',
    ),
    { force: true },
  )

  return text
}

// Turns each saved quota wait into the bare mark versions before 2026-12-24 wrote, which says nothing about the message.
export async function legacyQuotaMarks({ titan }: { titan: string }): Promise<void> {
  await closeNativeHomes()

  const folder = join(
    process.env.OTHRYS_HOME!,
    'titans',
    titan,
  )
  const path = join(
    folder,
    'titan.log',
  )
  const entries = readFileSync(
    path,
    'utf8',
  ).trimEnd()
    .split('\n')
    .map(line => {
      const entry = JSON.parse(line)

      for (const change of entry.change ?? []) {
        if (change.path.at(-1) === 'quotaWaiting' && change.value) {
          change.value = true
        }
      }

      return JSON.stringify(entry)
    })
  writeFileSync(
    path,
    `${entries.join('\n')}\n`,
  )

  for (const name of [
    'state.json',
    'runtime.json',
    'snapshot.json',
  ]) {
    rmSync(
      join(
        folder,
        name,
      ),
      { force: true },
    )
  }
}

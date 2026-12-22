import { withAsyncRegistryLock } from '#store/storage.ts'
import { randomUUID } from 'node:crypto'
import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { askHost } from '#core/server-state.ts'
import { withWriter } from '#core/writer.ts'
import type { Meta } from '#core/command-meta.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import type { PauseScope } from './model.ts'
import { changePause, requirePauseAuthority } from './change.ts'

async function requestPauseUnlocked({
  titanId,
  scope,
  resume,
  meta,
  ask,
  message,
}: {
  titanId: string
  scope: PauseScope
  resume: boolean
  meta: Meta
  ask?: string
  message?: string
}): Promise<Record<string, unknown>> {
  const sourceState = loadTitan({ titanId }).state
  requirePauseAuthority({
    state: sourceState,
    meta,
    ask,
    message,
  })
  const targets = [titanId]

  if ('project' in scope) {
    const project = scope.project

    if (!Object.hasOwn(
      readSettingsFile().document.projects,
      project,
    )) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: `No project named ${project}`,
      })
    }

    for (const id of titanIds()) {
      const state = loadTitan({ titanId: id }).state
      const usesProject = state.projects?.some(known => known.name === project)
        || Object.values(state.cards).some(card => card.project === project)

      if (id !== titanId && usesProject) {
        targets.push(id)
      }
    }
  }

  const actionMeta = {
    ...meta,
    id: meta.id ?? randomUUID(),
  }
  const results: Record<string, unknown>[] = []

  for (const target of targets) {
    try {
      results.push(await askHost({
        titanId: target,
        body: {
          action: 'pause',
          scope,
          resume,
          meta: actionMeta,
          ask,
          message,
          sourceTitan: titanId,
        },
      }))
    } catch (error) {
      if (!(error instanceof TitanError) || error.code !== 'NOT_RUNNING') {
        throw error
      }

      await withWriter({
        titanId: target,
        fn: ({ writer }) => changePause({
          writer,
          scope,
          resume,
          meta: actionMeta,
          ask,
          message,
          sourceState,
        }),
      })
      results.push({ [resume ? 'resumed' : 'paused']: scope })
    }
  }

  return {
    scope,
    titans: targets,
    results,
  }
}

export async function requestPause({ ...input }: Parameters<typeof requestPauseUnlocked>[0]) {
  return withAsyncRegistryLock({ fn: () => requestPauseUnlocked(input) })
}

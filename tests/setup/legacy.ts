import { updateSettingsFile } from '#settings/file.ts'
import { attachProject } from '#projects/settings.ts'
import type { TitanProject } from '#projects/model.ts'
import type { Othrys } from './othrys.ts'

// A Titan that also lists projects another Titan already shows, as older homes could hold.
export async function legacyDuplicate({
  othrys,
  id,
  projects,
}: {
  othrys: Othrys
  id: string
  projects: Pick<TitanProject, 'path' | 'landing'>[]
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

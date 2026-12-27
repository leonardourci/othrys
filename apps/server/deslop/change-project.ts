import type { Output } from '#cli/cli-support.ts'
import type { Meta } from '#cli/command-meta.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan } from '#store/store.ts'
import { createCommand } from '#workers/create.ts'
import { checkConfiguration, requireValid } from './configuration.ts'
import { changeTask, changeTaskKey } from './overview.ts'
import { requireNotSetUp } from './set-up.ts'
import { newestVersion, packageUrl, projectVersion } from './releases.ts'

const LAND = 'Run the project\'s own checks, commit the change on your branch and open a pull request that says which version came in.'

const updateBrief = ({
  from,
  to,
}: {
  from?: string
  to: string
}) => `Update deslop in this repository${from ? ` from ${from}` : ''} to ${to}.

Run \`deslop upgrade\` with the version the project has installed. It changes package.json and the lockfile, runs its migrations and does not commit. Versions before 0.3.0 refuse: then install ${packageUrl({ version: to })} as a dev dependency with the project's package manager.

${LAND}`

const acceptedBrief = ({ text }: { text: string }) => `Write exactly this as \`deslop.config.json\`. The owner read and accepted it in Othrys, so change nothing in it, and say so when it does not work.

\`\`\`json
${text.trimEnd()}
\`\`\``

const CHOOSE = 'Run `deslop init` with the project\'s own lint, type and test commands, and with the CI checks it should wait for when the repository has any.'

const setUpBrief = ({
  to,
  text,
}: {
  to: string
  text?: string
}) => `Set deslop up in this repository. It reviews committed work, fixes what is settled and marks the commit.

Install ${packageUrl({ version: to })} as a dev dependency with the project's package manager and read \`deslop help\`. Add a \`deslop\` script beside the others.

${text === undefined ? CHOOSE : acceptedBrief({ text })}

${LAND}`

// The repository changes through a task of its own, so somebody checks the new version before it lands.
export async function startProjectChange({
  titanId,
  project,
  kind,
  text,
  meta,
}: {
  titanId: string
  project: string
  kind: 'update' | 'set-up'
  text?: string
  meta: Meta
}): Promise<Output> {
  const saved = readSettingsFile().document.projects[project]

  if (!saved?.repo || !saved.titans.includes(titanId)) {
    throw new TitanError({
      message: `Titan ${titanId} has no project ${project} with a repository`,
      code: 'NOT_FOUND',
    })
  }

  const key = `${changeTaskKey({ project })}${meta.id ?? meta.at}`
  const sentBefore = loadTitan({ titanId }).state.keys[key]

  if (sentBefore) {
    return { task: sentBefore }
  }

  if (text === undefined) {
    const running = changeTask({
      project,
      titans: saved.titans,
    })

    if (running) {
      return { task: running.id }
    }
  } else {
    requireNotSetUp({ name: project })
    requireValid(await checkConfiguration({
      name: project,
      scope: 'project',
      text,
    }))
  }

  const to = await newestVersion()

  if (!to) {
    throw new TitanError({
      message: 'GitHub did not say which deslop is the newest; try again later',
      code: 'UNAVAILABLE',
    })
  }

  if (text !== undefined) {
    requireNotSetUp({ name: project })
  }

  const updating = kind === 'update'
  const created = await createCommand({
    titanId,
    positionals: [],
    values: {
      title: updating ? `Update deslop to ${to}` : `Set up deslop ${to}`,
      key,
      project,
      level: 'simple',
      brief: updating ? updateBrief({
        from: projectVersion({ path: saved.repo }),
        to,
      }) : setUpBrief({
        to,
        text,
      }),
    },
    meta,
  })

  return { task: (created.card as { id: string }).id }
}

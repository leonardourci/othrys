import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { TitanError } from '#store/errors.ts'
import { checkConfiguration, configuredProject, ownRepository, readConfiguration, requireValid, writeConfiguration } from './configuration.ts'
import type { SetUpProposal } from './model.ts'
import { changeTask } from './overview.ts'
import { askDeslop, installWhereMissing, newestProgram, parsed } from './program.ts'
import { configFile } from './uses-deslop.ts'

interface Preview {
  files: { text: string }[]
  proposals: SetUpProposal['reasons']
  warnings: string[]
  dependency: { section: string | null }
}

export async function proposeSetUp({ name }: { name: string }): Promise<SetUpProposal> {
  const { value } = await askDeslop({
    program: await newestProgram(),
    folder: configuredProject({ name }).folder,
    args: [
      'init',
      '--no-pr-template',
    ],
  })
  // KEEP: after the preview, because two first starts at once would both download deslop into the same cache.
  const configuration = await readConfiguration({ name })

  if (!value || configuration.state === 'too-old') {
    throw new TitanError({
      message: 'The newest deslop cannot propose a configuration yet',
      code: 'UNAVAILABLE',
    })
  }

  const {
    files,
    proposals,
    warnings,
    dependency,
  } = value as Preview

  return {
    configuration,
    text: files[0]!.text,
    reasons: proposals,
    warnings,
    addsToPackageJson: dependency.section !== null,
  }
}

const configurationOf = ({ name }: { name: string }) => {
  const {
    folder,
    repositories,
  } = configuredProject({ name })

  return configFile({
    project: {
      path: folder,
      github: repositories,
    },
  })
}

export function requireNotSetUp({ name }: { name: string }): void {
  if (configurationOf({ name })) {
    throw new TitanError({
      message: `${name} has a deslop configuration by now. Open the project again to see it.`,
      code: 'CONFLICT',
    })
  }

  const running = changeTask({
    project: name,
    titans: configuredProject({ name }).titans,
  })

  if (running) {
    throw new TitanError({
      message: `The task “${running.title}” already changes deslop in ${name}. Nothing was saved.`,
      code: 'CONFLICT',
    })
  }
}

function savedHere({
  name,
  text,
}: {
  name: string
  text: string
}): boolean {
  const file = configurationOf({ name })

  return file !== undefined && !file.inRepository && isDeepStrictEqual(
    parsed({
      text: readFileSync(
        file.path,
        'utf8',
      ),
    }),
    parsed({ text }),
  )
}

export async function setUpOnThisComputer({
  name,
  text,
}: {
  name: string
  text: string
}): Promise<void> {
  if (!await ownRepository(configuredProject({ name }))) {
    throw new TitanError({
      message: `The folder of ${name} belongs to no GitHub repository that it has in Settings, and a configuration on this computer is found again by that name`,
      code: 'NOT_FOUND',
    })
  }

  // KEEP: the page sends a save again when it lost the answer.
  if (savedHere({
    name,
    text,
  })) {
    return
  }

  requireNotSetUp({ name })
  requireValid(await checkConfiguration({
    name,
    scope: 'project',
    text,
  }))
  await installWhereMissing()
  requireNotSetUp({ name })
  await writeConfiguration({
    name,
    scope: 'machine',
    text,
    before: 'none',
  })
}

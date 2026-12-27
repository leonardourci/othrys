import { TitanError } from '#store/errors.ts'
import { checkConfiguration, configuredProject, readConfiguration, requireValid, writeConfiguration } from './configuration.ts'
import type { SetUpProposal } from './model.ts'
import { askDeslop, installWhereMissing, newestProgram } from './program.ts'

interface Preview {
  files: { text: string }[]
  proposals: SetUpProposal['reasons']
  warnings: string[]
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
  } = value as Preview

  return {
    configuration,
    text: files[0]!.text,
    reasons: proposals,
    warnings,
  }
}

export async function setUpOnThisComputer({
  name,
  text,
}: {
  name: string
  text: string
}): Promise<void> {
  if (!configuredProject({ name }).repositories.length) {
    throw new TitanError({
      message: `${name} has no GitHub repository in Settings, and a configuration on this computer is found again by its name`,
      code: 'NOT_FOUND',
    })
  }

  requireValid(await checkConfiguration({
    name,
    scope: 'project',
    text,
  }))
  await installWhereMissing()
  await writeConfiguration({
    name,
    scope: 'machine',
    text,
    before: 'none',
  })
}

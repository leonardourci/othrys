import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '#app/run-process.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import type { ConfigurationCheck, DeslopConfiguration } from './model.ts'

const DESLOP = join(
  'node_modules',
  '.bin',
  'deslop',
)
const ANSWER_MS = 20_000
const UNKNOWN_COMMAND = /Unknown command|USAGE/

interface Answer {
  value?: unknown
  tooOld: boolean
}

function projectFolder({ name }: { name: string }): string {
  const project = readSettingsFile().document.projects[name]

  if (!project?.repo) {
    throw new TitanError({
      message: `no project with a folder is called ${name}`,
      code: 'NOT_FOUND',
    })
  }

  return project.repo
}

function parsed({ text }: { text: string }): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

async function askDeslop({
  folder,
  args = [],
  input,
}: {
  folder: string
  args?: string[]
  input?: string
}): Promise<Answer> {
  const command = join(
    folder,
    DESLOP,
  )

  if (!existsSync(command)) {
    throw new TitanError({
      message: 'deslop is not installed in this project’s folder; install its packages first',
      code: 'NOT_FOUND',
    })
  }

  const {
    stdout,
    stderr,
  } = await runProcess({
    command,
    args: [
      'config',
      ...args,
      '--json',
    ],
    cwd: folder,
    input,
    timeout: ANSWER_MS,
  })
  const value = parsed({ text: stdout })
  const said = `${stdout}${stderr}`
  const tooOld = value === undefined && UNKNOWN_COMMAND.test(said)

  if (value === undefined && !tooOld) {
    throw new TitanError({
      message: `deslop gave no answer about its configuration: ${said.trim().split('\n')[0] || 'it said nothing'}`,
      code: 'UNAVAILABLE',
    })
  }

  return {
    value,
    tooOld,
  }
}

export async function readConfiguration({ name }: { name: string }): Promise<DeslopConfiguration> {
  const {
    value,
    tooOld,
  } = await askDeslop({ folder: projectFolder({ name }) })

  return tooOld ? { state: 'too-old' } : value as DeslopConfiguration
}

export async function checkConfiguration({
  name,
  scope,
  text,
}: {
  name: string
  scope: 'project' | 'person'
  text: string
}): Promise<ConfigurationCheck> {
  const { value } = await askDeslop({
    folder: projectFolder({ name }),
    args: [
      '--check',
      '--scope',
      scope,
    ],
    input: text,
  })

  return value as ConfigurationCheck
}

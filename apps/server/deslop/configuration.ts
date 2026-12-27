import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '#app/run-process.ts'
import { openFileChanges, proposeFileChange, type ProposedChange } from '#github/file-change.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import type { ConfigurationCheck, DeslopConfiguration } from './model.ts'

const DESLOP = join(
  'node_modules',
  '.bin',
  'deslop',
)
const ANSWER_MS = 20_000
const CONFIG = 'deslop.config.json'
const TOPIC = 'deslop-config'
const TITLE = 'chore(deslop): change the configuration'
const UNKNOWN_COMMAND = /Unknown command|USAGE/

interface Answer {
  value?: unknown
  tooOld: boolean
}

function configuredProject({ name }: { name: string }) {
  const project = readSettingsFile().document.projects[name]

  if (!project?.repo) {
    throw new TitanError({
      message: `no project with a folder is called ${name}`,
      code: 'NOT_FOUND',
    })
  }

  return {
    folder: project.repo,
    repositories: project.github ?? [],
  }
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
    folder,
    repositories,
  } = configuredProject({ name })
  const {
    value,
    tooOld,
  } = await askDeslop({ folder })

  if (tooOld) {
    return { state: 'too-old' }
  }

  const [repo] = repositories

  return {
    ...value as Extract<DeslopConfiguration, { files: unknown }>,
    proposed: repo ? await openFileChanges({
      repo,
      topic: TOPIC,
    }) : [],
  }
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
    folder: configuredProject({ name }).folder,
    args: [
      '--check',
      '--scope',
      scope,
    ],
    input: text,
  })

  return value as ConfigurationCheck
}

function requireValid({ errors }: Pick<ConfigurationCheck, 'errors'>): void {
  const [first] = errors

  if (first) {
    throw new TitanError({
      message: first.message,
      code: 'VALIDATION_ERROR',
    })
  }
}

export async function proposeConfiguration({
  name,
  text,
  before,
}: {
  name: string
  text: string
  before: string
}): Promise<ProposedChange> {
  const [repo] = configuredProject({ name }).repositories

  if (!repo) {
    throw new TitanError({
      message: `${name} has no GitHub repository in Settings, so there is nowhere to open a pull request`,
      code: 'NOT_FOUND',
    })
  }

  const checked = await checkConfiguration({
    name,
    scope: 'project',
    text,
  })
  requireValid(checked)

  return await proposeFileChange({
    repo,
    path: CONFIG,
    text: checked.text,
    before,
    topic: TOPIC,
    title: TITLE,
    body: `Changes \`${CONFIG}\`. It was edited and checked in Othrys, in the window of the project ${name}.`,
  })
}

export async function writeConfiguration({
  name,
  scope,
  text,
  before,
}: {
  name: string
  scope: 'machine' | 'person'
  text: string
  before: string
}): Promise<DeslopConfiguration> {
  const { value } = await askDeslop({
    folder: configuredProject({ name }).folder,
    args: [
      '--write',
      '--scope',
      scope,
      '--expect',
      before,
    ],
    input: text,
  })
  const {
    written,
    message,
    errors = [],
  } = value as {
    written: boolean
    message?: string
    errors?: ConfigurationCheck['errors']
  }
  requireValid({ errors })

  if (!written) {
    throw new TitanError({
      message: message ?? 'deslop did not save the change',
      code: 'CONFLICT',
    })
  }

  return await readConfiguration({ name })
}

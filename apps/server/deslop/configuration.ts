import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '#app/run-process.ts'
import type { Meta } from '#cli/command-meta.ts'
import { proposeFileChange, waitingFileChange, type WaitingChange } from '#github/file-change.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { githubLinks } from '#projects/settings.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { cardForChange, titanOf } from './configuration-card.ts'
import type { ConfigurationCheck, DeslopConfiguration, ReadConfiguration, WaitingConfiguration } from './model.ts'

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
    titans: project.titans,
  }
}

async function repositoryOf({
  folder,
  repositories,
}: {
  folder: string
  repositories: string[]
}): Promise<string | undefined> {
  const [origin] = await githubLinks({ path: folder })
  const own = repositories.find(repo => repo.toLowerCase() === origin?.toLowerCase())

  return own ?? repositories[0]
}

const waitingOf = ({
  change: {
    url,
    number,
    text,
    sha256,
  },
  errors,
}: {
  change: WaitingChange
  errors: WaitingConfiguration['errors']
}): WaitingConfiguration => ({
  url,
  number,
  text,
  sha256,
  errors,
})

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

const settingsIn = ({ text }: { text: string }) =>
  (parsed({ text }) ?? {}) as Record<string, unknown>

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

async function waitingChange({ repo }: { repo: string }) {
  try {
    return {
      change: await waitingFileChange({
        repo,
        path: CONFIG,
        topic: TOPIC,
      }),
    }
  } catch (error) {
    log({
      level: 'warn',
      operation: 'deslop.waiting',
      error,
    })

    return { unknown: true }
  }
}

async function waitingConfiguration({ name }: {
  name: string
}): Promise<Pick<ReadConfiguration, 'waiting' | 'waitingUnknown'>> {
  const repo = await repositoryOf(configuredProject({ name }))

  if (!repo) {
    return {}
  }

  const {
    change,
    unknown,
  } = await waitingChange({ repo })

  if (!change) {
    return { waitingUnknown: unknown }
  }

  const { errors } = await checkConfiguration({
    name,
    scope: 'project',
    text: change.text,
  })

  return {
    waiting: waitingOf({
      change,
      errors,
    }),
  }
}

export async function readConfiguration({ name }: { name: string }): Promise<DeslopConfiguration> {
  const { folder } = configuredProject({ name })
  const {
    value,
    tooOld,
  } = await askDeslop({ folder })

  if (tooOld) {
    return { state: 'too-old' }
  }

  const configuration = value as ReadConfiguration
  const inRepository = configuration.files.some(({
    scope,
    active,
  }) => active && scope === 'project')

  return {
    ...configuration,
    ...inRepository ? await waitingConfiguration({ name }) : {},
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
  meta,
}: {
  name: string
  text: string
  before: string
  meta: Meta
}): Promise<WaitingConfiguration> {
  const {
    folder,
    repositories,
    titans,
  } = configuredProject({ name })
  const repo = await repositoryOf({
    folder,
    repositories,
  })
  titanOf({
    project: name,
    titans,
  })

  if (!repo) {
    throw new TitanError({
      message: `${name} has no GitHub repository in Settings, so there is nowhere to open a pull request`,
      code: 'NOT_FOUND',
    })
  }

  const [
    checked,
    { value },
  ] = await Promise.all([
    checkConfiguration({
      name,
      scope: 'project',
      text,
    }),
    askDeslop({ folder }),
  ])
  requireValid(checked)

  const change = await proposeFileChange({
    repo,
    path: CONFIG,
    text: checked.text,
    before,
    topic: TOPIC,
    title: TITLE,
    body: `Changes \`${CONFIG}\`. It was edited and checked in Othrys, in the window of the project ${name}.`,
  })
  await cardForChange({
    project: name,
    titans,
    change,
    before: settingsIn({ text: change.original }),
    after: settingsIn({ text: checked.text }),
    fields: (value as ReadConfiguration).schemas.project.properties ?? {},
    meta,
  })

  return waitingOf({
    change,
    errors: checked.errors,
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

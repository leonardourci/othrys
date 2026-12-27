import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { TitanError } from '#store/errors.ts'
import { expandHome } from '#store/paths.ts'
import type { PolisLimit } from '#poleis/poleis.service.ts'
import type { AgentConfig } from '#workers/model.ts'
import type { HelperModels } from '#settings/model.ts'
import type { Meta } from '#cli/command-meta.ts'
import { withRegistryLock } from '#store/storage.ts'
import { agentAccounts, readSettingsFile, settingsPath, updateSettingsFile } from '#settings/file.ts'
import { hasNativeAccounts } from './account-choice.ts'
import { AGENT_PROGRAMS, installedAgents, usableAgents } from './agents-here.ts'
import { candidateIssues, checkDispatch, fallbackAccount, HARNESSES, type DispatchDocument } from './dispatch-check.ts'
import { LEVEL_DEFAULTS, LEVELS, type LevelName } from './levels.ts'

export type Harness = AgentConfig['harness']
export type Candidate = Omit<AgentConfig, 'quota'>
export interface Rule {
  when: string
  candidates: Candidate[]
}
export type { LevelName } from './levels.ts'
export interface Level {
  when?: string
  effort: string
  models: Candidate[]
}
export interface TitanDispatch {
  rules?: Record<string, Rule>
  levels?: Partial<Record<LevelName, Level>>
  helper?: 'auto' | HelperModels
  default?: Candidate[]
  main?: string
}
export const namedCandidates = ({ dispatch }: { dispatch: TitanDispatch }): Candidate[] => [
  ...Object.values(dispatch.levels ?? {}).flatMap(level => level?.models ?? []),
  ...Object.values(dispatch.rules ?? {}).flatMap(rule => rule.candidates),
  ...dispatch.default ?? [],
]

export interface Account {
  provider: Harness
  folder: string
  label?: string
}
export interface EffectiveDispatch {
  dispatch: TitanDispatch
  accounts: Record<string, Account>
  polis?: PolisLimit
  // Set when the accounts are the harnesses' default logins, whose folders follow each process's environment.
  fallback?: true
}

type Fields = Record<string, unknown>

// A build carries its own copies, since an upgrade changes the checkout while this server still runs.
// They stay in workers/, where the version before or after this one looks for them.
const TEMPLATES = import.meta.url.endsWith('.ts') ? join(
  OTHRYS_ROOT,
  'setup',
  'config',
) : join(
  import.meta.dirname,
  '..',
  'workers',
)

function templatePath({ accounts = false }: { accounts?: boolean } = {}): string {
  return join(
    TEMPLATES,
    accounts ? 'titan-accounts.example.json' : 'titan-dispatch.example.json',
  )
}

// Unlike owner config, a missing shipped template is a broken install, so this throws instead of reading as empty.
function readTemplate({ accounts = false }: { accounts?: boolean } = {}): Fields {
  return JSON.parse(readFileSync(
    templatePath({ accounts }),
    'utf8',
  )) as Fields
}

function templateRules(): Pick<TitanDispatch, 'rules' | 'levels' | 'default'> {
  const template = readTemplate() as Partial<TitanDispatch>

  return {
    rules: template.rules ?? {},
    levels: template.levels ?? {},
    default: template.default ?? [],
  }
}

export function templateAccounts(): { accounts: Record<string, Account> } {
  const template = readTemplate({ accounts: true }) as { accounts: Record<string, Account> }

  for (const account of Object.values(template.accounts)) {
    const folder = process.env[loginVariable({ provider: account.provider })]

    if (folder) {
      account.folder = folder
    }
  }

  return template
}

export const templateDocument = (): DispatchDocument => ({
  ...templateRules(),
  ...templateAccounts(),
})

function committedDocument(): DispatchDocument | undefined {
  const { document } = readSettingsFile()

  return document.dispatch ? structuredClone({
    ...document.dispatch,
    accounts: document.accounts ?? {},
  }) : undefined
}

export function onTemplate(): boolean {
  return !committedDocument()
}

export function invalid({ message }: { message: string }): never {
  throw new TitanError({
    message,
    code: 'VALIDATION_ERROR',
  })
}

export function candidates({ value }: { value: unknown }): Candidate[] {
  const [issue] = candidateIssues({ value })

  if (issue) {
    invalid({ message: `${issue.path || '/'} ${issue.problem}` })
  }

  return value as Candidate[]
}

export function saveDispatch({
  document,
  meta,
  ifRevision,
}: {
  document: DispatchDocument
  meta: Pick<Meta, 'actor' | 'at'>
  ifRevision?: number
}): void {
  updateSettingsFile({
    meta,
    ifRevision,
    update: ({ document: settings }) => {
      const {
        accounts,
        ...dispatch
      } = structuredClone(document)

      for (const polis of Object.values(settings.poleis ?? {})) {
        polis.accounts = polis.accounts.filter(name => !settings.accounts?.[name] || accounts[name])
      }

      return {
        ...settings,
        dispatch,
        accounts: Object.fromEntries(Object.entries(accounts).filter(([name]) => !Object.hasOwn(
          agentAccounts({ document: settings }),
          name,
        ))),
      }
    },
  })
}

export function initConfig({ meta }: { meta: Meta }): { settings: string } {
  withRegistryLock({
    fn: () => {
      if (!committedDocument()) {
        saveDispatch({
          document: documentOfThisComputer(),
          meta,
        })
      }
    },
  })

  return { settings: settingsPath() }
}

function checked({ document }: { document: unknown }): DispatchDocument {
  const errors = checkDispatch({ document }).filter(issue => issue.level === 'error' && !issue.readable)

  if (errors.length) {
    throw new TitanError({
      message: `heads dispatch is invalid: ${errors.map(issue => `${issue.path} ${issue.problem}`).join('; ')}`,
      code: 'VALIDATION_ERROR',
      help: ['Run `othrys rule schema` for accepted values. Edit the dispatch rules in Settings.'],
    })
  }

  return document as DispatchDocument
}

export function nativeAccounts(): Record<string, Account> {
  const { accounts } = templateAccounts()
  const named = Object.values(accounts).map(({ provider }) => provider)
  const others = AGENT_PROGRAMS.filter(provider => !named.includes(provider))

  return {
    ...accounts,
    ...Object.fromEntries(others.map(provider => [
      `${provider}:personal`,
      {
        provider,
        folder: defaultLogin({ provider }),
      },
    ])),
  }
}

// The logins a home works with until its owner saves accounts: those of the agents that are on this computer.
export function accountsHere({
  document,
}: {
  document: Parameters<typeof agentAccounts>[0]['document']
}): Record<string, Account> {
  const installed = installedAgents()
  // KEEP: A login folder without its program belongs to an agent that was used here, so its Titan keeps its account.
  const known = Object.entries(nativeAccounts())
    .filter(([
      , account,
    ]) => installed.includes(account.provider) || existsSync(loginFolder({ account })))
  const nothingHere = !known.length && !Object.keys(agentAccounts({ document })).length

  return nothingHere ? templateAccounts().accounts : Object.fromEntries(known)
}

function documentOfThisComputer(): DispatchDocument {
  const template = templateDocument()
  const { document: settings } = readSettingsFile()
  const commands = agentAccounts({ document: settings })
  const usable = usableAgents()
  const accounts = accountsHere({ document: settings })
  const providers = new Set(Object.values(accounts).map(({ provider }) => provider))
  const hasAccount = ({ harness }: Candidate) => providers.has(harness)
  const shipped = template.default ?? []
  const others: Candidate[] = [
    ...[...providers].filter(provider => !shipped.some(({ harness }) => harness === provider))
      .map(harness => ({ harness })),
    ...Object.keys(commands).map(account => ({
      harness: 'agent' as const,
      account,
    })),
  ]
  const isUsable = ({ harness }: Candidate) => harness === 'agent' || usable.includes(harness)
  const usableFirst = [
    ...shipped.filter(hasAccount),
    ...others,
  ].toSorted((
    left,
    right,
  ) => Number(isUsable(right)) - Number(isUsable(left)))
  const [first] = usableFirst
  const document: DispatchDocument = {
    ...template,
    default: usableFirst,
    rules: Object.fromEntries(Object.entries(template.rules ?? {}).map(([
      name,
      rule,
    ]) => [
      name,
      {
        ...rule,
        candidates: rule.candidates.filter(hasAccount),
      },
    ])),
    accounts,
  }

  // KEEP: The shipped levels name models of the shipped agents only.
  if (first && others.includes(first)) {
    document.levels = Object.fromEntries(LEVELS.map(level => [
      level,
      {
        effort: LEVEL_DEFAULTS[level].effort,
        models: [first],
      },
    ]))
  }

  return document
}

// The saved document with any errors it holds, so a patch can still repair it; readers take effectiveDispatch.
export function lockedDocument(): DispatchDocument {
  const document = committedDocument() ?? documentOfThisComputer()
  document.accounts = {
    ...document.accounts,
    ...agentAccounts({ document: readSettingsFile().document }),
  }

  return document
}

export function effectiveDispatch({
  document = lockedDocument(),
}: { document?: unknown } = {}): EffectiveDispatch {
  const {
    accounts: registered,
    ...dispatch
  } = checked({ document })

  if (hasNativeAccounts({ accounts: registered })) {
    return {
      dispatch,
      accounts: registered,
    }
  }

  // With no registered accounts, Titan and workers run on each harness's own login, as an unconfigured harness does.
  const accounts: Record<string, Account> = {
    ...Object.fromEntries(HARNESSES
      .filter(provider => provider !== 'agent' && existsSync(defaultLogin({ provider })))
      .map(provider => [
        fallbackAccount({ provider }),
        {
          provider,
          folder: defaultLogin({ provider }),
        },
      ])),
    ...registered,
  }
  const names = Object.keys(accounts)
  const main = dispatch.main ?? names[0]
  const fallback: TitanDispatch = { ...dispatch }

  if (main) {
    fallback.main = main
  }

  return {
    dispatch: fallback,
    accounts,
    fallback: true,
  }
}

const LOGIN_VARIABLES: Record<Harness, string> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  agent: 'OTHRYS_AGENT_HOME',
  pi: 'PI_CODING_AGENT_DIR',
}

const DEFAULT_FOLDERS: Record<Harness, string> = {
  claude: '.claude',
  codex: '.codex',
  agent: '.othrys/agents',
  pi: '.pi/agent',
}

export function loginVariable({ provider }: { provider: Harness }): string {
  return LOGIN_VARIABLES[provider]
}

export function defaultLogin({
  provider,
  env = process.env,
}: {
  provider: Harness
  env?: NodeJS.ProcessEnv
}): string {
  return env[loginVariable({ provider })] || join(
    homedir(),
    DEFAULT_FOLDERS[provider],
  )
}

export function loginFolder({ account }: { account: Account }): string {
  return resolve(expandHome({ path: account.folder }))
}

export function isDefaultLogin({
  account,
  env = process.env,
}: {
  account: Account
  env?: NodeJS.ProcessEnv
}): boolean {
  return account.provider !== 'agent' && !env[loginVariable({ provider: account.provider })]
    && loginFolder({ account }) === defaultLogin({
      provider: account.provider,
      env,
    })
}

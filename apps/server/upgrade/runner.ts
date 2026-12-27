import { findProgram } from '#app/find-program.ts'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { activeBuildDirectory, finishCheckoutBuild, makeStagingNamedAfterProcess, prepareActivation } from './pending.ts'
import { installPrebuilt, isReleased, RUNTIME_LAYOUT } from './artifacts.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { runFile } from '#app/run-process.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { ensureHomeFormat, readFormatVersion } from '#store/home-format.ts'
import { replaceFile } from '#store/storage.ts'
import { gitVersion, readBuildVersion, RELEASE_TAG as RELEASE_VERSION_TAG } from '#cli/version.ts'
import type { UpgradeChannel, UpgradeOperation, UpgradeStep, UpgradeStepName } from './model.ts'

const NETWORK_MS = 60_000
const BUILD_MS = 15 * 60_000
const MAIN = 'refs/heads/main'
const CANARY = 'refs/othrys/canary'
const CANARY_REF = 'refs/othrys/upgrade/main'
const RELEASE_TAG = new RegExp(`^refs/tags/${RELEASE_VERSION_TAG.source.slice(1)}`)
const SHOWN_PATHS = 10
const NO_RELEASE = 'There is no release yet. Set upgradeChannel to canary to follow main.'

const ERROR_LINE = /^\s*\w*Error\b/

const excerpt = ({ text }: { text: string }) => {
  const lines = text.split('\n').map(line => line.trimEnd())
    .filter(Boolean)
  const tail = lines.slice(-8)
  const reason = lines.find(line => ERROR_LINE.test(line))
  const tailText = tail.join('\n').slice(-1000)

  if (!reason || tailText.split('\n').includes(reason)) {
    return tailText
  }

  return `${reason.slice(
    0,
    300,
  )}\n${tailText.slice(-699)}`
}

async function run({
  root,
  command,
  args,
  timeout = NETWORK_MS,
  env,
  signal,
  input,
}: {
  root: string
  command: string
  args: string[]
  timeout?: number
  env?: Record<string, string>
  signal?: AbortSignal
  input?: string
}): Promise<string> {
  try {
    const { stdout } = await runFile({
      command,
      args,
      input,
      options: {
        cwd: root,
        timeout,
        signal,
        maxBuffer: 64 * 1024 * 1024,
        // A remote that wants a login fails instead of waiting on a prompt nobody sees.
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
          ...env,
        },
      },
    })

    return stdout.trimEnd()
  } catch (error) {
    const failed = error as Error & {
      stdout?: string
      stderr?: string
    }

    throw new Error(
      excerpt({ text: `${failed.stdout ?? ''}\n${failed.stderr ?? ''}` }) || failed.message,
      { cause: error },
    )
  }
}

export const git = ({
  root,
  args,
  signal,
  input,
}: {
  root: string
  args: string[]
  signal?: AbortSignal
  input?: string
}) => run({
  root,
  command: 'git',
  args,
  signal,
  input,
})

const rewriteCheckout = ({
  root,
  args,
}: {
  root: string
  args: string[]
}) => run({
  root,
  command: 'git',
  args,
  timeout: BUILD_MS,
})

async function isAncestor({
  root,
  commit,
  ancestor,
}: {
  root: string
  commit: string
  ancestor: string
}) {
  try {
    await git({
      root,
      args: [
        'merge-base',
        '--is-ancestor',
        ancestor,
        commit,
      ],
    })

    return true
  } catch (error) {
    if (error instanceof Error && (error.cause as { code?: unknown } | undefined)?.code === 1) {
      return false
    }

    throw error
  }
}

function parentPaths({ path }: { path: string }) {
  const parts = path.split('/')

  return parts.slice(1).map((
    _,
    index,
  ) => parts.slice(
    0,
    index + 1,
  ).join('/'))
}

async function blockingPaths({
  root,
  to,
}: {
  root: string
  to: string
}) {
  const added = (await git({
    root,
    args: [
      'diff',
      '-z',
      '--name-only',
      '--no-renames',
      '--diff-filter=A',
      'HEAD',
      to,
    ],
  })).split('\0').filter(Boolean)

  if (!added.length) {
    return []
  }

  const ignoresCase = await git({
    root,
    args: [
      'config',
      '--type=bool',
      '--default=false',
      '--get',
      'core.ignoreCase',
    ],
  }) === 'true'
  const comparePath = ({ path }: { path: string }) => ignoresCase ? path.toLowerCase() : path
  const incomingPaths = added.map(path => comparePath({ path }))
  const incoming = new Set(incomingPaths)
  const incomingParents = new Set(incomingPaths.flatMap(path => parentPaths({ path })))
  const roots = new Set(added.map(path => path.split('/')[0]))
  const pathspec = ignoresCase ? ':(icase,literal)' : ':(literal)'
  const listed = await git({
    root,
    args: [
      'ls-files',
      '-z',
      '--others',
      '--',
      ...[...roots].map(path => `${pathspec}${path}`),
    ],
  })

  return listed.split('\0').filter(entry => {
    const listedPath = entry.endsWith('/') ? entry.slice(
      0,
      -1,
    ) : entry
    const path = comparePath({ path: listedPath })

    return incoming.has(path)
      || incomingParents.has(path)
      || parentPaths({ path }).some(parent => incoming.has(parent))
  })
}

function pathList({ paths }: { paths: string[] }) {
  const shown = paths.slice(
    0,
    SHOWN_PATHS,
  )
  const remaining = paths.length - shown.length

  if (remaining > 0) {
    shown.push(`and ${remaining} more`)
  }

  return shown.join('\n')
}

async function checkCheckoutAndLocalFiles({
  root,
  to,
  backward,
}: {
  root: string
  to: string
  backward: boolean
}) {
  const forward = await isAncestor({
    root,
    commit: to,
    ancestor: 'HEAD',
  })

  if (!forward && !backward) {
    throw new Error('The Othrys folder has commits the update does not, so it cannot fast-forward. Nothing was changed.')
  }

  const blocking = await blockingPaths({
    root,
    to,
  })

  if (blocking.length) {
    throw new Error(`Local files are where the update writes, so nothing was changed. Move them out of the Othrys folder and upgrade again:\n${pathList({ paths: blocking })}`)
  }
}

const trackedChanges = ({ root }: { root: string }) => git({
  root,
  args: [
    'status',
    '--porcelain',
    '--untracked-files=no',
  ],
})

async function checkReplacedDeletions({ root }: { root: string }) {
  const deletedPaths = (await git({
    root,
    args: [
      'diff',
      'HEAD',
      '--no-renames',
      '--diff-filter=D',
      '--name-only',
      '-z',
    ],
  })).split('\0').filter(Boolean)
  const replacements = deletedPaths.filter(path => lstatSync(
    join(
      root,
      path,
    ),
    { throwIfNoEntry: false },
  ))

  if (replacements.length) {
    throw new Error(`Local files replace deleted tracked files. Move them out of the Othrys folder and upgrade again:\n${pathList({ paths: replacements })}`)
  }
}

const SAVED_LOCAL_WORK = 'Othrys upgrade saved local work'

async function stashTrackedChanges({
  root,
  message,
}: {
  root: string
  message: string
}) {
  if (!await trackedChanges({ root })) {
    return undefined
  }

  await rewriteCheckout({
    root,
    args: [
      'stash',
      'push',
      '-m',
      message,
    ],
  })

  return await git({
    root,
    args: [
      'rev-parse',
      'refs/stash',
    ],
  })
}

const newestStash = ({ root }: { root: string }) => git({
  root,
  args: [
    'for-each-ref',
    '--format=%(objectname)',
    'refs/stash',
  ],
})

async function localWorkSavedSince({
  root,
  before,
}: {
  root: string
  before: string
}): Promise<string[]> {
  const listed = await git({
    root,
    args: [
      'stash',
      'list',
      '--format=%H %gs',
    ],
  })
  const stashes = listed.split('\n').map(line => ({
    commit: line.split(' ')[0]!,
    ours: line.endsWith(`: ${SAVED_LOCAL_WORK}`),
  }))
  const known = stashes.findIndex(({ commit }) => commit === before)

  return stashes.slice(
    0,
    known === -1 ? undefined : known,
  ).filter(({ ours }) => ours)
    .map(({ commit }) => commit)
}

const PNPM_THROUGH_NPX = [
  '--yes',
  'pnpm@11',
]

const pnpmInvocation = ({ args }: { args: string[] }) => {
  const installed = findProgram({ command: 'pnpm' }) !== undefined

  if (installed) {
    return {
      command: 'pnpm',
      args,
    }
  }

  return {
    command: 'npx',
    args: [
      ...PNPM_THROUGH_NPX,
      ...args,
    ],
  }
}

// pnpm stops to ask before replacing node_modules unless it knows no one can answer.
const pnpm = ({
  root,
  args,
  signal,
  buildDirectory,
  env,
}: {
  root: string
  args: string[]
  signal?: AbortSignal
  buildDirectory?: string
  env?: Record<string, string>
}) => run({
  root,
  ...pnpmInvocation({ args }),
  timeout: BUILD_MS,
  env: {
    CI: 'true',
    ...env,
    ...buildDirectory ? { OTHRYS_BUILD_DIRECTORY: buildDirectory } : {},
  },
  signal,
})

async function prepareSource({
  root,
  staging,
  source,
  commit,
  signal,
}: {
  root: string
  staging: string
  source: string
  commit: string
  signal?: AbortSignal
}) {
  const archive = join(
    staging,
    'source.tar',
  )
  mkdirSync(source)

  try {
    await git({
      root,
      args: [
        'archive',
        '--format=tar',
        `--output=${archive}`,
        commit,
      ],
      signal,
    })
    await run({
      root: source,
      command: 'tar',
      args: [
        '-xf',
        archive,
      ],
      signal,
    })
  } finally {
    rmSync(
      archive,
      { force: true },
    )
  }
}

interface RemoteTarget {
  ref: string
  commit: string
}

const newerVersion = ({
  version,
  than,
}: {
  version: bigint[]
  than: bigint[]
}) => {
  const differing = version.findIndex((
    part,
    index,
  ) => part !== than[index])

  return differing !== -1 && version[differing] > than[differing]
}

async function newestRelease({
  root,
  signal,
}: {
  root: string
  signal?: AbortSignal
}): Promise<RemoteTarget | undefined> {
  const listed = await git({
    root,
    signal,
    args: [
      'ls-remote',
      '--tags',
      'origin',
      'v*',
    ],
  })
  const commits = new Map<string, string>()

  for (const line of listed.split('\n')) {
    const [
      commit,
      ref,
    ] = line.split('\t')

    if (commit && ref) {
      commits.set(
        ref,
        commit,
      )
    }
  }

  const newestFirst = [...commits].flatMap(([
    ref,
    object,
  ]) => {
    const version = RELEASE_TAG.exec(ref)?.slice(1)
      .map(part => BigInt(part))

    return version ? [
      {
        ref,
        commit: commits.get(`${ref}^{}`) ?? object,
        version,
      },
    ] : []
  }).sort((
    a,
    b,
  ) => newerVersion({
    version: a.version,
    than: b.version,
  }) ? -1 : 1)

  for (const {
    ref,
    commit,
  } of newestFirst) {
    const released = await isReleased({
      tag: ref.slice('refs/tags/'.length),
      signal,
    })

    if (released) {
      return {
        ref,
        commit,
      }
    }
  }

  return undefined
}

async function remoteTarget({
  root,
  channel,
  signal,
}: {
  root: string
  channel: UpgradeChannel
  signal?: AbortSignal
}): Promise<RemoteTarget | undefined> {
  if (channel === 'stable') {
    return await newestRelease({
      root,
      signal,
    })
  }

  const listed = new Map((await git({
    root,
    signal,
    args: [
      'ls-remote',
      'origin',
      CANARY,
      MAIN,
    ],
  })).split('\n').map(line => {
    const [
      commit,
      ref,
    ] = line.split('\t')

    return [
      ref,
      commit,
    ]
  }))
  const ref = listed.has(CANARY) ? CANARY : MAIN
  const commit = listed.get(ref)

  return commit ? {
    ref,
    commit,
  } : undefined
}

async function mainCommit({
  root,
  signal,
}: {
  root: string
  signal?: AbortSignal
}) {
  return (await git({
    root,
    signal,
    args: [
      'ls-remote',
      'origin',
      MAIN,
    ],
  })).split(/\s/)[0] || undefined
}

export async function upgradeAvailable({
  root = OTHRYS_ROOT,
  channel,
}: {
  root?: string
  channel: UpgradeChannel
}): Promise<{
  available: boolean
  target?: string
} | undefined> {
  try {
    const head = await git({
      root,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    const began = cutCommit({ startFile: await startCommitFile({ root }) })

    // A cut upgrade that already pulled leaves origin with nothing newer, yet the build is still the old one.
    if (began !== undefined && began !== head) {
      return { available: true }
    }

    const remote = (await remoteTarget({
      root,
      channel,
    }))?.commit

    if (!remote) {
      return undefined
    }

    if (remote === head) {
      return { available: false }
    }

    const found = {
      available: true,
      target: remote,
    }

    if (channel === 'stable') {
      return found
    }

    const knownRemote = await unknownOnFailure({
      read: () => git({
        root,
        args: [
          'cat-file',
          '-e',
          remote,
        ],
      }),
    })

    if (knownRemote === undefined) {
      return found
    }

    return await isAncestor({
      root,
      commit: 'HEAD',
      ancestor: remote,
    }) ? { available: false } : found
  } catch {
    // Offline or no origin: no answer, so the page shows no hint.
    return undefined
  }
}

// A git read that fails on a folder that is not a checkout, or offline, leaves its value unknown.
async function unknownOnFailure<T>({ read }: { read(): Promise<T> }) {
  try {
    return await read()
  } catch {
    return undefined
  }
}

async function checkStableReturn({
  root,
  from,
  to,
  signal,
}: {
  root: string
  from: string
  to: string
  signal?: AbortSignal
}) {
  const published = await mainCommit({
    root,
    signal,
  })

  if (!published) {
    throw new Error('origin has no main branch to verify the checkout against.')
  }

  await git({
    root,
    args: [
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--refmap=',
      'origin',
      published,
    ],
    signal,
  })
  const publishedHead = await isAncestor({
    root,
    commit: published,
    ancestor: from,
  })

  if (!publishedHead) {
    throw new Error('The Othrys folder has local commits that are not on origin main. Publish or move them before switching back to stable. Nothing was changed.')
  }

  await checkTargetHomeFormat({
    root,
    to,
    backward: true,
  })
}

async function verifyCheckoutCommit({
  root,
  expected,
}: {
  root: string
  expected: string
}) {
  const head = await git({
    root,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })

  if (head !== expected) {
    throw new Error('HEAD changed outside the upgrade. The checkout was left alone.')
  }
}

async function switchBack({
  root,
  from,
  to,
}: {
  root: string
  from: string
  to: string
}) {
  const transaction = spawn(
    'git',
    [
      'update-ref',
      '-m',
      'Othrys switch back to stable',
      '--stdin',
    ],
    {
      cwd: root,
      timeout: BUILD_MS,
    },
  )
  const responses = createInterface({ input: transaction.stdout })
  const replies = responses[Symbol.asyncIterator]()
  let failure = ''
  transaction.stderr.setEncoding('utf8').on(
    'data',
    chunk => {
      failure += chunk
    },
  )
  transaction.stdin.on(
    'error',
    error => {
      failure ||= error.message
    },
  )
  transaction.on(
    'error',
    error => {
      failure ||= error.message
    },
  )
  const closed = new Promise<number | null>(done => transaction.once(
    'close',
    done,
  ))

  try {
    transaction.stdin.write(`start\nupdate HEAD ${to} ${from}\nprepare\n`)
    await replies.next()

    if ((await replies.next()).value !== 'prepare: ok') {
      transaction.stdin.end()
      await closed
      throw new Error(failure.trim() || 'Could not lock HEAD for the switch back to stable.')
    }

    await rewriteCheckout({
      root,
      args: [
        'read-tree',
        '-m',
        '-u',
        from,
        to,
      ],
    })
    transaction.stdin.end('commit\n')

    if (await closed !== 0) {
      throw new Error(failure.trim() || 'Could not finish the switch back to stable.')
    }
  } finally {
    if (!transaction.stdin.writableEnded) {
      transaction.stdin.end()
    }

    responses.close()
    await closed
  }
}

// Where a version keeps its server code, newest first. The upgrade reads another version's files from Git before that
// version is built, so a folder stays listed while a version that uses it can be the target.
const SERVER_FOLDERS = [
  'apps/server',
  'server',
]

async function serverFile({
  root,
  commit,
  file,
  signal,
}: {
  root: string
  commit: string
  file: string
  signal?: AbortSignal
}): Promise<string | undefined> {
  for (const folder of SERVER_FOLDERS) {
    const path = `${folder}/${file}`
    const entry = await git({
      root,
      args: [
        'ls-tree',
        commit,
        '--',
        path,
      ],
      signal,
    })

    if (entry) {
      return git({
        root,
        args: [
          'show',
          `${commit}:${path}`,
        ],
        signal,
      })
    }
  }

  return undefined
}

async function checkTargetHomeFormat({
  root,
  to,
  backward,
}: {
  root: string
  to: string
  backward: boolean
}) {
  const declaration = await serverFile({
    root,
    commit: to,
    file: 'store/home-format.json',
  })

  if (!declaration) {
    if (backward) {
      throw new Error('The target release does not declare a supported home format. Wait for a stable release with data compatibility support.')
    }

    ensureHomeFormat({ supportedVersion: 1 })

    return
  }

  const version = readFormatVersion({ text: declaration })
  ensureHomeFormat({ supportedVersion: version })
}

async function checkResumedHomeFormat({
  root,
  from,
  to,
}: {
  root: string
  from: string
  to: string
}) {
  const backward = await isAncestor({
    root,
    commit: from,
    ancestor: to,
  })

  await checkTargetHomeFormat({
    root,
    to,
    backward,
  })
}

async function upgradeFacts({ root }: { root: string }): Promise<string[]> {
  const branch = await unknownOnFailure({
    read: () => git({
      root,
      args: [
        'rev-parse',
        '--abbrev-ref',
        'HEAD',
      ],
    }),
  })

  if (branch === undefined) {
    return ['The Othrys folder is not a git checkout.']
  }

  const changed = (await trackedChanges({ root })).split('\n').filter(Boolean)
    .map(line => basename(line.slice(3).split(' -> ')
      .at(-1)!))
  const shown = changed.slice(
    0,
    3,
  ).join(', ')

  const reasons: string[] = []

  if (branch === 'HEAD') {
    reasons.push('Detached HEAD, not on main.')
  } else if (branch !== 'main') {
    reasons.push(`On ${branch}, not main.`)
  }

  if (changed.length) {
    const more = changed.length > 3 ? ` and ${changed.length - 3} more` : ''
    reasons.push(`${changed.length} ${changed.length === 1 ? 'file' : 'files'} with local changes: ${shown}${more}.`)
  }

  return reasons
}

// The file that holds the commit an upgrade began on until it ends, so the next one can tell a cut upgrade from an up-to-date folder.
const startCommitFile = async ({ root }: { root: string }) => resolve(
  root,
  await git({
    root,
    args: [
      'rev-parse',
      '--git-path',
      'othrys-upgrade-from',
    ],
  }),
)

function upgradeStart({ startFile }: { startFile: string }): {
  from: string
  stashes: string[]
  stashBefore?: string
  mergeTarget?: string
  targetRef?: string
} | undefined {
  if (!existsSync(startFile)) {
    return undefined
  }

  const text = readFileSync(
    startFile,
    'utf8',
  ).trim()

  return text.startsWith('{') ? JSON.parse(text) : {
    from: text,
    stashes: [],
  }
}

const cutCommit = ({ startFile }: { startFile: string }) => upgradeStart({ startFile })?.from

export type UpgradeResult = Pick<UpgradeOperation, 'steps' | 'from' | 'to' | 'version' | 'failed' | 'error' | 'reasons' | 'rolledBack'> & {
  state: 'upgraded' | 'current' | 'failed' | 'refused' | 'stopped'
}

let busy = false

// The caller restarts the server, and only after this reports upgraded.
// The busy flag guards one process: a CLI and a server upgrading at once can still race.
export async function runUpgrade({
  root = OTHRYS_ROOT,
  channel,
  refreshDesktop = false,
  refreshAndroid = false,
  progress = () => {},
  signal,
}: {
  root?: string
  channel: UpgradeChannel
  refreshDesktop?: boolean
  refreshAndroid?: boolean
  progress?({ steps }: { steps: UpgradeStep[] }): void | Promise<void>
  // Aborting stops the running step and goes back, as a failed step does.
  signal?: AbortSignal
}): Promise<UpgradeResult> {
  if (busy) {
    return {
      state: 'refused',
      steps: [],
      reasons: ['Another upgrade is already running.'],
    }
  }

  busy = true
  const started = performance.now()

  try {
    const result = await upgrade({
      root,
      channel,
      refreshDesktop,
      refreshAndroid,
      progress,
      signal,
    })
    log({
      operation: 'upgrade',
      status: result.state,
      ms: performance.now() - started,
    })

    return result
  } finally {
    busy = false
  }
}

async function upgrade({
  root,
  channel,
  refreshDesktop,
  refreshAndroid,
  progress,
  signal,
}: {
  root: string
  channel: UpgradeChannel
  refreshDesktop: boolean
  refreshAndroid: boolean
  progress({ steps }: { steps: UpgradeStep[] }): void | Promise<void>
  signal?: AbortSignal
}): Promise<UpgradeResult> {
  const steps: UpgradeStep[] = []
  const reasons = await upgradeFacts({ root })
  const head = await unknownOnFailure({
    read: () => git({
      root,
      args: [
        'rev-parse',
        'HEAD',
      ],
    }),
  })

  if (signal?.aborted) {
    return {
      state: 'stopped',
      steps,
      from: head,
      rolledBack: true,
    }
  }

  if (head === undefined) {
    return {
      state: 'refused',
      steps,
      reasons: ['The current commit could not be read.'],
    }
  }

  const startFile = await startCommitFile({ root })
  const previousAttempt = upgradeStart({ startFile })
  const began = previousAttempt?.from
  const savedStashes = previousAttempt?.stashes ?? []

  if (previousAttempt?.stashBefore !== undefined) {
    savedStashes.push(...await localWorkSavedSince({
      root,
      before: previousAttempt.stashBefore,
    }))
  }

  const cut = began !== undefined
  const from = cut ? began : head
  let to: string | undefined
  let mergeTarget = previousAttempt?.mergeTarget
  let targetRef = previousAttempt?.targetRef
  let checkoutMayHaveChanged = head === mergeTarget
  let savingLocalWork = false
  let stashBefore: string | undefined
  let staging: string | undefined
  let checkoutInstallStarted = false

  const saveAttempt = () => {
    replaceFile({
      path: startFile,
      text: JSON.stringify({
        from,
        stashes: savedStashes,
        stashBefore,
        mergeTarget,
        targetRef,
      }),
    })
  }

  const ended = ({ result }: { result: UpgradeResult }) => {
    const partlyUpgraded = result.rolledBack === false

    if (!partlyUpgraded) {
      rmSync(
        startFile,
        { force: true },
      )
    }

    const workToRestore = result.rolledBack ? [] : savedStashes

    return {
      ...result,
      reasons: [
        ...reasons,
        ...workToRestore.map(saved => `Saved local work as ${saved}. Use git stash apply --index ${saved} in the Othrys folder to restore it.`),
      ],
    }
  }

  const step = async ({
    name,
    work,
  }: {
    name: UpgradeStepName
    work(): Promise<unknown>
  }) => {
    const started = Date.now()
    const entry: UpgradeStep = {
      step: name,
      state: 'running',
      seconds: 0,
    }
    steps.push(entry)
    await progress({ steps })

    try {
      signal?.throwIfAborted()
      await work()
      // A stop that lands as the step ends still goes back.
      signal?.throwIfAborted()
      entry.state = 'done'
    } catch (error) {
      entry.state = signal?.aborted ? 'stopped' : 'failed'
      throw error
    } finally {
      entry.seconds = Math.round((Date.now() - started) / 1000)
      await progress({ steps })
    }
  }

  try {
    await step({
      name: 'pull',
      work: async () => {
        const clearPreviousUpgrade = `Once the checkout is as you want it, delete ${startFile} and upgrade again.`

        if (mergeTarget) {
          if (head === from) {
            checkoutMayHaveChanged = true
            throw new Error('The previous upgrade stopped during the pull. Restoring the previous checkout.')
          }

          if (head !== mergeTarget) {
            throw new Error(`HEAD changed since the previous upgrade, so the checkout was left alone. ${clearPreviousUpgrade}`)
          }

          await checkResumedHomeFormat({
            root,
            from,
            to: head,
          })

          to = head

          return
        }

        const target = await remoteTarget({
          root,
          channel,
          signal,
        })

        if (channel === 'stable' && !target) {
          throw new Error(NO_RELEASE)
        }

        const stable = channel === 'stable' ? target : undefined
        targetRef = target?.ref ?? MAIN
        await git({
          root,
          args: [
            'fetch',
            '--tags',
            '--force',
            '--no-write-fetch-head',
            'origin',
            stable?.ref ?? `+${targetRef}:${CANARY_REF}`,
          ],
          signal,
        })
        to = await git({
          root,
          args: [
            'rev-parse',
            `${stable?.commit ?? CANARY_REF}^{commit}`,
          ],
        })

        if (head !== from) {
          if (head !== to) {
            throw new Error(`The checkout differs from the target of the previous upgrade, so it was left alone. ${clearPreviousUpgrade}`)
          }

          mergeTarget = head
          checkoutMayHaveChanged = true
          saveAttempt()

          await checkResumedHomeFormat({
            root,
            from,
            to: head,
          })

          return
        }

        const pulledAlready = await isAncestor({
          root,
          commit: head,
          ancestor: to,
        })

        const backward = channel === 'stable' && pulledAlready && head !== to

        if (pulledAlready && !backward) {
          return
        }

        if (channel === 'stable' && !pulledAlready && !await isAncestor({
          root,
          commit: to,
          ancestor: head,
        })) {
          throw new Error('This checkout and the stable patch have diverged. Switch Upgrade channel to canary, upgrade there first, then switch back to stable and upgrade again. Publish or move any local-only commits first. Nothing was changed.')
        }

        if (backward) {
          await checkStableReturn({
            root,
            from,
            to,
            signal,
          })
          await verifyCheckoutCommit({
            root,
            expected: from,
          })
        } else {
          await checkTargetHomeFormat({
            root,
            to,
            backward,
          })
        }

        await checkCheckoutAndLocalFiles({
          root,
          to,
          backward,
        })
        await checkReplacedDeletions({ root })
        signal?.throwIfAborted()
        stashBefore = await newestStash({ root })
        saveAttempt()
        checkoutMayHaveChanged = true
        savingLocalWork = true
        const saved = await stashTrackedChanges({
          root,
          message: SAVED_LOCAL_WORK,
        })

        if (saved) {
          savedStashes.push(saved)
        }

        stashBefore = undefined
        saveAttempt()
        savingLocalWork = false
        signal?.throwIfAborted()
        mergeTarget = to
        saveAttempt()

        if (backward) {
          await switchBack({
            root,
            from,
            to,
          })

          return
        }

        await rewriteCheckout({
          root,
          args: [
            'merge',
            '--ff-only',
            '--no-overwrite-ignore',
            to,
          ],
        })
      },
    })

    const pulled = mergeTarget ?? from
    await verifyCheckoutCommit({
      root,
      expected: pulled,
    })

    if (pulled === from) {
      if (savedStashes.length) {
        checkoutMayHaveChanged = true
        throw new Error('The previous upgrade stopped before the pull. Restoring saved local work.')
      }

      return ended({
        result: {
          state: 'current',
          steps,
          from,
          to: pulled,
        },
      })
    }

    const layoutDeclaration = await serverFile({
      root,
      commit: pulled,
      file: 'upgrade/artifacts.ts',
      signal,
    })
    const compatible = layoutDeclaration?.split('\n').includes(`export const RUNTIME_LAYOUT = '${RUNTIME_LAYOUT}'`)
    const destination = compatible ? makeStagingNamedAfterProcess({ root }) : undefined
    staging = destination
    const source = destination ? join(
      destination,
      'source',
    ) : root
    const buildEnvironment = destination ? {
      GIT_DIR: await git({
        root,
        args: [
          'rev-parse',
          '--absolute-git-dir',
        ],
        signal,
      }),
      GIT_WORK_TREE: source,
    } : undefined

    await step({
      name: 'install',
      work: async () => {
        if (destination) {
          await prepareSource({
            root,
            staging: destination,
            source,
            commit: pulled,
            signal,
          })
        } else {
          checkoutInstallStarted = true
        }

        await pnpm({
          root: source,
          args: [
            'install',
            '--frozen-lockfile',
          ],
          env: buildEnvironment,
          signal,
        })
      },
    })
    await step({
      name: 'build',
      work: async () => {
        const tag = targetRef && RELEASE_TAG.test(targetRef) ? targetRef.slice('refs/tags/'.length) : undefined
        const artifact = !destination ? {
          installed: false,
          reason: 'The target has no compatible private runtime layout. Installing and building in the checkout.',
        } : channel === 'stable' && !targetRef ? {
          installed: false,
          reason: 'The interrupted upgrade did not record its release ref. Building locally.',
        } : await installPrebuilt({
          root: source,
          commit: pulled,
          channel: tag ? 'stable' : 'canary',
          tag,
          signal,
        })
        reasons.push(artifact.reason)

        if (!artifact.installed) {
          await pnpm({
            root: source,
            args: [
              'run',
              'build',
            ],
            env: buildEnvironment,
            signal,
          })
        }

        if (!destination) {
          finishCheckoutBuild({ root })

          return
        }

        const builtCommit = readBuildVersion({
          out: join(
            source,
            'dist',
          ),
        })?.commit

        if (builtCommit && !pulled.startsWith(builtCommit)) {
          throw new Error('The Othrys folder moved to another commit during the build, so the new version was not installed.')
        }
      },
    })

    if (refreshDesktop && process.platform === 'darwin') {
      try {
        await pnpm({
          root: source,
          args: [
            'run',
            'shell:refresh',
          ],
          signal,
          buildDirectory: destination ? source : undefined,
          env: buildEnvironment,
        })
      } catch (error) {
        signal?.throwIfAborted()
        reasons.push(`Could not refresh the Mac app: ${(error as Error).message}`)
      }
    }

    if (refreshAndroid) {
      try {
        await pnpm({
          root,
          args: [
            'run',
            'shell:refresh-android',
          ],
          signal,
        })
      } catch (error) {
        signal?.throwIfAborted()
        reasons.push(`Could not refresh the Android APK: ${(error as Error).message}`)
      }
    }

    signal?.throwIfAborted()

    const version = (readBuildVersion({
      out: join(
        source,
        'dist',
      ),
    }) ?? await gitVersion({ root }))?.label

    if (destination) {
      renameSync(
        join(
          source,
          'dist',
        ),
        join(
          destination,
          'dist',
        ),
      )
      prepareActivation({
        root,
        commit: pulled,
        staging: destination,
      })
      staging = undefined
    }

    return ended({
      result: {
        state: 'upgraded',
        steps,
        from,
        to: pulled,
        version,
      },
    })
  } catch (error) {
    const failed = steps.at(-1)!.step
    const stopped = signal?.aborted
    let detail = stopped ? undefined : (error as Error).message
    let rolledBack = !cut

    try {
      if (savingLocalWork) {
        throw new Error(
          'Saving tracked changes did not complete. Check the checkout and git stash list.',
          { cause: error },
        )
      }

      if (checkoutMayHaveChanged) {
        await rollback({
          root,
          from,
          mergeTarget,
          stashes: savedStashes,
          reasons,
          checkoutInstallStarted,
          rebuildCheckout: cut || failed === 'build',
        })
        rolledBack = true
      }
    } catch (rollbackError) {
      rolledBack = false
      detail = [
        detail,
        `Going back failed too: ${(rollbackError as Error).message}`,
      ].filter(Boolean).join('\n')
    }

    return ended({
      result: {
        state: stopped ? 'stopped' : 'failed',
        steps,
        from,
        to,
        failed,
        error: detail,
        rolledBack,
      },
    })
  } finally {
    if (staging) {
      rmSync(
        staging,
        {
          recursive: true,
          force: true,
        },
      )
    }
  }
}

async function checkMatchesIncoming({
  root,
  mergeTarget,
  path,
}: {
  root: string
  mergeTarget: string
  path: string
}) {
  const file = lstatSync(
    join(
      root,
      path,
    ),
    { throwIfNoEntry: false },
  )
  const incoming = await unknownOnFailure({
    read: () => git({
      root,
      args: [
        'rev-parse',
        '--verify',
        `${mergeTarget}:${path}`,
      ],
    }),
  })

  if (!file?.isFile() || !incoming) {
    throw new Error(`Could not safely restore the checkout around ${path}.`)
  }

  const actual = await git({
    root,
    args: [
      'hash-object',
      '--',
      path,
    ],
  })

  if (actual !== incoming) {
    throw new Error(`Could not safely restore the checkout around ${path}. It differs from the incoming file.`)
  }
}

async function stashHalfAppliedMerge({
  root,
  mergeTarget,
  reasons,
}: {
  root: string
  mergeTarget: string
  reasons: string[]
}) {
  await checkReplacedDeletions({ root })
  const untrackedMergeFiles = await blockingPaths({
    root,
    to: mergeTarget,
  })

  for (const path of untrackedMergeFiles) {
    await checkMatchesIncoming({
      root,
      mergeTarget,
      path,
    })
  }

  if (untrackedMergeFiles.length) {
    await rewriteCheckout({
      root,
      args: [
        'add',
        '--force',
        '--',
        ...untrackedMergeFiles.map(path => `:(literal)${path}`),
      ],
    })
  }

  const halfWritten = await stashTrackedChanges({
    root,
    message: 'Othrys upgrade half-applied files',
  })

  if (halfWritten) {
    reasons.push(`Saved the half-applied files as ${halfWritten}.`)
  }

  const leftOver = await blockingPaths({
    root,
    to: mergeTarget,
  })

  if (leftOver.length) {
    throw new Error(`These files are still where the update writes:\n${pathList({ paths: leftOver })}`)
  }
}

async function rollback({
  root,
  from,
  mergeTarget,
  stashes,
  reasons,
  checkoutInstallStarted,
  rebuildCheckout,
}: {
  root: string
  from: string
  mergeTarget?: string
  stashes: string[]
  reasons: string[]
  checkoutInstallStarted: boolean
  rebuildCheckout: boolean
}) {
  const head = await git({
    root,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })

  if (head !== from) {
    if (head !== mergeTarget) {
      throw new Error('HEAD changed outside the upgrade. The checkout was left alone.')
    }

    const rollbackBlockers = await blockingPaths({
      root,
      to: from,
    })

    if (rollbackBlockers.length) {
      throw new Error(`Local files block restoration of the previous commit:\n${pathList({ paths: rollbackBlockers })}`)
    }

    await rewriteCheckout({
      root,
      args: [
        'reset',
        '--keep',
        from,
      ],
    })
  } else if (mergeTarget) {
    await stashHalfAppliedMerge({
      root,
      mergeTarget,
      reasons,
    })
  }

  if (checkoutInstallStarted) {
    await pnpm({
      root,
      args: [
        'install',
        '--frozen-lockfile',
      ],
    })

    if (rebuildCheckout && !activeBuildDirectory({ root })) {
      await pnpm({
        root,
        args: [
          'run',
          'build',
        ],
      })
    }
  }

  for (const saved of stashes) {
    await rewriteCheckout({
      root,
      args: [
        'stash',
        'apply',
        '--index',
        saved,
      ],
    })
  }
}

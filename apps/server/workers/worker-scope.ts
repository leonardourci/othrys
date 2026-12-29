import { parseArgs } from 'node:util'
import { inform, withCommandNotices } from '#cli/command-notices.ts'
import { workerScope } from '#cli/command-registry.ts'
import { commandTitan, guard, type Options } from '#cli/cli-support.ts'
import { requestEnv, requestInvocation } from '#cli/request-context.ts'
import { loadTitan } from '#store/store.ts'
import { TASK_OPTIONS } from '#tasks/task-cli.ts'
import { TITAN_OPTIONS } from '#titan/cli.ts'
import { othrysHome } from '#store/storage.ts'
import { canonical } from '#store/paths.ts'
import { SOURCE_OPTIONS } from '#task-sources/cli.ts'
import { LINK_OPTIONS } from '#tasks/delivery/cli.ts'
import { findCard } from '#tasks/push-rules.ts'
import { INBOX_OPTIONS } from '#messages/inbox-cli.ts'
import { workerIdentity } from './worker-identity.ts'
import { REPORT_OPTIONS, isReportVerb, reportTarget } from '#messages/report-cli.ts'

// The task subcommands that name their task one word later, and the options each of them takes.
const NESTED_TASK_COMMANDS = new Map<string, Options>([
  [
    'inbox',
    INBOX_OPTIONS,
  ],
  [
    'source',
    SOURCE_OPTIONS,
  ],
])

const COMMAND_OPTIONS = new Map<string, Options>([
  [
    'notify',
    {
      titan: { type: 'string' },
      id: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
      task: { type: 'string' },
      schedule: { type: 'string' },
      actor: { type: 'string' },
    },
  ],
  [
    'link',
    LINK_OPTIONS,
  ],
  [
    'titan',
    TITAN_OPTIONS,
  ],
  [
    'drawing',
    {
      titan: { type: 'string' },
      task: { type: 'string' },
      page: { type: 'string' },
      actor: { type: 'string' },
      'event-id': { type: 'string' },
    },
  ],
])

const startsWith = ({
  words,
  path,
}: {
  words: string[]
  path: string
}) => path === '' || path.split(' ').every((
  word,
  index,
) => words[index] === word)

const isTaskReport = ({
  name,
  words,
}: {
  name: string
  words: string[]
}) => name === 'task' && isReportVerb({ word: words[0] })

// The command line split the way the command itself splits it, so a flag's value is never taken for a word.
function split({
  name,
  args,
}: {
  name: string
  args: string[]
}) {
  const nested = name === 'task' ? NESTED_TASK_COMMANDS.get(args[0] ?? '') : undefined
  const reportOptions = isTaskReport({
    name,
    words: args,
  }) ? REPORT_OPTIONS : undefined
  const {
    values,
    positionals,
  } = parseArgs({
    args: nested ? args.slice(1) : args,
    options: nested ?? reportOptions ?? COMMAND_OPTIONS.get(name) ?? TASK_OPTIONS,
    allowPositionals: true,
    strict: false,
  })

  return {
    values,
    words: nested ? [
      args[0]!,
      ...positionals,
    ] : positionals,
  }
}

// The task a command line writes to: named one word later for the nested task subcommands, by --task for titan send.
function targetOf({
  name,
  words,
  values,
}: {
  name: string
  words: string[]
  values: Record<string, string | boolean | (string | boolean)[] | undefined>
}): string | undefined {
  if (name === 'titan') {
    return typeof values.task === 'string' ? values.task : undefined
  }

  if (name === 'link' || name === 'reply') {
    return words[0]
  }

  if (name === 'drawing' || name === 'notify') {
    if (typeof values.task === 'string') {
      return values.task
    }

    const actor = typeof values.actor === 'string' ? values.actor : undefined

    return workerIdentity({ actor })?.task
  }

  return NESTED_TASK_COMMANDS.has(words[0] ?? '') ? words[2] : words[1]
}

function requireOwnTask({
  task,
  ref,
  titanId,
  what,
}: {
  task: string
  ref: string | undefined
  titanId: string
  what: string
}): void {
  if (!ref) {
    inform({
      audience: 'agent',
      reason: `${what} has no worker task target`,
      clear: 'Use othrys titan to find the task ID.',
    })

    return
  }

  const card = findCard({
    state: loadTitan({ titanId }).state,
    ref,
  })

  if (card.id !== task) {
    inform({
      audience: 'agent',
      task: card.id,
      reason: `Worker ${task} changed another task`,
      clear: `Read tasks/${card.id}/task.log to inspect the change`,
    })
  }
}

// Refuses a command line a worker may not run. A guardrail against a worker's mistakes, not a sandbox: the worker is whoever
// workerIdentity says it is, and a worker that rewrites its own environment is not stopped.
function checkWorkerScope({
  name,
  args,
}: {
  name: string
  args: string[]
}): void {
  const {
    values,
    words,
  } = split({
    name,
    args,
  })
  const declared = typeof values.actor === 'string' ? values.actor : undefined
  const identity = workerIdentity({ actor: declared })
  const home = requestEnv().OTHRYS_WORKER_HOME
  // A symlinked home and its target are one home.
  const ownHome = home === undefined
    || canonical({ path: home }) === canonical({ path: othrysHome() })

  // A worker starting or stopping a server in a scratch home of its own is not working in the home that started it.
  if (!identity || !ownHome) {
    return
  }

  if (declared !== undefined && identity.task !== undefined && declared !== `worker:${identity.task}`) {
    inform({
      audience: 'agent',
      reason: `Worker ${identity.task} declared actor ${declared}`,
      clear: `Use othrys with --actor worker:${identity.task} to retain the worker identity`,
    })
  }

  if (name === 'hypnos' && (values.decision !== undefined || values.result !== undefined)) {
    return
  }

  const scope = workerScope({ name })
  const command = requestInvocation().name ?? name

  if (scope?.reads?.some(path => startsWith({
    words,
    path,
  }))) {
    return
  }

  if (!scope?.own?.some(path => startsWith({
    words,
    path,
  }))) {
    inform({
      audience: 'agent',
      reason: `${command} is outside the worker’s default commands`,
      clear: 'Use othrys --help for supported actions and the task UI for management.',
    })

    return
  }

  if (name === 'titan' && values.action !== undefined) {
    inform({
      audience: 'agent',
      reason: 'Worker requested a Titan action',
      clear: 'Append a note line to the assigned worker.log for a progress report.',
    })
  }

  if (!identity.task) {
    inform({
      audience: 'agent',
      reason: 'Worker has no recorded task identity',
      clear: 'Use othrys with --actor worker:<task> to record the task identity',
    })

    return
  }

  const reporting = isTaskReport({
    name,
    words,
  })

  requireOwnTask({
    task: identity.task,
    ref: reporting ? reportTarget({ values }) : targetOf({
      name,
      words,
      values,
    }),
    titanId: commandTitan({ titan: typeof values.titan === 'string' ? values.titan : undefined }),
    what: command,
  })
}

type Command = (args: string[]) => unknown

export function workerScoped<T extends Record<string, Command>>({ commands }: { commands: T }): T {
  return Object.fromEntries(Object.entries(commands).map(([
    name,
    run,
  ]) => {
    const check = guard({
      handler: ({ args }) => checkWorkerScope({
        name: name,
        args,
      }),
    })

    return [
      name,
      (args: string[]) => {
        return withCommandNotices({
          run: () => {
            check(args)

            return run(args)
          },
        })
      },
    ]
  })) as T
}

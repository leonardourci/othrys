import { acknowledgeInstruction } from '#messages/inbox-cli.ts'
import { cliArguments } from './arguments.ts'
import type { Writable } from 'node:stream'
import { parse, meta, required, guard, WRITE, COMMON, type Options } from './cli-support.ts'
import { outcome } from '#tasks/delivery/cli.ts'
import { TitanError } from '#store/errors.ts'
import { createCommand } from '#workers/create.ts'
import { sendReply } from '#messages/reply.ts'
import { ownerActor, TITAN_ACTOR } from '#titan/actors.ts'
import { markedText, requireAbout } from '#messages/about.ts'
import { sendWorker, titanSend } from '#messages/send-cli.ts'
import { titanCommandHandler } from '#titan/cli.ts'
import { taskCommand } from '#tasks/task-cli.ts'
import { REPORT_VERBS } from '#messages/report-verbs.ts'
import { setup } from '#setup/cli.ts'
import { connectsAgent } from '#setup/agent-action.ts'
import { exportSettings, restoreSettings } from '#settings/backup.ts'
import { serve } from '#app/server-cli.ts'
import { runner } from '#runner/cli.ts'
import { debug, logs } from '#diagnostics/cli.ts'
import { changelog } from '#changelog/cli.ts'
import { voice } from '#voice/cli.ts'
import { readInput, recordErrorCode, recordExitCode, requestInvocation } from './request-context.ts'
import { home } from './home.ts'
import { installedVersion, shownVersion } from './version.ts'
import { withCommandNotices } from './command-notices.ts'
import { workerScoped } from '#workers/worker-scope.ts'
import { supervisedCommands } from '#routine-helper/commands.ts'
import { agentNotices } from '#titan/titan-session.ts'
import { COMMANDS, definedCommand } from '#cli/commands/index.ts'
import { UsageError } from '#cli/define-command.ts'

const HELP = `usage: othrys <command> [--titan <id>] [--json]

othrys task create --title <title> --brief <instructions> [--project <name|path>] [--base <branch>] [--level <level>] [--behind <task>] [--no-start]
othrys task start <task> --level <level> [--ask <owner words> --message <owner-message-id>]
othrys task ack <task> <instruction> --session <session> --generation <reference>
othrys task hide <task> [--reason <why>]
othrys task unhide <task>
othrys task merge <task> [--url <pull-request>] [--into <branch>]
othrys task project <task> --project <name|path>
othrys task history <task> [--limit <n>] [--before <next>] [--full]
  Lists what happened on a task, newest first, with the transcript of each session.
  Pass the answer's next as --before to read on.
othrys task activity <task> [--about decision,learning,next] [--before <next>]
  Lists what the card's Activity shows, newest first; --about keeps only these kinds.
  Pass the answer's next as --before to read on.
othrys task times <task> [--from <time>] [--to <time>]
othrys task times --from <time> [--to <time>]
  Shows how long a task ran, waited and needed you, why each change came, and its longest
  commands. Without a task it lists what ran in that span on every Titan.
othrys send --text <message> [--task <id> [--to-owner]] [--queue] [--idempotency-key <key>]
othrys send --task <task> [--account <account> [--once]] [--harness <harness>] [--model <model>] [--effort <effort>] [--ask <owner words> --message <owner-message-id>] [--about <kind>] --text <message>
  Moves the worker to what you name and keeps the rest: with --account alone it stays on its
  model and effort. --once allows an account that is not one of the Titan's.
othrys outcome <task> done|cancelled [--note <why>]
othrys outcome <task> --clear
othrys titan
othrys titan inscribe start
  Titans also inscribe and compact between turns at 85% of their reported context window.
  Waiting owner messages go first; an automatic pass failure still compacts.
othrys titan inscribe finish --key <milestone> --through <n>
othrys titan inscribe fail --key <milestone> --error <why>
othrys titan messages [--after <n>]
othrys titan message --id <id> [--before <n>] [--after <n>]
othrys titan chat [--before <n>|--after <n>] [--limit <n>] [--kinds owner,agent,tool,milestone]
  Shows the newest 50 owner and Titan messages by default, including tool notes and milestones.
  If --kinds excludes both owner and agent, --limit counts matching lines instead.
  Use a line number to page in either direction.
othrys titan chat --expand <file@offset+length>
othrys titan processed <record-id>...
othrys titan queue <message> --text <message>|--before <message>|--last|--now
  Edits, moves or sends now a message queued with send --queue; titan cancel <message> removes it.
othrys task queued <task> <message> --text <message>|--before <message>|--last|--now|--remove
  Same for a task's messages sent with send --task <task> --queue; --remove takes one out.
othrys titan agent
othrys titan agent [--harness <harness>] [--account <name>] [--model <model>] [--effort <effort>]
  [--until <ISO time|minutes>] --ask <owner words> --message <owner message>
othrys titan agent --back
  Shows the agent Titan runs on, or changes it from its next turn on; --titan names another Titan.
  An agent needs the owner's exact words and the message that holds them, from any Titan's chat. At --until Titan goes back to
  its earlier agent by itself, and with --back at once.
othrys titan upgrade [--event-id <id>]
othrys titan upgrade --event-id <upgrade id> --now
  upgradeChannel selects stable or canary; stable can return an ahead checkout
  when its commits are published and the release supports the home format.
othrys serve [--port <n>] [--http-socket <absolute path inside the home>]
  With --http-socket, HTTP binds only that Unix socket; --port names the browser proxy's port.
  New private runners bind Unix sockets beside it; existing runner connections keep their address.
othrys runner start --hub <host:port> [--name <runner>]
othrys export --out <file>
othrys restore <file> [--apply]
othrys setup [check|remote|hooks|skills|quota-axi] [--preview]
othrys setup agent <id> <install|sign-in> [--account <name>]
othrys setup agent <id> connect
  Connect checks ACP v1 and adds its account. It does not start a model turn or verify sign-in.
othrys debug health|performance|timeline
othrys debug cpu-profile --out <file> [--seconds <n>]
othrys logs [clean]
othrys changelog [--since <version>] [--agents] [--last-upgrade]
  Prints this build's changes, newest first, by release or by day. --since keeps the
  changes after that release, --agents only the For agents ones, and --last-upgrade
  only those the last upgrade brought.
othrys voice [status|install]
  install downloads the voice program and the speech model, as Download in Settings > Voice
  does, and returns at once; status shows how far it is.
${COMMANDS.map(command => command.usage).join('\n')}
othrys help [command]

To start a worker, pass --level simple, medium, hard or premium (premium with --ask and --message when
the owner asks for it), or choose --harness, --account or --model.
Adjust the choice with --effort or --fast. An account or folder that is not
the Titan's needs --account <name> --once, which applies to that one task.
With neither --project nor --folder, the worker starts in scratch. Attach a
repository or plain folder later with task project <task> --project <name|path>.
Send addresses Titan unless --task names a worker. Add --to-owner to send a task
message that needs the owner's reply; titan cancel <message id> withdraws one.
--queue holds a message for Titan until it has finished everything it is doing,
then sends every queued message together in one turn; a /command goes alone.
--about decision, learning, next or update says what a message is about; the card's Activity
lists each kind. Titan's messages to a worker and a worker's own reports need it.
--file <path|-> reads message text.
Read titan.log in the Titan folder. Read task.log and worker.log
under projects/<project>/tasks/<task>/, projects/ideas/tasks/<task>/ for a task
with no project, or titans/<titan>/ideas/<task>/ for an older one. A task folder
is named <YYYY-MM-DD>-<HHMM>--<uuid>, or by the task id for older tasks, and a
sub-task's folder is inside its parent's subtasks/.
Add --json when a script reads an action receipt or the Titan.
Workers report with task status <done|needs-you|blocked> "<text>" --about <kind>,
task status waiting "<text>" [--until <ISO time|minutes>], task note "<text>" --about <kind>,
task link <url or document path> "<label>" and task reply "<text>" --about <kind>,
which append the line to their worker.log.
Only Titan and the owner set a task's outcome.
Hiding a task takes its card off the board and stops its worker. Unhiding returns
the card and starts nothing; send the task a message to continue its work.
`

const CREATE_OPTIONS: Options = {
  ...COMMON,
  actor: WRITE.actor,
  reason: WRITE.reason,
  details: WRITE.details,
  'event-id': WRITE['event-id'],
  'if-revision': WRITE['if-revision'],
  title: { type: 'string' },
  brief: { type: 'string' },
  project: { type: 'string' },
  base: { type: 'string' },
  ask: { type: 'string' },
  intent: { type: 'string' },
  message: { type: 'string' },
  key: { type: 'string' },
  harness: { type: 'string' },
  account: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  fast: { type: 'string' },
  level: { type: 'string' },
  behind: { type: 'string' },
  folder: { type: 'string' },
  'in-place': { type: 'boolean' },
  once: { type: 'boolean' },
  'no-start': { type: 'boolean' },
}

const ROUTES: Record<string, {
  run({ args }: { args: string[] }): unknown
  actions?: string[]
}> = {
  task: {
    run: taskCommand,
    actions: [
      'start',
      'hide',
      'unhide',
      'merge',
      'project',
      'queued',
      'history',
      'activity',
      'times',
      ...REPORT_VERBS,
    ],
  },
  titan: {
    run: ({ args }) => titanCommandHandler(args),
    actions: [
      'agent',
      'inscribe',
      'messages',
      'message',
      'chat',
      'processed',
      'queue',
      'upgrade',
      'cancel',
    ],
  },
  outcome: { run: ({ args }) => outcome(args) },
  setup: { run: ({ args }) => setup(args) },
  debug: { run: ({ args }) => debug(args) },
  logs: { run: ({ args }) => logs(args) },
  changelog: { run: ({ args }) => changelog(args) },
  voice: { run: ({ args }) => voice(args) },
  export: { run: ({ args }) => exportSettings(args) },
  restore: { run: ({ args }) => restoreSettings(args) },
}

const LOCAL_COMMANDS: Record<string, typeof serve> = {
  serve,
  runner,
}

function localCommandOf({ command }: { command?: string }) {
  const isLocal = command !== undefined && Object.hasOwn(
    LOCAL_COMMANDS,
    command,
  )

  return isLocal ? LOCAL_COMMANDS[command] : undefined
}

export const invocationOf = ({ argv }: { argv: string[] }) => ({
  name: argv.slice(
    0,
    argv[0] === 'task' || argv[0] === 'debug' ? 2 : 1,
  ).join(' '),
})

function runAction<T>({
  name,
  args,
  run,
}: {
  name: string
  args: string[]
  run(): T
}): T {
  const actions = workerScoped({
    commands: agentNotices({
      commands: supervisedCommands({
        commands: {
          [name]: guard({ handler: run }),
        },
      }),
    }),
  })

  return actions[name]!(args)
}

async function execute({ argv }: { argv: string[] }): Promise<unknown> {
  const [
    command,
    ...args
  ] = argv

  const subcommand = cliArguments({ argv }).tokens.find(token => token.kind === 'positional' && token.index > 0)

  if (command === 'task' && subcommand?.kind === 'positional' && subcommand.value === 'create') {
    const {
      values,
      titanId,
    } = parse({
      args: args.filter((
        _,
        index,
      ) => index + 1 !== subcommand.index),
      options: CREATE_OPTIONS,
      positionals: 0,
    })
    required({
      value: values.title as string | undefined,
      what: '--title',
    })
    const output = await runAction({
      name: 'task',
      args,
      run: () => createCommand({
        titanId,
        values,
        positionals: ['create'],
        meta: meta({ values }),
      }),
    })
    const card = output.card as { id: string } | undefined

    return {
      task: card?.id,
      event: output.event,
      launch: output.launch,
      worker: output.worker,
      code: output.code,
      blocker: output.blocker,
      help: output.help,
      notices: output.notices,
    }
  }

  if (command === 'task' && subcommand?.kind === 'positional' && subcommand.value === 'ack') {
    const forwarded = args.filter((
      _,
      index,
    ) => index + 1 !== subcommand.index)

    return runAction({
      name: 'task',
      args: [
        'inbox',
        'ack',
        ...forwarded,
      ],
      run: () => acknowledgeInstruction({ args: forwarded }),
    })
  }

  if (command === 'send') {
    const {
      values,
      titanId,
    } = parse({
      args,
      options: {
        ...COMMON,
        actor: { type: 'string' },
        reason: { type: 'string' },
        task: { type: 'string' },
        harness: { type: 'string' },
        account: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        once: { type: 'boolean' },
        ask: { type: 'string' },
        message: { type: 'string' },
        text: { type: 'string' },
        file: { type: 'string' },
        'idempotency-key': { type: 'string' },
        'to-owner': { type: 'boolean' },
        queue: { type: 'boolean' },
        about: { type: 'string' },
      },
      positionals: 0,
    })

    if ((values.text === undefined) === (values.file === undefined)) {
      throw new TitanError({
        message: 'give either --text or --file',
        code: 'VALIDATION_ERROR',
      })
    }

    const file = values.file as string | undefined
    const text = markedText({
      about: values.about as string | undefined,
      text: file === undefined ? values.text as string : readInput({ file }),
    })
    const m = meta({ values })
    const task = values.task as string | undefined
    const asksAsTitan = m.actor === TITAN_ACTOR || ownerActor({ actor: m.actor })

    const choosesAgent = [
      'harness',
      'account',
      'model',
      'effort',
    ].some(name => values[name] !== undefined)

    if (choosesAgent && (task === undefined || values['to-owner'])) {
      throw new TitanError({
        message: 'worker agent flags need --task and a message to the worker',
        code: 'VALIDATION_ERROR',
      })
    }

    if (values.about !== undefined && (task === undefined || values['to-owner'])) {
      throw new TitanError({
        message: '--about needs --task and a message to the worker',
        code: 'VALIDATION_ERROR',
      })
    }

    if (m.actor === TITAN_ACTOR && task !== undefined && !values['to-owner']) {
      requireAbout({ about: values.about as string | undefined })
    }

    if (values['to-owner']) {
      if (!task || !asksAsTitan) {
        throw new TitanError({
          message: '--to-owner needs a --task and a Titan or owner sender',
          code: 'VALIDATION_ERROR',
        })
      }

      return runAction({
        name: 'titan',
        args: [
          'send',
          ...args,
        ],
        run: () => titanSend({
          titanId,
          values: {
            ...values,
            text,
            'event-id': values['idempotency-key'],
          },
        }),
      })
    }

    if (task !== undefined) {
      return {
        reply: await runAction({
          name: 'reply',
          args: [
            `--titan=${titanId}`,
            ...(values.actor ? [`--actor=${values.actor}`] : []),
            '--',
            task,
          ],
          run: () => choosesAgent || values.queue ? sendWorker({
            titanId,
            task,
            text,
            values,
          }) : sendReply({
            titanId,
            request: {
              card: required({
                value: task,
                what: '--task',
              }),
              text,
              actor: m.actor,
              reason: m.reason,
              id: values['idempotency-key'] as string | undefined,
            },
          }),
        }),
      }
    }

    const output = await runAction({
      name: 'titan',
      args: [
        'send',
        ...args,
      ],
      run: () => titanSend({
        titanId,
        values: {
          ...values,
          text,
          'event-id': values['idempotency-key'],
        },
      }),
    })

    return {
      message: output.message,
      state: output.state,
      delivery: output.delivery,
      notices: output.notices,
    }
  }

  if (command === 'titan' && subcommand?.kind !== 'positional') {
    const { titanId } = parse({
      args,
      options: COMMON,
      positionals: 0,
    })

    return home({ titanId })
  }

  const defined = definedCommand({ name: command })

  if (defined) {
    return runAction({
      name: defined.name,
      args,
      run: () => defined.execute({ args }),
    })
  }

  const action = subcommand?.kind === 'positional' ? subcommand : undefined
  const route = command && Object.hasOwn(
    ROUTES,
    command,
  ) ? ROUTES[command] : undefined
  const allowed = route?.actions === undefined || (action && route.actions.includes(action.value))

  if (!command || !route || !allowed) {
    throw new TitanError({
      message: `unknown command: ${argv.join(' ')}`,
      code: 'VALIDATION_ERROR',
    })
  }

  let handlerArgs = args

  if (command === 'task' && action && action.index !== 1) {
    const remaining = args.filter((
      _,
      index,
    ) => index + 1 !== action.index)
    handlerArgs = [
      action.value,
      ...remaining,
    ]
  }

  return runAction({
    name: command,
    args: handlerArgs,
    run: () => route.run({ args: handlerArgs }),
  })
}

const LISTED_COMMANDS = new Set(HELP.split('\n').filter(line => line.startsWith('othrys '))
  .map(line => line.split(' ')[1]))

function helpText({ name }: { name?: string }): string {
  if (name && !LISTED_COMMANDS.has(name)) {
    throw new UsageError({
      message: `no command named ${name}`,
      fix: `choose one of ${[...LISTED_COMMANDS].join(', ')}, or run othrys --help for every command`,
      example: 'othrys help dispatch',
    })
  }

  return definedCommand({ name })?.help ?? HELP
}

function plain({
  value,
  prefix = '',
}: {
  value: unknown
  prefix?: string
}): string {
  if (value === undefined) {
    return ''
  }

  if (value === null || typeof value !== 'object') {
    return `${prefix}${String(value)}\n`
  }

  if (Array.isArray(value)) {
    return value.map(item => plain({
      value: item,
      prefix: `${prefix}- `,
    })).join('') || `${prefix}none\n`
  }

  return Object.entries(value).filter(([
    ,
    entry,
  ]) => entry !== undefined)
    .map(([
      key,
      entry,
    ]) => {
      if (entry !== null && typeof entry === 'object') {
        return `${prefix}${key}:\n${plain({
          value: entry,
          prefix: `${prefix}  `,
        })}`
      }

      return `${prefix}${key}: ${String(entry)}\n`
    })
    .join('')
}

export async function runCli({
  argv,
  stdout,
  stderr = stdout,
  remote = false,
  beforeCommand,
}: {
  argv: string[]
  stdout: Writable
  stderr?: Writable
  remote?: boolean
  beforeCommand?(): Promise<void>
}): Promise<void> {
  let json = argv.includes('--json')

  try {
    const parsed = cliArguments({ argv })
    json = parsed.json
    requestInvocation().plain = !json
    const args = parsed.argv
    const words = parsed.tokens.flatMap(token => token.kind === 'positional' ? [token.value] : [])
    requestInvocation().name = invocationOf({ argv: words }).name

    if (parsed.version) {
      stdout.write(json ? `${JSON.stringify({ version: installedVersion() })}\n` : `${shownVersion()}\n`)

      return
    }

    if (!args.length || parsed.help) {
      const text = definedCommand({ name: args[0] })?.help ?? HELP
      stdout.write(json ? `${JSON.stringify({ help: text })}\n` : text)

      return
    }

    const command = args[0]

    if (command === 'help') {
      const text = helpText({ name: args[1] })
      stdout.write(json ? `${JSON.stringify({ help: text })}\n` : text)

      return
    }

    const localCommand = localCommandOf({ command })

    const changesSetup = command === 'setup' && words[1] !== 'check' && !connectsAgent({ words })

    if (remote && (changesSetup || localCommand)) {
      throw new TitanError({
        message: `${command} must run in the local CLI`,
        code: 'VALIDATION_ERROR',
      })
    }

    if (remote && command === 'send' && parsed.tokens.some(token => token.kind === 'option' && token.name === 'file' && token.value !== '-')) {
      throw new TitanError({
        message: 'send file contents through stdin with --file -',
        code: 'VALIDATION_ERROR',
      })
    }

    await beforeCommand?.()

    let output = localCommand
      ? await localCommand({
        args: args.slice(1),
        stdout,
        json,
      })
      : await withCommandNotices({ run: () => execute({ argv: args }) })

    const blockedCreate = requestInvocation().name === 'task create' && output && typeof output === 'object' && 'blocker' in output && output.blocker

    const showsHints = definedCommand({ name: command }) !== undefined

    if (!blockedCreate && !showsHints && output && typeof output === 'object' && !Array.isArray(output)) {
      output = Object.fromEntries(Object.entries(output).filter(([key]) => key !== 'help'))
    }

    if (output !== undefined) {
      stdout.write(json ? `${JSON.stringify(output)}\n` : plain({ value: output }))
    }
  } catch (error) {
    const argumentError = error instanceof Error && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS')
    let code = 'UNKNOWN'

    if (error instanceof TitanError) {
      code = error.code
    } else if (argumentError) {
      code = 'VALIDATION_ERROR'
    }

    const message = error instanceof Error ? error.message : String(error)
    const exitCode = code === 'VALIDATION_ERROR' ? 2 : 1
    recordExitCode({ code: exitCode })
    recordErrorCode({ code })

    if (error instanceof UsageError) {
      stderr.write(json ? `${JSON.stringify({
        error: message,
        code,
        fix: error.fix,
        example: error.example,
      })}\n` : `error: ${message}\nfix: ${error.fix}${error.example ? `\nexample: ${error.example}` : ''}\n`)

      return
    }

    const help = error instanceof TitanError ? error.help : []
    const guidance = help.length ? `\n${help.join('\n')}` : ''
    stderr.write(json ? `${JSON.stringify({
      error: message,
      code,
      help: help.length ? help : undefined,
    })}\n` : `${code}: ${message}${guidance}\n`)
  }
}

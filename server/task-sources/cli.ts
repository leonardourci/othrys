import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { COMMON, integer, meta, parse, required, type Options, type Output } from '#core/cli-support.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { steeringClaim } from '#workers/steering.ts'
import { assignmentGeneration, parseAssignmentReference } from '#workers/assignment-reference.ts'
import { armLavish } from './lavish.ts'
import { requestEnv } from '#core/request-context.ts'
import {
  captureResult, commandIdentity, handleResult, invalidSource, registerSource,
  SOURCE_MAX_BYTES, SOURCE_TIMEOUT_MS, sourceById, sourceTask,
} from './sources.ts'

const LAVISH_OPTIONS: Options = {
  ...COMMON,
  session: { type: 'string' },
  generation: { type: 'string' },
  page: { type: 'string' },
  after: { type: 'string' },
  sequence: { type: 'string' },
  'agent-reply-file': { type: 'string' },
}

export const SOURCE_OPTIONS: Options = {
  ...LAVISH_OPTIONS,
  actor: { type: 'string' },
  executable: { type: 'string' },
  argv: { type: 'string' },
  cwd: { type: 'string' },
  'timeout-ms': { type: 'string' },
  'max-bytes': { type: 'string' },
  'max-runs': { type: 'string' },
  restart: { type: 'string' },
  expires: { type: 'string' },
  all: { type: 'boolean' },
}

function lavishExecutable(): string {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const executable = join(
      directory,
      'lavish-axi',
    )

    try {
      accessSync(
        executable,
        constants.X_OK,
      )

      if (statSync(executable).isFile()) {
        return executable
      }
    } catch {
      continue
    }
  }

  invalidSource({ message: 'lavish-axi is not available on the Othrys server PATH; use foreground or static review' })
}

export async function sourceCommand({
  args,
  publicLavish = false,
}: {
  args: string[]
  publicLavish?: boolean
}): Promise<Output> {
  const {
    values,
    positionals,
    titanId,
  } = parse({
    args,
    positionals: 4,
    options: publicLavish ? LAVISH_OPTIONS : SOURCE_OPTIONS,
  })
  const [
    requested,
    ref,
    id,
  ] = positionals
  const task = required({
    value: ref,
    what: 'task',
  })
  const actor = meta({ values })
  const worker = requestEnv().OTHRYS_STEERING_WORKER

  if (publicLavish && ![
    'lavish',
    'lavish-handled',
    'lavish-stop',
  ].includes(requested ?? '')) {
    invalidSource({ message: 'Use task source lavish|lavish-handled|lavish-stop for Lavish reviews' })
  }

  const action = publicLavish ? requested?.replace(
    /^lavish-/,
    '',
  ) : requested

  if (publicLavish) {
    const allowed = action === 'lavish' ? Object.keys(LAVISH_OPTIONS)
      : action === 'handled' ? [
        'titan',
        'session',
        'generation',
      ] : ['titan']

    if (positionals.length !== (action === 'handled' ? 4 : 3) || Object.keys(values).some(key => !allowed.includes(key)) || Object.values(values).includes('')) {
      invalidSource({ message: 'Use othrys --help for the Lavish review action arguments' })
    }

    if (action === 'lavish') {
      const page = String(values.page ?? '')
      const reply = values['agent-reply-file'] as string | undefined

      if (!isAbsolute(page) || ![
        '.html',
        '.htm',
      ].includes(extname(page).toLowerCase())) {
        invalidSource({ message: 'Use an absolute HTML page for Lavish review' })
      }

      if (reply !== undefined && (!values.after || !isAbsolute(reply) || !statSync(
        reply,
        { throwIfNoEntry: false },
      )?.isFile())) {
        invalidSource({ message: 'A reply needs --after and an absolute existing reply file' })
      }
    }
  }

  const claimGeneration = () => {
    const encoded = required({
      value: values.generation as string | undefined,
      what: '--generation',
    })

    return publicLavish
      ? assignmentGeneration({
        titanId,
        assignment: parseAssignmentReference({ encoded }),
      })
      : integer({
        value: encoded,
        flag: '--generation',
      })!
  }

  if (action === 'list' || action === 'read') {
    const state = loadTitan({ titanId }).state
    const card = sourceTask({
      writer: { state },
      ref: task,
      meta: actor,
      worker,
    })
    const sources = card.externalSources ?? []

    if (action === 'list') {
      return {
        task: card.id,
        sources: sources.length ? sources : 'none: no external sources',
      }
    }

    const source = sourceById({
      card,
      id: required({
        value: id,
        what: 'source id',
      }),
    })
    const results = values.all ? source.results : source.results.filter(result => !result.handled)

    const claim = steeringClaim({ card })

    return {
      task: card.id,
      source: source.id,
      state: source.state,
      lavish: source.lavish ?? 'none: generic source',
      claim: claim ?? 'none: no worker',
      results: results.length ? results : 'none: no unread results',
    }
  }

  if (![
    'register',
    'handled',
    'stop',
    'lavish',
  ].includes(action ?? '')) {
    invalidSource({
      message: 'Use task source register|lavish|list|read|handled|stop',
    })
  }

  const sourceId = required({
    value: id,
    what: 'source id',
  })

  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      let listener: string | undefined

      if (publicLavish) {
        const card = sourceTask({
          writer,
          ref: task,
          meta: actor,
          worker,
        })

        if (actor.actor !== `worker:${card.id}` || card.agent?.host !== 'othrys' || !worker) {
          invalidSource({ message: 'Lavish review actions require the assigned hosted worker' })
        }

        if (action !== 'lavish' && !sourceById({
          card,
          id: sourceId,
        }).lavish) {
          invalidSource({ message: 'Choose a Lavish review round on this task' })
        }

        if (action === 'lavish') {
          listener = `Othrys:${createHash('sha256').update(JSON.stringify([
            titanId,
            card.id,
            sourceId,
          ]))
            .digest('hex')}`
        }
      }

      if (action === 'lavish') {
        let claim

        if (values.session || values.generation) {
          claim = {
            session: required({
              value: values.session as string | undefined,
              what: '--session',
            }),
            generation: claimGeneration(),
          }
        }

        return {
          source: armLavish({
            writer,
            ref: task,
            id: sourceId,
            page: required({
              value: values.page as string | undefined,
              what: '--page',
            }),
            executable: publicLavish ? lavishExecutable() : required({
              value: values.executable as string | undefined,
              what: '--executable',
            }),
            listener,
            replyFile: values['agent-reply-file'] as string | undefined,
            after: values.after as string | undefined,
            sequence: integer({
              value: values.sequence,
              flag: '--sequence',
            }),
            claim,
            meta: actor,
            worker,
          }),
          ...(listener ? { listener } : {}),
          next: listener
            ? `Registration saved. Read task.log and confirm listener ${listener} for the page in lavish-axi before reporting listening.`
            : 'Registration saved. Read task source list/read to confirm reply acceptance and a running listener before reporting listening.',
        }
      }

      if (action === 'handled') {
        return {
          result: handleResult({
            writer,
            ref: task,
            id: sourceId,
            sequence: integer({
              value: positionals[3],
              flag: 'sequence',
            }) ?? 0,
            claim: {
              session: required({
                value: values.session as string | undefined,
                what: '--session',
              }),
              generation: claimGeneration(),
            },
            meta: actor,
            worker,
          }),
        }
      }

      if (action === 'stop') {
        const card = sourceTask({
          writer,
          ref: task,
          meta: actor,
          worker,
        })
        const source = sourceById({
          card,
          id: sourceId,
        })

        if (source.state === 'registered' || source.state === 'running') {
          captureResult({
            writer,
            card,
            source,
            run: source.run?.id ?? source.registration,
            outcome: 'stopped',
            detail: 'Stopped explicitly; unread results remain owed',
            meta: actor,
          })
        }

        return {
          source: sourceById({
            card: writer.state.cards[card.id]!,
            id: sourceId,
          }),
        }
      }

      let argv: unknown

      try {
        argv = JSON.parse(required({
          value: values.argv as string | undefined,
          what: '--argv JSON',
        }))
      } catch {
        invalidSource({ message: '--argv must be a JSON array of strings' })
      }

      const restart = values.restart ?? 'never'

      if (restart !== 'never' && restart !== 'on-failure') {
        invalidSource({ message: '--restart takes never or on-failure' })
      }

      return {
        source: registerSource({
          writer,
          ref: task,
          id: sourceId,
          command: commandIdentity({
            executable: required({
              value: values.executable as string | undefined,
              what: '--executable',
            }),
            argv,
            cwd: required({
              value: values.cwd as string | undefined,
              what: '--cwd',
            }),
          }),
          timeoutMs: integer({
            value: values['timeout-ms'],
            flag: '--timeout-ms',
          }) ?? SOURCE_TIMEOUT_MS,
          maxBytes: integer({
            value: values['max-bytes'],
            flag: '--max-bytes',
          }) ?? SOURCE_MAX_BYTES,
          expiresAt: values.expires as string | undefined,
          restart,
          maxRuns: integer({
            value: values['max-runs'],
            flag: '--max-runs',
          }) ?? 1,
          meta: actor,
          worker,
        }),
      }
    },
  })
}

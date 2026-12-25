import { defineCommand, UsageError } from '#cli/define-command.ts'
import { integer, meta } from '#core/cli-support.ts'
import { requestEnv } from '#core/request-context.ts'
import { addMachine, findMachines, installOn, installProgram, machineHistory, ranOnMachine, readMachines, removeProgram, renameMachine } from '#machines/machines.service.ts'
import { RANGE_MS } from '#machines/model.ts'
import { timeOf } from '#tasks/times.ts'

const DEFAULT_POINTS = 24
const MOST_POINTS = 2_000
const USER_NAME = /^[a-z_][\w.-]*$/i

const pointsOf = ({ points }: { points?: string }) => integer({
  value: points,
  flag: '--points',
}) ?? DEFAULT_POINTS

const UNIT_MS: Record<string, number> = {
  h: RANGE_MS.hour,
  d: RANGE_MS.day,
}

function lengthOf({ last }: { last: string }): number | undefined {
  const [
    , count,
    unit,
  ] = /^(\d+)([hd])$/.exec(last) ?? []

  return unit === undefined ? undefined : Number(count) * UNIT_MS[unit]!
}

export const machinesCommand = defineCommand({
  name: 'machines',
  summary: 'Shows how each machine is doing: heat, cores in use, memory and disk, as othrys-vitals reads them there.',
  example: 'othrys machines',
  flags: {
    address: {
      type: 'string',
      description: 'Only the machine at this address, as othrys machines prints it.',
    },
    from: {
      type: 'string',
      placeholder: '<time>',
      description: 'Its readings since this time instead of now, such as 2026-12-24T15:00:00Z; needs --address.',
    },
    to: {
      type: 'string',
      placeholder: '<time>',
      description: 'Where the readings end; now when left out.',
    },
    last: {
      type: 'string',
      placeholder: '<time>',
      description: 'Beside each machine its readings of the last time before --to, such as 1h or 30d.',
    },
    points: {
      type: 'string',
      placeholder: '<n>',
      description: `At most this many readings, each the average and the highest of its part of the time; ${DEFAULT_POINTS} when left out, ${MOST_POINTS} at most.`,
    },
    ran: {
      type: 'boolean',
      description: 'What ran there in that time instead of its readings: one row for each task, the longest first. Then --points leaves out pauses shorter than one such part of the time.',
    },
    rows: {
      type: 'string',
      placeholder: '<n>',
      description: 'With --ran: only the longest rows; the answer still counts them all.',
    },
    find: {
      type: 'boolean',
      description: 'List your machines on Tailscale instead and whether othrys-vitals answers there.',
    },
  },
  check: ({ input }) => {
    if (input.from !== undefined && input.address === undefined) {
      throw new UsageError({
        message: '--from needs --address',
        fix: 'add --address with an address that othrys machines prints',
        example: 'othrys machines --address http://127.0.0.1:4748 --from 2026-12-24T15:00:00Z',
      })
    }

    if (input.last !== undefined && !lengthOf({ last: input.last })) {
      throw new UsageError({
        message: `--last ${input.last} is not a length of time`,
        fix: 'write a number with h or d, such as 1h or 30d',
      })
    }

    const givesReadingsOfLastTime = input.last !== undefined
    const givesSpan = input.to !== undefined || input.points !== undefined
    const needsFrom = input.ran || (!givesReadingsOfLastTime && givesSpan)

    if (input.from === undefined && needsFrom) {
      throw new UsageError({
        message: '--to, --points and --ran need --from',
        fix: 'add --from with the time the readings begin',
      })
    }

    const points = pointsOf(input)

    if (points < 1 || points > MOST_POINTS) {
      throw new UsageError({
        message: `--points ${points} is out of range`,
        fix: `use 1 to ${MOST_POINTS}`,
      })
    }
  },
  run: async ({ input }) => {
    if (input.find) {
      return findMachines()
    }

    if (input.address !== undefined && input.from !== undefined && input.ran) {
      return {
        ...await ranOnMachine({
          address: input.address,
          from: timeOf({
            value: input.from,
            flag: '--from',
          })!,
          to: timeOf({
            value: input.to ?? new Date().toISOString(),
            flag: '--to',
          })!,
          parts: input.points === undefined ? undefined : pointsOf(input),
          most: integer({
            value: input.rows,
            flag: '--rows',
          }),
        }),
      }
    }

    if (input.address !== undefined && input.from !== undefined) {
      return {
        history: await machineHistory({
          address: input.address,
          from: input.from,
          to: input.to,
          points: pointsOf(input),
        }),
      }
    }

    return {
      machines: await readMachines({
        address: input.address,
        recent: input.last === undefined ? undefined : {
          ms: lengthOf({ last: input.last })!,
          to: timeOf({
            value: input.to ?? new Date().toISOString(),
            flag: '--to',
          })!,
          points: pointsOf(input),
        },
      }),
    }
  },
  hints: () => ['A machine without a reading does not answer; `othrys machine --address <address> --add` adds another one'],
})

export const machineCommand = defineCommand({
  name: 'machine',
  summary: 'Adds another machine to Othrys, names one, or installs othrys-vitals on this one or on another of yours.',
  example: 'othrys machine --address 192.168.0.20:4748 --add',
  flags: {
    address: {
      type: 'string',
      description: 'Where othrys-vitals answers, such as homelab.tail1234.ts.net or 192.168.0.20:4748; --add and --name need it, --install takes it.',
    },
    add: {
      type: 'boolean',
      description: 'Add this machine; othrys-vitals must answer there.',
    },
    name: {
      type: 'string',
      description: 'The name to show for it, kept by othrys-vitals on that machine; an empty one goes back to its own.',
    },
    install: {
      type: 'boolean',
      description: 'Install othrys-vitals on this machine, or start it again. It then starts at every login. With --address, install it over ssh on that computer of yours, as othrys machines --find prints it, and add it; one that lets nobody in answers with the line to paste there.',
    },
    user: {
      type: 'string',
      description: 'With --install --address: the user name on that computer, when it is not the one here.',
    },
    uninstall: {
      type: 'boolean',
      description: 'Stop othrys-vitals on this machine and take it away. Its history and the machine’s name stay.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable ID for retrying this action.',
    },
  },
  check: ({ input }) => {
    const steps = [
      input.add,
      input.name !== undefined,
      input.install,
      input.uninstall,
    ].filter(Boolean)

    if (steps.length !== 1) {
      throw new UsageError({
        message: steps.length ? 'one step at a time' : 'nothing to do',
        fix: 'use one of --add, --name, --install and --uninstall',
      })
    }

    const overSsh = input.install && input.address !== undefined

    if (input.user !== undefined && !(overSsh && USER_NAME.test(input.user))) {
      throw new UsageError({
        message: '--user is a user name for --install with --address',
        fix: 'use letters, digits, dots, dashes and underscores, beginning with a letter',
      })
    }

    if ((input.add || input.name !== undefined) && input.address === undefined) {
      throw new UsageError({
        message: 'missing --address',
        fix: 'add --address with where othrys-vitals answers',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    const by = meta({
      values: {
        ...input,
        actor: input.actor ?? requestEnv().OTHRYS_ACTOR,
      },
    })

    if (input.install && input.address !== undefined) {
      return installOn({
        address: input.address,
        user: input.user,
        titanId,
        meta: by,
      })
    }

    if (input.install) {
      await installProgram()

      return { installed: true }
    }

    if (input.uninstall) {
      await removeProgram()

      return { installed: false }
    }

    const address = input.address!

    if (input.name !== undefined) {
      return renameMachine({
        address,
        name: input.name,
      })
    }

    return addMachine({
      text: address,
      titanId,
      meta: by,
    })
  },
})

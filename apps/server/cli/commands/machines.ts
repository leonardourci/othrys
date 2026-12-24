import { defineCommand, UsageError } from '#cli/define-command.ts'
import { integer, meta } from '#core/cli-support.ts'
import { requestEnv } from '#core/request-context.ts'
import { addMachine, findMachines, machineHistory, readMachines, renameMachine } from '#machines/machines.service.ts'

const DEFAULT_POINTS = 24
const MOST_POINTS = 2_000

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
    points: {
      type: 'string',
      placeholder: '<n>',
      description: `At most this many readings, each the average and the highest of its part of the time; ${DEFAULT_POINTS} when left out, ${MOST_POINTS} at most.`,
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

    if (input.from === undefined && (input.to !== undefined || input.points !== undefined)) {
      throw new UsageError({
        message: '--to and --points need --from',
        fix: 'add --from with the time the readings begin',
      })
    }

    const points = integer({
      value: input.points,
      flag: '--points',
    }) ?? DEFAULT_POINTS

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

    if (input.address !== undefined && input.from !== undefined) {
      return {
        history: await machineHistory({
          address: input.address,
          from: input.from,
          to: input.to,
          points: integer({
            value: input.points,
            flag: '--points',
          }) ?? DEFAULT_POINTS,
        }),
      }
    }

    return { machines: await readMachines({ address: input.address }) }
  },
  hints: () => ['A machine without a reading does not answer; `othrys machine --address <address> --add` adds another one'],
})

export const machineCommand = defineCommand({
  name: 'machine',
  summary: 'Adds another machine to Othrys, or names one.',
  example: 'othrys machine --address 192.168.0.20:4748 --add',
  flags: {
    address: {
      type: 'string',
      required: true,
      description: 'Where othrys-vitals answers, such as homelab.tail1234.ts.net or 192.168.0.20:4748.',
    },
    add: {
      type: 'boolean',
      description: 'Add this machine; othrys-vitals must answer there.',
    },
    name: {
      type: 'string',
      description: 'The name to show for it, kept by othrys-vitals on that machine; an empty one goes back to its own.',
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
    const adds = input.add === true
    const names = input.name !== undefined

    if (adds === names) {
      throw new UsageError({
        message: adds ? '--add and --name are two steps' : 'nothing to do',
        fix: 'use either --add or --name',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    if (input.name !== undefined) {
      return renameMachine({
        address: input.address,
        name: input.name,
      })
    }

    return addMachine({
      text: input.address,
      titanId,
      meta: meta({
        values: {
          ...input,
          actor: input.actor ?? requestEnv().OTHRYS_ACTOR,
        },
      }),
    })
  },
})

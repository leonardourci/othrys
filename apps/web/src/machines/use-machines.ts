import { useCallback, useEffect, useRef, useState } from 'react'
import { CHART_POINTS, DEFAULT_MACHINES, machinesIn, type Machine, type MachineHistory } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { minuteNow } from './newest-minute.ts'
import { rangeOf, RANGES, type RangeId } from './ranges.ts'

const READ_EVERY_MS = 10_000
const READ_AGAIN_MS = 1_000

export interface ShownMachine extends Omit<Machine, 'history'> {
  state: 'asking' | 'answers' | 'away'
  charts: Partial<Record<string, MachineHistory>>
  watchedSince?: number | null
}

type Answer = Pick<ShownMachine, 'program' | 'asking' | 'reading' | 'state' | 'charts' | 'watchedSince'>

export const chartIn = ({
  machine,
  range,
}: {
  machine: ShownMachine
  range: RangeId
}): MachineHistory | undefined => machine.charts[rangeOf({ id: range }).last]

const NO_ANSWER: Answer = {
  asking: true,
  state: 'asking',
  charts: {},
}

export const openedMachine = ({
  machines,
  opened,
}: {
  machines: ShownMachine[]
  opened?: string
}) => machines.find(({
  address,
  reach,
}) => address === opened || reach === opened)

function stateOf({ machine }: { machine: Machine }): ShownMachine['state'] {
  if (machine.reading) {
    return 'answers'
  }

  return machine.asking ? 'asking' : 'away'
}

const watchedSinceOf = ({ history: { since } }: { history: MachineHistory }) =>
  since === null ? null : Date.parse(since)

function newerAnswer({
  old,
  machine,
  range,
}: {
  old: Answer
  machine: Machine
  range: RangeId
}): Answer {
  const {
    program,
    asking,
    reading,
    history,
  } = machine
  const last = program?.installed === false ? undefined : old.reading

  return {
    program,
    asking,
    reading: reading ?? last,
    state: stateOf({ machine }),
    charts: history ? {
      ...old.charts,
      [rangeOf({ id: range }).last]: history,
    } : old.charts,
    watchedSince: history ? watchedSinceOf({ history }) : old.watchedSince,
  }
}

export interface Machines {
  machines: ShownMachine[]
  read({ range }: { range: RangeId }): Promise<void>
}

export function useMachines({ command }: { command: Command }): Machines {
  const settings = useSharedSettings()?.machines ?? DEFAULT_MACHINES
  const [
    answers,
    setAnswers,
  ] = useState<ReadonlyMap<string, Answer>>(new Map())

  const read = useCallback(
    async ({ range }: { range: RangeId }) => {
      const { machines } = await command({
        name: 'machines',
        args: [
          '--last',
          rangeOf({ id: range }).last,
          '--to',
          new Date(minuteNow()).toISOString(),
          '--points',
          String(CHART_POINTS.list),
        ],
      }) as unknown as { machines: Machine[] }
      setAnswers(old => new Map(machines.map(machine => [
        machine.address,
        newerAnswer({
          old: old.get(machine.address) ?? NO_ANSWER,
          machine,
          range,
        }),
      ])))
    },
    [command],
  )

  return {
    machines: machinesIn({ settings }).map(machine => ({
      ...machine,
      ...answers.get(machine.address) ?? NO_ANSWER,
    })),
    read,
  }
}

export function useReadingMachines({
  machines: {
    machines,
    read,
  },
  range,
  active,
}: {
  machines: Machines
  range: RangeId
  active: boolean
}): void {
  const addresses = machines.map(machine => machine.address).join('\n')
  const incomplete = machines.some(({ asking }) => asking)
  const readAhead = useRef(new Set<RangeId>())
  const unread = incomplete ? undefined : RANGES.find(({ value }) => !readAhead.current.has(value)
    && machines.some(machine => machine.state === 'answers' && !chartIn({
      machine,
      range: value,
    })))?.value

  useEffect(
    () => {
      if (!active) {
        return
      }

      const readAll = () => void read({ range }).catch(() => undefined)

      readAll()
      const timer = setInterval(
        readAll,
        incomplete ? READ_AGAIN_MS : READ_EVERY_MS,
      )

      return () => clearInterval(timer)
    },
    [
      active,
      addresses,
      incomplete,
      range,
      read,
    ],
  )

  useEffect(
    () => {
      if (active && unread !== undefined) {
        readAhead.current.add(unread)
        void read({ range: unread }).catch(() => undefined)
      }
    },
    [
      active,
      read,
      unread,
    ],
  )
}

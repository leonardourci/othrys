import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_MACHINES, machinesIn, type Machine } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'

const READ_EVERY_MS = 10_000

export interface ShownMachine extends Machine {
  state: 'asking' | 'answers' | 'away'
  // Null while the program has not finished its first minute.
  watchedSince?: number | null
}

export type NoteWatched = ({
  address,
  since,
}: {
  address: string
  since: number | null
}) => void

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

export interface Machines {
  machines: ShownMachine[]
  read({ address }: { address: string }): Promise<void>
  noteWatched: NoteWatched
}

export function useMachines({
  command,
  active,
}: {
  command: Command
  active: boolean
}): Machines {
  const settings = useSharedSettings()?.machines ?? DEFAULT_MACHINES
  const known = machinesIn({ settings })
  const addresses = known.map(machine => machine.address).join('\n')
  const [
    answers,
    setAnswers,
  ] = useState<ReadonlyMap<string, Pick<ShownMachine, 'program' | 'reading' | 'state'>>>(new Map())

  const [
    watched,
    setWatched,
  ] = useState<ReadonlyMap<string, number | null>>(new Map())

  const noteWatched = useCallback<NoteWatched>(
    ({
      address,
      since,
    }) => setWatched(old => old.get(address) === since ? old : new Map(old).set(
      address,
      since,
    )),
    [],
  )

  const read = useCallback(
    async ({ address }: { address: string }) => {
      const keep = ({ answer }: { answer?: Machine }) => setAnswers(old => {
        const reading = answer?.reading
        const removed = answer?.program?.installed === false
        const last = removed ? undefined : old.get(address)?.reading
        const program = answer ? answer.program : old.get(address)?.program

        return new Map(old).set(
          address,
          {
            reading: reading ?? last,
            program,
            state: reading ? 'answers' : 'away',
          },
        )
      })

      try {
        const { machines } = await command({
          name: 'machines',
          args: [
            '--address',
            address,
          ],
        }) as unknown as { machines: Machine[] }
        keep({ answer: machines[0] })
      } catch {
        keep({})
      }
    },
    [command],
  )

  useEffect(
    () => {
      if (!active) {
        return
      }

      const readAll = () => {
        for (const address of addresses.split('\n')) {
          void read({ address })
        }
      }

      readAll()
      const timer = setInterval(
        readAll,
        READ_EVERY_MS,
      )

      return () => clearInterval(timer)
    },
    [
      active,
      addresses,
      read,
    ],
  )

  return {
    machines: known.map(machine => ({
      ...machine,
      state: 'asking',
      ...answers.get(machine.address),
      watchedSince: watched.get(machine.address),
    })),
    read,
    noteWatched,
  }
}

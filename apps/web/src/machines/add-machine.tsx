import { useEffect, useState } from 'react'
import type { FoundMachine } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { failureText } from '#web-accounts/account-row.tsx'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { Form } from '#web-shared/ui/form.tsx'
import { systemText } from './readings.ts'

const LOOK_EVERY_MS = 10_000

interface Found {
  tailscale: 'running' | 'missing' | 'unknown' | 'not-running'
  found: FoundMachine[]
}

const NOTHING_FOUND: Record<Found['tailscale'], string> = {
  running: 'No other computer of yours is on Tailscale.',
  missing: 'Tailscale is not installed on this machine.',
  'not-running': 'Tailscale is not running on this machine.',
  unknown: 'Tailscale does not say which machines are yours.',
}

function vitalsText({ machine }: { machine: FoundMachine }): string {
  if (!machine.online) {
    return 'off or asleep'
  }

  return machine.reading ? 'othrys-vitals is running' : 'othrys-vitals isn’t there yet'
}

function FoundRow({
  machine,
  add,
}: {
  machine: FoundMachine
  add({ address }: { address: string }): void
}) {
  return (
    <li className="flex min-h-10.5 items-center justify-between gap-2.5 border-b border-subtle last:border-b-0">
      <span className="min-w-0">
        <b>{machine.name}</b>
        {' '}
        <span className="text-meta text-muted">{machine.reading?.system ? systemText({ system: machine.reading.system }) : machine.system} · {vitalsText({ machine })}</span>
      </span>
      {machine.added && <span className="text-meta text-muted">Added</span>}
      {!machine.added && machine.reading && <Button variant="primary" aria-label={`Add ${machine.name}`} onClick={() => add({ address: machine.address })}>Add</Button>}
    </li>
  )
}

export function AddMachine({ command }: { command: Command }) {
  const [
    looked,
    setLooked,
  ] = useState<Found>()
  const [
    address,
    setAddress,
  ] = useState('')
  const [
    problem,
    setProblem,
  ] = useState('')

  useEffect(
    () => {
      let open = true

      const look = () => command({
        name: 'machines',
        args: ['--find'],
      }).then(
        receipt => {
          if (open) {
            setLooked(receipt as unknown as Found)
          }
        },
        (error: unknown) => {
          if (open) {
            setProblem(failureText({ error }))
          }
        },
      )

      void look()
      const timer = setInterval(
        () => void look(),
        LOOK_EVERY_MS,
      )

      return () => {
        open = false
        clearInterval(timer)
      }
    },
    [command],
  )

  const add = async ({ address: added }: { address: string }) => {
    setProblem('')

    try {
      await command({
        name: 'machine',
        args: [
          '--add',
          '--address',
          added,
        ],
      })
      setLooked(old => old && {
        ...old,
        found: old.found.map(machine => machine.address === added ? {
          ...machine,
          added: true,
        } : machine),
      })
      setAddress(typed => typed === added ? '' : typed)
    } catch (error) {
      setProblem(failureText({ error }))
    }
  }

  return (
    <section className="add-machine my-1.5 rounded-lg border border-line px-3 py-2.5" aria-label="Add a machine">
      <h4 className="eyebrow">On your Tailscale</h4>
      {looked?.found.length ? (
        <ul>
          {looked.found.map(machine => (
            <FoundRow key={machine.address} machine={machine} add={add} />
          ))}
        </ul>
      ) : <p className="py-2 text-meta text-muted">{looked ? NOTHING_FOUND[looked.tailscale] : 'Looking for your machines…'}</p>}
      <h4 className="eyebrow mt-3">Somewhere else</h4>
      <Form className="mt-1.5" error={problem} submit={() => void add({ address })}>
        <Input
          className="w-full"
          aria-label="Address of a machine"
          placeholder="Address, such as 192.168.0.20:4748, then Enter"
          value={address}
          required
          onChange={event => setAddress(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
        />
      </Form>
    </section>
  )
}

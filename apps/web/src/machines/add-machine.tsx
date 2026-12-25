import { useCallback, useEffect, useState } from 'react'
import type { FoundMachine } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { failureText } from '#web-accounts/account-row.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { LineForm } from '#web-shared/ui/line-form.tsx'
import { systemText } from './readings.ts'
import { RemoteInstall } from './remote-install.tsx'

const LOOK_EVERY_MS = 10_000
const LOOK_WHILE_INSTALLING_MS = 1_000
const JUST_ASKED: FoundMachine['install'] = { step: 'copy' }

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

function aboutText({
  system,
  online,
  reading,
}: FoundMachine): string {
  if (!online) {
    return `${system} · off or asleep`
  }

  return reading ? `${systemText({ system: reading.system ?? system })} · othrys-vitals is running` : system
}

type Install = ({
  address,
  user,
}: {
  address: string
  user?: string
}) => Promise<void>

function RowAction({
  machine: {
    name,
    address,
    online,
    added,
    reading,
    install: installing,
  },
  add,
  install,
}: {
  machine: FoundMachine
  add({ address }: { address: string }): void
  install: Install
}) {
  if (added) {
    return <span className="text-meta text-muted">Added</span>
  }

  if (reading) {
    return <Button variant="primary" aria-label={`Add ${name}`} onClick={() => add({ address })}>Add</Button>
  }

  if (!online) {
    return null
  }

  const running = installing?.step !== undefined

  return (
    <Button
      variant={installing ? undefined : 'primary'}
      aria-label={`Install othrys-vitals on ${name}`}
      disabled={running}
      onClick={() => void install({ address })}
    >{running ? 'Installing…' : 'Install'}
    </Button>
  )
}

function FoundRow({
  machine,
  add,
  install,
}: {
  machine: FoundMachine
  add({ address }: { address: string }): void
  install: Install
}) {
  return (
    <li className="border-b border-subtle last:border-b-0">
      <div className="flex min-h-10.5 items-center justify-between gap-2.5">
        <span className="min-w-0">
          <b>{machine.name}</b>
          {' '}
          <span className="text-meta text-muted">{aboutText(machine)}</span>
        </span>
        <RowAction machine={machine} add={add} install={install} />
      </div>
      <RemoteInstall
        machine={machine}
        installAs={({ user }) => void install({
          address: machine.address,
          user,
        })}
      />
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

  const [
    asked,
    setAsked,
  ] = useState<readonly string[]>([])
  const found = looked?.found.map(machine => asked.includes(machine.address) ? {
    ...machine,
    install: machine.install?.step ? machine.install : JUST_ASKED,
  } : machine) ?? []
  const installing = found.some(machine => machine.install?.step)

  const look = useCallback(
    async () => {
      try {
        setLooked(await command({
          name: 'machines',
          args: ['--find'],
        }) as unknown as Found)
      } catch (error) {
        setProblem(failureText({ error }))
      }
    },
    [command],
  )

  useEffect(
    () => {
      void look()
      const timer = setInterval(
        () => void look(),
        installing ? LOOK_WHILE_INSTALLING_MS : LOOK_EVERY_MS,
      )

      return () => clearInterval(timer)
    },
    [
      installing,
      look,
    ],
  )

  const showOne = ({
    address: shown,
    change,
  }: {
    address: string
    change: Partial<FoundMachine>
  }) => setLooked(old => old && {
    ...old,
    found: old.found.map(machine => machine.address === shown ? {
      ...machine,
      ...change,
    } : machine),
  })

  const install: Install = async ({
    address: chosen,
    user,
  }) => {
    setAsked(old => [
      ...old,
      chosen,
    ])

    try {
      await command({
        name: 'machine',
        args: [
          '--install',
          '--address',
          chosen,
          ...(user ? [
            '--user',
            user,
          ] : []),
        ],
      })
      await look()
    } catch (error) {
      showOne({
        address: chosen,
        change: { install: { problem: failureText({ error }) } },
      })
    } finally {
      setAsked(old => old.filter(waiting => waiting !== chosen))
    }
  }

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
      showOne({
        address: added,
        change: { added: true },
      })
      setAddress(typed => typed === added ? '' : typed)
    } catch (error) {
      setProblem(failureText({ error }))
    }
  }

  return (
    <section className="add-machine my-1.5 rounded-lg border border-line px-3 py-2.5" aria-label="Add a machine">
      <h4 className="eyebrow">On your Tailscale</h4>
      {found.length ? (
        <ul>
          {found.map(machine => (
            <FoundRow
              key={machine.address}
              machine={machine}
              add={add}
              install={install}
            />
          ))}
        </ul>
      ) : <p className="py-2 text-meta text-muted">{looked ? NOTHING_FOUND[looked.tailscale] : 'Looking for your machines…'}</p>}
      <h4 className="eyebrow mt-3">Somewhere else</h4>
      <LineForm
        className="mt-1.5"
        label="Address of a machine"
        placeholder="Address, such as 192.168.0.20:4748, then Enter"
        value={address}
        change={({ value }) => setAddress(value)}
        error={problem}
        submit={() => void add({ address })}
      />
    </section>
  )
}

import { useState } from 'react'
import type { FoundMachine, RemoteStep } from '#machines/model.ts'
import { WorkingDots } from '#web-chat/streaming.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { LineForm } from '#web-shared/ui/line-form.tsx'

const STEPS: {
  step: RemoteStep
  text: string
}[] = [
  {
    step: 'copy',
    text: 'Copy the program',
  },
  {
    step: 'check',
    text: 'Compare the checksum',
  },
  {
    step: 'start',
    text: 'Start it',
  },
  {
    step: 'share',
    text: 'Share it on Tailscale',
  },
]

function Steps({ running }: { running: RemoteStep }) {
  const at = STEPS.findIndex(({ step }) => step === running)

  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted">
      {STEPS.map((
        {
          step,
          text,
        },
        index,
      ) => (
        <li
          key={step}
          className="flex items-center gap-1.5 aria-[current=step]:text-ink data-done:text-green"
          data-done={index < at || undefined}
          aria-current={index === at ? 'step' : undefined}
        >
          {index < at && <Icon name="check" size={ICON_SIZE.inline} />}
          {index === at && <WorkingDots />}
          {text}
        </li>
      ))}
    </ol>
  )
}

function PastedLine({
  name,
  system,
  line,
}: {
  name: string
  system: string
  line: string
}) {
  const place = system === 'Windows' ? 'PowerShell' : 'Terminal'

  return (
    <div className="grid gap-1.5">
      <span className="text-meta text-muted">{place} on {name}</span>
      <span className="flex items-center justify-between gap-2 rounded-md bg-raised px-2.5 py-1.5">
        <code className="min-w-0 font-mono text-meta wrap-anywhere">{line}</code>
        <CopyButton label={`Copy the line for ${name}`} caption="" text={() => line} />
      </span>
      <span className="flex items-center gap-1.5 text-meta text-muted" role="status">
        <WorkingDots />
        Waiting for {name}
      </span>
    </div>
  )
}

export function RemoteInstall({
  machine: {
    name,
    system,
    install,
  },
  installAs,
}: {
  machine: FoundMachine
  installAs({ user }: { user: string }): void
}) {
  const [
    user,
    setUser,
  ] = useState('')

  if (!install) {
    return null
  }

  const {
    step,
    asksUser,
    line,
    problem,
  } = install

  return (
    <div className="remote-install mb-2 grid gap-2.5 rounded-md border border-line px-2.5 py-2">
      {step && <Steps running={step} />}
      {asksUser && (
        <LineForm
          label={`User name on ${name}`}
          placeholder={`User name on ${name}, then Enter`}
          autoCapitalize="none"
          autoCorrect="off"
          value={user}
          change={({ value }) => setUser(value)}
          submit={() => installAs({ user: user.trim() })}
        />
      )}
      {line && <PastedLine name={name} system={system} line={line} />}
      {problem && <p className="text-meta wrap-anywhere text-red" role="alert">{problem}</p>}
    </div>
  )
}

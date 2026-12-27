import { CopyButton } from '#web-shared/ui/copy-button.tsx'

// A command the person runs in a terminal, with what it does before it.
export function CommandToRun({
  action,
  command,
}: {
  action: string
  command?: string
}) {
  if (!command) {
    return null
  }

  return (
    <span className="usage-sign-in flex min-w-0 items-center gap-1.5 text-meta text-muted">
      <span className="shrink-0">{action}:</span>
      <code className="min-w-0 truncate font-mono">{command}</code>
      <CopyButton
        label={`Copy the ${action.toLowerCase().replace(
          ' ',
          '-',
        )} command`}
        text={() => command}
      />
    </span>
  )
}

export function SignInCommand({ command }: { command?: string }) {
  return <CommandToRun action="Sign in" command={command} />
}

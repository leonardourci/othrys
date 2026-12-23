import { CopyButton } from '#web-shared/ui/copy-button.tsx'

// Othrys runs no sign-in itself: it shows the command the server builds for the account's login folder.
export function SignInCommand({ command }: { command?: string }) {
  if (!command) {
    return null
  }

  return (
    <span className="usage-sign-in flex min-w-0 items-center gap-1.5 text-meta text-muted">
      <span className="shrink-0">Sign in:</span>
      <code className="min-w-0 truncate font-mono">{command}</code>
      <CopyButton label="Copy the sign-in command" text={() => command} />
    </span>
  )
}

import type { Harness } from '#workers/dispatch-config.ts'
import { signInCommand } from '#workers/login-command.ts'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'

// Othrys runs no sign-in itself: it shows the command that signs in to this login folder.
export function SignInCommand({
  provider,
  folder,
}: {
  provider: Harness
  folder: string
}) {
  const command = folder && signInCommand({
    provider,
    folder,
  })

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

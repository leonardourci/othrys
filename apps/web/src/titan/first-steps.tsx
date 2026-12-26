import { useEffect } from 'react'
import { motion } from 'motion/react'
import { useAccountReadings, useFreshReadings } from '#web-accounts/use-account-readings.ts'
import { openUsage } from '#web-accounts/usage-open.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'

// Undefined until every account was read once, so the steps appear together.
function useSignedIn({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}): boolean | undefined {
  useFreshReadings({
    command,
    connected,
  })
  const accounts = useAccountReadings()?.list
  const isReading = !accounts || accounts.some(({ state }) => state === 'reading')
  const signedIn = accounts?.some(({ state }) => state !== 'reading' && state !== 'signed-out')
  const signedOut = !signedIn && !isReading

  // Claude Code keeps its login in the Mac's keychain, where the server sees no file change.
  useEffect(
    () => {
      if (!signedOut || !connected) {
        return
      }

      const readAgain = () => {
        command({
          name: 'usage',
          args: ['--refresh'],
        }).catch((error: Error) => console.error(
          'Account reading failed',
          error,
        ))
      }

      window.addEventListener(
        'focus',
        readAgain,
      )

      return () => window.removeEventListener(
        'focus',
        readAgain,
      )
    },
    [
      command,
      connected,
      signedOut,
    ],
  )

  return signedIn || (isReading ? undefined : false)
}

function Step({
  icon,
  text,
  done,
  press,
}: {
  icon: string
  text: string
  done: boolean
  press(): void
}) {
  return (
    <motion.li
      initial={false}
      animate={{
        height: done ? 0 : 'auto',
        opacity: done ? 0 : 1,
      }}
      inert={done}
      className="overflow-hidden"
    >
      <Button
        className="mb-2 min-h-14.5 w-full justify-start gap-3.5 rounded-card border-line bg-surface px-4 text-left text-chat font-medium focus-visible:-outline-offset-2 enabled:hover:border-gold-line enabled:hover:bg-raised [&>svg]:first:text-gold [&>svg]:last:text-muted"
        onClick={press}
      >
        <Icon name={icon} size={ICON_SIZE.heading} />
        <span className="min-w-0 flex-1">{text}</span>
        <Icon name="chevron_right" />
      </Button>
    </motion.li>
  )
}

export function FirstSteps({
  command,
  connected,
  hasProject,
  hasMessage,
  addProject,
  writeMessage,
}: {
  command: Command
  connected: boolean
  hasProject: boolean
  hasMessage: boolean
  addProject(): void
  writeMessage(): void
}) {
  const signedIn = useSignedIn({
    command,
    connected,
  })

  if (signedIn === undefined) {
    return null
  }

  return (
    <ul className="first-steps mx-2 max-w-142 max-phone:mx-0" aria-label="First steps">
      <Step
        icon="sign_in"
        text="Sign in to Claude Code or Codex"
        done={signedIn}
        press={openUsage}
      />
      <Step
        icon="project_add"
        text="Add your first project"
        done={hasProject}
        press={addProject}
      />
      <Step
        icon="comments"
        text="Write your first message"
        done={hasMessage}
        press={writeMessage}
      />
    </ul>
  )
}

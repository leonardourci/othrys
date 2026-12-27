import { useEffect, useRef, useState } from 'react'
import type { RemoteState } from '#setup/tailscale.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'

const KEY = 'remote-access'
const PALE = 'opacity-60'

const isRemoteState = ({ value }: { value: unknown }) =>
  value !== null && typeof value === 'object' && 'remote' in value

export function RemoteAccess({
  command,
  connected,
  allowedHosts,
  notify,
}: {
  command: Command
  connected: boolean
  allowedHosts: string[]
  notify({ text }: { text: string }): void
}) {
  const [
    fixing,
    setFixing,
  ] = useState(false)

  const ask = async ({ args }: { args: string[] }) => await command({
    name: 'setup',
    args: [
      'remote',
      ...args,
    ],
  }) as unknown as RemoteState
  const {
    value: state,
    error,
    reloading,
    reload,
  } = useCachedList<RemoteState>({
    key: KEY,
    connected,
    open: true,
    fetch: () => ask({ args: [] }),
    savedCopyValid: isRemoteState,
  })

  const names = allowedHosts.join()
  const readWithNames = useRef(names)

  useEffect(
    () => {
      if (readWithNames.current !== names) {
        readWithNames.current = names
        reload()
      }
    },
    [names],
  )

  const fix = async () => {
    setFixing(true)

    try {
      receiveValue({
        key: KEY,
        value: await ask({ args: ['--fix'] }),
      })
    } catch (failure) {
      notify({ text: failure instanceof Error ? failure.message : String(failure) })
    } finally {
      setFixing(false)
    }
  }

  if (!state) {
    return <div className="remote-access min-h-9 text-ui text-muted">{error}</div>
  }

  const {
    remote: {
      link,
      funnel,
    },
    problem,
  } = state

  return (
    <div className={`remote-access flex min-h-9 flex-wrap items-center gap-2 text-ui ${fixing || reloading ? PALE : ''}`}>
      {link && (
        <>
          <a
            className="min-w-0 truncate underline"
            href={link}
            target="_blank"
            rel="noreferrer"
          >{link}
          </a>
          <CopyButton label="Copy address" text={() => link} />
        </>
      )}
      {problem && <span className={funnel ? 'text-red' : 'text-muted'}>{problem.title}</span>}
      {problem?.page && (
        <a
          className="underline"
          href={problem.page}
          target="_blank"
          rel="noreferrer"
        >Open Tailscale
        </a>
      )}
      {problem?.by === 'titan' && (
        <Button
          variant="surface"
          disabled={fixing || !connected}
          onClick={() => void fix()}
        >{fixing ? 'Setting up…' : 'Set up'}
        </Button>
      )}
    </div>
  )
}

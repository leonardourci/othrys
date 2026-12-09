import { Form } from '#web-shared/ui/form.tsx'
import { NativeSurface } from '#web-shell/native-surface.tsx'
import { createRoot } from 'react-dom/client'
import { useState, type FormEvent } from 'react'
import { Button, NativeInput } from '#web-shared/ui/controls.tsx'
import '#web-index.css'

import { connectionRequest } from './connection.ts'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'

const parameters = new URLSearchParams(location.search)
const savedServer = parameters.get('server')
const offline = parameters.has('offline')
const local = parameters.has('local')

function Connection() {
  const [
    address,
    setAddress,
  ] = useState(savedServer ?? '')
  const [
    error,
    setError,
  ] = useState(parameters.get('error') ?? '')

  function connect({ event }: { event: FormEvent }) {
    event.preventDefault()

    if (local) {
      location.href = 'othrys://retry'

      return
    }

    try {
      location.href = connectionRequest({ address })
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Enter a valid server address.'
      setError(message)
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-ink">
      <Form
        className="flex w-full max-w-sm flex-col gap-4"
        submit={connect}
      >
        <img className="size-16" src="./icon-192.png" alt="" />
        <h1 className="text-2xl">{local ? 'Othrys is offline' : 'Connect to your Othrys'}</h1>
        <p className="text-ui text-muted">
          {local ? 'Try again to start or reconnect to Othrys on this computer.' : offline
            ? 'Can\'t reach Othrys. Ask any Titan: "Why can\'t my app reach Othrys?" Your Titan checks Tailscale (/othrys-set-up-remote-access) and sends you a working link.'
            : 'Don\'t have it? Ask any Titan: "What\'s my Othrys link?" Your Titan sets up Tailscale (/othrys-set-up-remote-access) and sends you the link.'}
        </p>
        {!local && (
          <Disclosure title="More details" className="text-ui text-muted">
            <p>{offline
              ? 'Check that Tailscale is connected on this device, that the address is the Othrys computer\'s MagicDNS name, and that tailscale serve is running there.'
              : 'It\'s the Othrys computer\'s Tailscale Serve URL, https://<computer>.<tailnet>.ts.net, and this device must be on the same tailnet. tailscale serve status on that computer shows it.'}
            </p>
          </Disclosure>
        )}
        {!local && (
          <label className="flex flex-col gap-2 text-ui">
            Server address
            <NativeInput
              type="url"
              placeholder="https://<computer>.<tailnet>.ts.net"
              required
              autoComplete="url"
              value={address}
              onChange={({ currentTarget }) => {
                setAddress(currentTarget.value)
                setError('')
              }}
            />
          </label>
        )}
        {error && <p role="alert" className="text-ui">{error}</p>}
        <Button type="submit" variant="primary">{local ? 'Try again' : 'Connect'}</Button>
      </Form>
    </main>
  )
}

const root = document.getElementById('root')

if (!root) {
  throw new Error('The connection page is missing its root element.')
}

createRoot(root).render(
  <>
    <Connection />
    <NativeSurface />
  </>,
)

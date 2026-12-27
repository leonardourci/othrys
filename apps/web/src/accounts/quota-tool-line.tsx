import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { failureText } from './account-row.tsx'
import { useAccountReadings } from './use-account-readings.ts'

export function QuotaToolLine({ command }: { command: Command }) {
  const offer = useAccountReadings()?.toolOffer
  const [
    working,
    setWorking,
  ] = useState(false)
  const [
    problem,
    setProblem,
  ] = useState<string>()

  if (!offer) {
    return null
  }

  const action = offer.installed ? {
    name: 'Update',
    running: 'Updating…',
  } : {
    name: 'Install',
    running: 'Installing…',
  }

  const run = async () => {
    setWorking(true)
    setProblem(undefined)

    try {
      await command({
        name: 'setup',
        args: ['quota-axi'],
      })
    } catch (error) {
      setProblem(failureText({ error }))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="quota-tool-line flex flex-wrap items-center justify-between gap-2 border-t border-subtle py-2 text-meta text-muted">
      <span>quota-axi {offer.installed ? `${offer.latest} is out` : 'is not installed'}</span>
      <Button
        className="text-meta"
        disabled={working}
        onClick={() => void run()}
      >{working ? action.running : action.name}
      </Button>
      {problem && <p className="basis-full text-red" role="alert">{problem}</p>}
    </div>
  )
}

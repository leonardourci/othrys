import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { failureText } from './account-row.tsx'
import { useAccountReadings } from './use-account-readings.ts'

export function QuotaToolLine({ command }: { command: Command }) {
  const update = useAccountReadings()?.toolUpdate
  const [
    updating,
    setUpdating,
  ] = useState(false)
  const [
    problem,
    setProblem,
  ] = useState<string>()

  if (!update) {
    return null
  }

  const run = async () => {
    setUpdating(true)
    setProblem(undefined)

    try {
      await command({
        name: 'setup',
        args: ['quota-axi'],
      })
    } catch (error) {
      setProblem(failureText({ error }))
    } finally {
      setUpdating(false)
    }
  }

  return (
    <div className="quota-tool-line flex flex-wrap items-center justify-between gap-2 border-t border-subtle py-2 text-meta text-muted">
      <span>quota-axi {update.latest} is out</span>
      <Button
        className="text-meta"
        disabled={updating}
        onClick={() => void run()}
      >{updating ? 'Updating…' : 'Update'}
      </Button>
      {problem && <p className="basis-full text-red" role="alert">{problem}</p>}
    </div>
  )
}

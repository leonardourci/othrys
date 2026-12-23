import { useEffect, useRef, useState } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import type { Card } from '#tasks/model.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Command } from '#web-app/connection.ts'
import { titanTitle } from '#web-app/view.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'

const NAMED_COPIES = 5

const counted = ({
  count,
  one,
  many,
}: {
  count: number
  one: string
  many: string
}) => `${count === 0 ? 'no' : count} ${count === 1 ? one : many}`

export function RemoveTitanDialog({
  titan,
  last,
  unreadable,
  cards,
  command,
  starts,
  openCard,
  close,
  removed,
}: {
  titan: TitanSummary
  last: boolean
  unreadable: boolean
  cards: Card[]
  command: Command
  starts(): void
  openCard({ id }: { id: string }): void
  close(): void
  removed(): void
}) {
  const [
    removing,
    setRemoving,
  ] = useState(false)
  const [
    refusal,
    setRefusal,
  ] = useState('')
  const shown = useRef(true)
  useEffect(
    () => {
      shown.current = true

      return () => {
        shown.current = false
      }
    },
    [],
  )
  const name = titanTitle(titan)
  const tasks = cards.filter(card => card.id !== TITAN_CARD)
  const openCards = tasks.filter(card => liveTask({ card }) && !taskDone({ card }))
  const withCopies = tasks.filter(card => card.copy && card.copy.state !== 'removed')
  const unnamedCopies = withCopies.length - NAMED_COPIES
  const holdingWork = tasks.filter(card => refusal.includes(card.id))

  const remove = async () => {
    setRefusal('')
    setRemoving(true)
    starts()

    try {
      await command({
        name: 'titan',
        args: [
          'remove',
          titan.id,
        ],
      })

      if (shown.current) {
        close()
      }

      removed()
    } catch (error) {
      if (shown.current) {
        setRefusal(error instanceof Error ? error.message : String(error))
        setRemoving(false)
      }
    }
  }

  return (
    <ConfirmDialog
      title={`Remove ${name}?`}
      cancel="Cancel"
      confirm={removing ? 'Removing…' : `Remove ${name}`}
      closeOnConfirm={false}
      busy={removing}
      onConfirm={() => void remove()}
      close={close}
    >
      <ul className="flex list-disc flex-col gap-1 pl-4">
        <li>Its workers stop.</li>
        <li>
          It has
          {' '}
          {counted({
            count: openCards.length,
            one: 'open card',
            many: 'open cards',
          })}
          . Its board and chat leave Othrys.
        </li>
        <li>
          {withCopies.length ? 'These task copies are deleted:' : 'It has no task copies to delete.'}
          {withCopies.length > 0 && (
            <ul className="list-disc pl-4 text-muted">
              {withCopies.slice(
                0,
                NAMED_COPIES,
              ).map(card => <li key={card.id}>{card.title}</li>)}
              {unnamedCopies > 0 && <li>{`and ${unnamedCopies} more`}</li>}
            </ul>
          )}
        </li>
        {unreadable && <li>Othrys could not read all its cards, so there may be more.</li>}
        {last && <li>It is your last Titan, so a fresh, empty one takes its place.</li>}
      </ul>
      {refusal && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-line px-3 py-2.25">
          {holdingWork.length ? (
            <>
              <p className="text-red">Nothing was removed. These cards have work that has not landed. Open a card to land it or discard it, then remove this Titan.</p>
              {holdingWork.map(card => (
                <Button key={card.id} variant="surface" onClick={() => openCard({ id: card.id })}>{`Open ${card.title}`}</Button>
              ))}
            </>
          ) : <p className="text-red">{refusal}</p>}
        </div>
      )}
    </ConfirmDialog>
  )
}

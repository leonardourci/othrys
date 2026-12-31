import type { ComputerUse, OwnerKind, WideYes } from '#computer/model.ts'

export const quoted = ({ text }: { text: string }) => `“${text}”`

const KINDS = {
  paying: 'paying',
  sending: 'sending',
  deleting: 'deleting',
  joining: 'creating an account',
  accepting: 'accepting',
}

const kindWords = ({ kinds }: { kinds: OwnerKind[] }) => kinds.map(kind => KINDS[kind]).join(' and ')

export const yesWords = ({
  yes: {
    only,
    until,
  },
}: { yes: WideYes }) => {
  const covers = only.length ? `only ${kindWords({ kinds: only })}` : 'all'

  return `Your yes: ${covers}${until.length ? ` up to ${kindWords({ kinds: until })}` : ''}`
}

export function inWords({ use }: { use: ComputerUse }): string {
  switch (use.phase) {
    case 'asks':
      return `Needs your yes: ${quoted({ text: use.asks ?? '' })}`
    case 'waits':
      return 'Waits its turn'
    case 'owner':
      return 'You have the window'
    case 'stopped':
      return 'You stopped it'
    case 'rests':
      return use.yes ? yesWords({ yes: use.yes }) : 'Nothing under control now'
    default:
      return use.line ?? 'Looks at the window'
  }
}

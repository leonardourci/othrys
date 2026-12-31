import type { ComputerUse } from '#computer/model.ts'

export const quoted = ({ text }: { text: string }) => `“${text}”`

const KINDS = {
  paying: 'paying',
  sending: 'sending',
  deleting: 'deleting',
  joining: 'creating an account',
  accepting: 'accepting',
}

export const yesWords = ({ yes }: { yes: NonNullable<ComputerUse['yes']> }) =>
  yes.until.length ? `Your yes: all up to ${yes.until.map(kind => KINDS[kind]).join(' and ')}` : 'Your yes: all'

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

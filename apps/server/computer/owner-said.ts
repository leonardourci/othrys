import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { noteId } from '#tasks/notes.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import type { OwnerKind } from './model.ts'
import { kindsSaid, speaksOf } from './rules.ts'

const FEWEST_WORDS = 3

const YES = 'yes|yep|yeah|ok|okay|sure|go ahead|you may|you can|allow|allowed|approve|approved|permission|sim|pode|podes|claro|autorizo|permito|liberado'
const EVERYTHING = 'all|every|everything|any|anything|whatever|tudo|todos|todas|qualquer'
const END = 'up to|until|till|ate'
const EXCEPT = 'before|except|but|unless|antes|exceto|menos|fora'
const OF_THIS_TASK = 'buttons?|press|presses|steps?|of|the buttons|the steps|the presses|that|you|in this|here|os botoes|as etapas|os passos|o que|isso|aqui|nesta|neste'
// Worded as a permission: "yes to all the buttons", never the "all" of "yes, merge all the PRs".
const YES_TO_ALL = new RegExp(`\\b(?:${YES})\\b(?: \\w+){0,3}? (?:${EVERYTHING})(?: (?:${OF_THIS_TASK}|${END}|${EXCEPT})\\b|$)`)
const UP_TO_KIND = new RegExp(`\\b(?:${END}) (?:\\w+ ){0,2}?(?:payments?|pay|paying|checkout|send|sending|delet\\w+|pagamento|pagar|envi\\w+|exclu\\w+)\\b`)
const ENDS_SOMEWHERE = new RegExp(`\\b(?:${END}|${EXCEPT})\\b(.*)`)
// An answer that says so. Any other sentence after the question may be about something else.
const AGREES = new RegExp(`\\b(?:${YES}|please|fine|do (?:it|that|so)|press it|go (?:on|for)|manda|vai|isso|faz|faca|aperta|beleza|bora|confirmo)\\b`)
const DENIES = /\b(?:no|nope|not|never|stop|wait|dont|do not|nao|nunca|pare|espera|espere)\b(?! (?:problem|worries|problema))/
const SENTENCE_END = /[.!?;\n]+/
const ACCENTS = /\p{Diacritic}/gu

const plain = ({ text }: { text: string }) => text.normalize('NFD').replaceAll(
  ACCENTS,
  '',
)
  .toLowerCase()
  .replaceAll(
    /['’]/g,
    '',
  )
  .replaceAll(
    /[^\p{L}\p{N}]+/gu,
    ' ',
  )
  .trim()

const holds = ({
  text,
  words,
}: {
  text: string
  words: string
}) => ` ${text} `.includes(` ${words} `)

// How far words go that permit something: one press, or every press up to the kinds they name. Unclear when they end somewhere else.
export function reachOf({ text }: { text: string }): 'press' | 'unclear' | { until: OwnerKind[] } {
  const passages = text.split(SENTENCE_END).map(passage => plain({ text: passage }))
  const permits = passages.filter(passage => !DENIES.test(passage))

  if (!permits.some(passage => YES_TO_ALL.test(passage) || UP_TO_KIND.test(passage))) {
    return 'press'
  }

  const ends = permits.flatMap(passage => ENDS_SOMEWHERE.exec(passage)?.[1] ?? [])
  const refused = passages.filter(passage => DENIES.test(passage))
  const until = [
    ...ends,
    ...refused,
  ].map(sentence => kindsSaid({ sentence }))

  return until.some(kinds => !kinds.length) ? 'unclear' : { until: [...new Set(until.flat())] }
}

interface Message {
  id: string
  text: string
  at: string
}

const fromOwner = ({ actor }: { actor?: string }) => ownerActor({ actor })
  && localAgentName({ actor }) === undefined

const repliesIn = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): Message[] => readEvents({
  titanId,
  cardId: task,
  types: ['card.replied'],
}).flatMap(event => event.type === 'card.replied' && event.data.text && fromOwner({ actor: event.actor })
  ? [
    {
      id: event.data.reply,
      text: event.data.text,
      at: event.at,
    },
  ]
  : [])

// The note of a press that a message allowed. It is saved with the task, so the same message allows that press only once.
export const pressId = ({
  task,
  message,
  press,
}: {
  task: string
  message: string
  press: string
}) => noteId({
  cardKey: task,
  ref: `${message} ${press}`,
})

// The owner's message these words come from. Their words count from the moment in from.
export function ownerSaid({
  titanId,
  task,
  press,
  quote,
  wide,
  asked,
  from = '',
}: {
  titanId: string
  task: string
  press: string
  quote: string
  wide: boolean
  // When Othrys refused this very press.
  asked?: string
  from?: string
}): Message | undefined {
  const { state } = loadTitan({ titanId })
  const card = state.cards[task]
  const words = plain({ text: quote })

  if (!card || !words) {
    return undefined
  }

  const isLong = words.split(' ').length >= FEWEST_WORDS
  const speaks = speaksOf({
    sentence: quote,
    label: press,
  })

  const allows = ({
    message: {
      id,
      text,
      at,
    },
    answers,
  }: {
    message: Message
    answers: boolean
  }) => {
    const said = plain({ text })
    const passage = text.split(SENTENCE_END).map(sentence => plain({ text: sentence }))
      .find(sentence => holds({
        text: sentence,
        words,
      })) ?? said
    const isThere = holds({
      text: said,
      words,
    })

    if (at < from || !isThere || DENIES.test(passage)) {
      return false
    }

    // How far a yes goes is told by the whole message, so a quote cannot leave its end out.
    if (wide) {
      return reachOf({ text: quote }) !== 'press' && reachOf({ text }) !== 'press'
    }

    const isUsed = pressId({
      task,
      message: id,
      press,
    }) in state.eventIds

    if (isUsed) {
      return false
    }

    const isAnswer = answers && asked !== undefined && at >= asked
    const isWholeAnswer = said === words || said.startsWith(`${words} `)

    const agrees = AGREES.test(passage) || speaks

    return isAnswer && agrees && (isLong || isWholeAnswer) || isLong && speaks
  }

  const inTask = repliesIn({
    titanId,
    task,
  })
  const ask = (card.ask ?? []).flatMap(({
    text,
    at,
    actor,
    message,
  }) => message !== undefined || fromOwner({ actor }) ? [
    {
      id: message ?? at,
      text,
      at,
    },
  ] : [])
  const toTitan = (state.titanMessages ?? []).filter(({
    actor,
    at,
  }) => fromOwner({ actor }) && at >= (card.createdAt ?? ''))

  return inTask.find(message => allows({
    message,
    answers: true,
  })) ?? [
    ...ask,
    ...wide ? [] : toTitan,
  ].find(message => allows({
    message,
    answers: false,
  }))
}

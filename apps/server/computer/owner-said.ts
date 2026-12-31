import { readEvents } from '#store/event-log.ts'
import { loadTitan } from '#store/store.ts'
import { noteId } from '#tasks/notes.ts'
import { localAgentName, ownerActor } from '#titan/actors.ts'
import type { OwnerKind, WideYes } from './model.ts'
import { kindsSaid, speaksOf } from './rules.ts'

const FEWEST_WORDS = 3
const LONG_WORD = 4

const YES = 'yes|yep|yeah|ok|okay|sure|go ahead|you may|you can|allow|allowed|approve|approved|permission|sim|pode|podes|claro|autorizo|permito|liberado'
const EVERYTHING = 'all|every|everything|any|anything|whatever|tudo|todos|todas|qualquer'
const END = 'up to|until|till|ate'
const EXCEPT = 'before|except|but|unless|antes|exceto|menos|fora'
const OF_THIS_TASK = 'buttons?|press|presses|steps?|of|the buttons|the steps|the presses|that|you|in this|here|os botoes|as etapas|os passos|o que|isso|aqui|nesta|neste'
// KEEP: Worded as a permission: "yes to all the buttons", never the "all" of "yes, merge all the PRs".
const YES_TO_ALL = new RegExp(`\\b(?:${YES})\\b(?: \\w+){0,3}? (?:${EVERYTHING})(?<object> (?:${OF_THIS_TASK}|${END}|${EXCEPT})\\b|$)`)
const UP_TO_KIND = new RegExp(`\\b(?:${END}) (?:\\w+ ){0,2}?(?:payments?|pay|paying|checkout|send|sending|delet\\w+|pagamento|pagar|envi\\w+|exclu\\w+)\\b`)
const ENDS_SOMEWHERE = new RegExp(`\\b(?:${END}|${EXCEPT})\\b(.*)`)
const SAYS_YES = new RegExp(`\\b(?:${YES})\\b`)
const AGREES = new RegExp(`\\b(?:${YES}|fine|(?:please )do|do (?:it|that|so)|press it|go (?:on|for)|manda|vai em frente|isso mesmo|faz isso|faca|aperta|beleza|bora|confirmo)\\b`)
const DENIES = /\b(?:no|nope|not|never|stop|wait|dont|do not|nao|nunca|pare|espera|espere)\b(?! (?:problem|worries|problema))/
const PUTS_OFF = /\b(?:hold|skip|leave it|forget it|deixa|deixe|aguarda|aguarde|calma|esquece)\b|(?<!\band )\blater\b|(?<!\be )\bdepois\b/
const CANCELS = /\bcancel\w*/g
const CANCELS_IT = /\bcancel\w*(?: all of)? (?:that|this|it|isso|tudo)\b/
const REFERS_BACK = /^ (?:of|that|isso|o que)$/
const WHICH_ONES = /^ (?:that|which|for|to|about|que|para|de)\b.*/
// KEEP: In “all the buttons for the booking” these say what the task is, not which presses.
const TOPICS = /\b(?:booking|email|message|account|conta)\b/g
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

// KEEP: The words that allow more than one press. Not “ok, skip all of that”.
function permissionIn({ passage }: { passage: string }): string | undefined {
  const words = YES_TO_ALL.exec(passage)?.[0] ?? (UP_TO_KIND.test(passage) ? passage : undefined)

  return words === undefined || PUTS_OFF.test(words) || CANCELS_IT.test(passage) ? undefined : words
}

// KEEP: “You can delete all of them” is a yes to deleting and to nothing else, while “yes to all the buttons” names no kind and covers each.
function kindsAllowed({ passage }: { passage: string }): OwnerKind[] {
  const beforeEnd = passage.replace(
    ENDS_SOMEWHERE,
    '',
  )
  const end = passage.slice(beforeEnd.length)
  const permission = YES_TO_ALL.exec(passage)
  const speaksOfIt = !permission || REFERS_BACK.test(permission.groups?.object ?? '')
  const [words = ''] = permission ?? []
  const after = beforeEnd.slice((permission?.index ?? 0) + words.length)
  const which = WHICH_ONES.exec(after)?.[0].replaceAll(
    TOPICS,
    '',
  ) ?? ''
  const stopsAt = kindsSaid({ sentence: end })

  return kindsSaid({ sentence: speaksOfIt ? beforeEnd : words + which })
    .filter(kind => !stopsAt.includes(kind))
}

const inAll = ({ kinds }: { kinds: OwnerKind[][] }) => [...new Set(kinds.flat())]

export function reachOf({ text }: { text: string }): 'press' | 'unclear' | Omit<WideYes, 'quote'> {
  const passages = text.split(SENTENCE_END).map(passage => plain({ text: passage }))
  const permits = passages.filter(passage => !DENIES.test(passage))
  const allowed = permits.filter(passage => permissionIn({ passage }) !== undefined)
    .map(passage => kindsAllowed({ passage }))

  if (!allowed.length) {
    return 'press'
  }

  const ends = permits.flatMap(passage => ENDS_SOMEWHERE.exec(passage)?.[1] ?? [])
  const refused = passages.filter(passage => DENIES.test(passage))
  const until = [
    ...ends,
    ...refused,
  ].map(sentence => kindsSaid({ sentence }))

  return until.some(kinds => !kinds.length) ? 'unclear' : {
    only: allowed.some(kinds => !kinds.length) ? [] : inAll({ kinds: allowed }),
    until: inAll({ kinds: until }),
  }
}

// KEEP: “Cancel that” takes the question back, unless the press itself cancels something and the owner says yes or names it.
function takesBack({
  passage,
  press,
}: {
  passage: string
  press: string
}): boolean {
  if (PUTS_OFF.test(passage)) {
    return true
  }

  const rest = passage.replaceAll(
    CANCELS,
    '',
  )

  if (rest === passage) {
    return false
  }

  const named = plain({ text: press }).replaceAll(
    CANCELS,
    '',
  )
  const cancels = named !== plain({ text: press })
  const namesIt = named.split(' ').some(word => word.length >= LONG_WORD && holds({
    text: rest,
    words: word,
  }))

  return !cancels || !namesIt && !SAYS_YES.test(rest)
}

interface Message {
  id: string
  text: string
  at: string
  actor?: string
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
      actor: event.actor,
    },
  ]
  : [])

// KEEP: The note of a press that a message allowed. It is saved with the task, so the same message allows that press only once.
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

export function ownerSaid({
  titanId,
  task,
  press,
  quote,
  wide,
  asked,
  from = '',
  typedByAgent,
}: {
  titanId: string
  task: string
  press: string
  quote: string
  wide: boolean
  asked?: string
  from?: string
  typedByAgent({
    at,
    actor,
  }: Pick<Message, 'at' | 'actor'>): boolean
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
      actor,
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

    if (at < from || !isThere || DENIES.test(passage) || typedByAgent({
      at,
      actor,
    })) {
      return false
    }

    if (wide) {
      return reachOf({ text: quote }) !== 'press'
    }

    if (takesBack({
      passage,
      press,
    })) {
      return false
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
      actor,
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

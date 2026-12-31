import { OWNER_KINDS, type OwnerKind, type WideYes } from './model.ts'
import { addressOf, hidesAddress } from './never-open.ts'
import { rowOf, type Row, type Step } from './steps.ts'

export type Refusal = {
  reason: 'owner-words' | 'press-once' | 'owner-secret' | 'unknown-control' | 'doubtful-row' | 'button-instead' | 'caret-first' | 'needs-front'
  label?: string
}

export interface OnePress {
  label: string
  quote: string
}

export const POINT = 'a point in the window'
const NAMELESS = 'a button without a name'
const ENTER = 'Enter'
const DELETE = 'Delete'

const ACCENTS = /\p{Diacritic}/gu
const TEXT_ROLES = /TextField|TextArea|SearchField|ComboBox/
const BUTTON_ROLES = /Button|Link|MenuItem|CheckBox|Switch/
const MANY_LINES = /TextArea/
const SEARCH_FIELD = /search|find|address|busca|pesquis|endereco/
const LINE_BREAK = /[\n\r]/
const HIDDEN_VALUE = /^[•●*]+$/
const LONGEST_BUTTON = 6

// KEEP: In English and Portuguese, without accents. These lead a label, as in "Send message", or follow a yes or an "and", as in "Confirm and pay".
const OWNER_DECIDES: Record<OwnerKind, string> = {
  paying: 'pay|buy|donate|transfer|book now|reserve|(?:place (?:a |my )?)?bid|upgrade|pagar|pague|comprar|finalizar|doar|transferir|reservar|agendar',
  sending: 'send|submit|post|publish|tweet|invite|comment|reply|share|enviar|publicar|postar|convidar|mandar|comentar|responder|compartilhar',
  deleting: 'delete|erase|remove|discard|uninstall|reset|deactivate|force quit|move to (?:the )?(?:trash|bin)|empty (?:the )?(?:trash|bin)|clear (?:all|history|data|browsing)|close account|cancel (?:my |your |the )?(?:booking|plan)|excluir|apagar|deletar|remover|descartar|desinstalar|redefinir|mover para (?:a |o )?lix\\w+|esvaziar|encerrar|limpar (?:tudo|(?:o )?historico|(?:os )?dados)',
  joining: 'sign up|create (?:an |my |your )?account|register|join|subscribe|continue with|(?:start|try) .*(?:trial|free)|criar (?:uma |minha )?conta|cadastr\\S+|inscrev\\S+|registrar|participar|entrar com|continuar com|(?:iniciar|comecar) .*(?:teste|gratis)',
  accepting: '(?:i )?accept|(?:i )?agree|i consent|allow|authorize|confirm|(?:squash and |rebase and )?merge|(?:eu )?aceit\\w+|(?:eu )?concord\\w+|permitir|autorizar|confirmar',
}
// KEEP: These are the owner's wherever they stand in a short label, as in "Complete purchase" and "Fazer pedido".
const OWNER_NOUNS: Partial<Record<OwnerKind, string>> = {
  paying: 'purchase|order|payment|checkout|check out|pix|pagamento|pedido|compra',
  deleting: 'subscription|assinatura',
}
const LEADING = Object.fromEntries(Object.entries(OWNER_DECIDES).map(([
  kind,
  words,
]) => [
  kind,
  new RegExp(`(?:^|\\b(?:and|yes|e|sim),? |& )(?:${words})\\b`),
])) as Record<OwnerKind, RegExp>
const OWNER_SAYS: Record<OwnerKind, string> = {
  paying: 'book|booking|paying|buying|ordering|compre|reserve|assine|transfira',
  sending: 'sending|posting|email|message|envie|mande|poste|publique|responda|comente|compartilhe',
  deleting: 'deleting|removing|cancel|cancelling|apague|exclua|remova|cancele|cancelar|limpe',
  joining: 'account|joining|conta|cadastre|participe',
  accepting: 'accepting|confirming|merging|aceite|confirme|permita|autorize',
}
const SAID = Object.fromEntries(OWNER_KINDS.map(kind => [
  kind,
  new RegExp(`\\b(?:${[
    OWNER_DECIDES[kind],
    OWNER_NOUNS[kind],
    OWNER_SAYS[kind],
  ].filter(Boolean).join('|')})\\b`),
])) as Record<OwnerKind, RegExp>
const NOUNS = Object.entries(OWNER_NOUNS).map(([
  kind,
  words,
]) => ({
  kind: kind as OwnerKind,
  pattern: new RegExp(`\\b(?:${words})\\b`),
}))
const LOOKS_ONLY = /^(?:view|see|show|track|sort|order by|ver|mostrar|rastrear|acompanhar|ordenar)\b|\b(?:history|details|status|methods|settings|options|historico|detalhes|metodos|formas|configuracoes|opcoes)\b/
const HARMLESS = /\b(cookies?|feedback|filters?|filtros?|formatting|formatacao)\b/
const PAYMENT_PAGE = /\b(payment|card number|checkout|order total|pagamento|numero do cartao|total)\b/
const SECRET = /\b(password|passcode|passphrase|pin|one-time|otp|2fa|cvv|cvc|(verification|security|authentication|login|access) code|card number|senha|codigo de (verificacao|seguranca|acesso|confirmacao)|numero do cartao|token)\b|^(code|codigo)$/
const ASKS_SECRET = /(password|passphrase|passcode|code|senha|codigo)[^\n]*:\s*$/
const CHAT_APP = /^(messages|mensagens|whatsapp|slack|telegram|discord|signal|microsoft teams|messenger)$/
const CHAT_SITE = /^(web\.whatsapp\.com|app\.slack\.com|discord\.com|web\.telegram\.org|(www\.)?messenger\.com|teams\.(microsoft|live)\.com|(www\.)?instagram\.com|(www\.)?linkedin\.com|chat\.google\.com)$/

const folded = ({ text = '' }: { text?: string }) => text.normalize('NFD').replaceAll(
  ACCENTS,
  '',
)
  .trim()
  .toLowerCase()

const isText = ({ role }: Row) => TEXT_ROLES.test(role)

const wordsOf = ({
  label,
  value,
}: Row) => label ?? value

export function kindsOf({ label }: { label: string }): OwnerKind[] {
  const words = folded({ text: label })

  if (HARMLESS.test(words)) {
    return []
  }

  const isShort = words.split(/\s+/).length <= LONGEST_BUTTON
  const named = isShort && !LOOKS_ONLY.test(words)
    ? NOUNS.filter(({ pattern }) => pattern.test(words)).map(({ kind }) => kind)
    : []

  return OWNER_KINDS.filter(kind => named.includes(kind) || LEADING[kind].test(words))
}

const KINDS_WITHOUT_LABEL: Record<string, OwnerKind[]> = {
  [ENTER]: ['sending'],
  [DELETE]: ['deleting'],
  [POINT]: [],
  [NAMELESS]: [],
}

const kindsFor = ({ label }: { label: string }): OwnerKind[] => {
  const own = Object.hasOwn(
    KINDS_WITHOUT_LABEL,
    label,
  ) ? KINDS_WITHOUT_LABEL[label] : undefined

  return own ?? kindsOf({ label })
}

// KEEP: Whether the owner's sentence is about this kind of press. A word such as “conversation” says nothing about deleting it.
export const kindsSaid = ({ sentence }: { sentence: string }) =>
  OWNER_KINDS.filter(kind => SAID[kind].test(folded({ text: sentence })))

export const speaksOf = ({
  sentence,
  label,
}: {
  sentence: string
  label: string
}) => kindsFor({ label }).some(kind => kindsSaid({ sentence }).includes(kind))

const holdsSecret = ({ row }: { row: Row }) => row.role === 'AXSecureTextField' || isText(row) && (
  HIDDEN_VALUE.test(row.value ?? '')
  || SECRET.test(folded({ text: row.label }))
  || ASKS_SECRET.test(folded({ text: row.value }))
)

const isChat = ({
  app,
  rows,
}: {
  app?: string
  rows: Row[]
}) => CHAT_APP.test(folded({ text: app }))
  || CHAT_SITE.test(addressOf({ rows }) ?? '')
  || hidesAddress({
    app,
    rows,
  })

// KEEP: A plain "Confirm", or a press that says nothing, pays when the window is about paying, or when Othrys saw only a part of it.
function reaches({
  yes,
  label,
  rows,
  whole,
}: {
  yes: WideYes
  label: string
  rows: Row[]
  whole: boolean
}): boolean {
  if (!yes.until.length) {
    return true
  }

  const kinds = kindsFor({ label })
  const saysLittle = kinds.every(kind => kind === 'accepting')

  const stopsBeforePaying = yes.until.includes('paying')

  if (stopsBeforePaying && saysLittle && !whole) {
    return false
  }

  const paysHere = stopsBeforePaying && rows.some(({
    label = '',
    value = '',
  }) => PAYMENT_PAGE.test(folded({ text: `${label} ${value}` })))

  // KEEP: What says little may be the very press the yes stops before, when the window lists one.
  const mayBeThatPress = saysLittle && rows.some(row => {
    const words = wordsOf(row)

    return words !== undefined && kindsOf({ label: words }).some(kind => yes.until.includes(kind))
  })

  return !paysHere && !mayBeThatPress && !kinds.some(kind => yes.until.includes(kind))
}

function pressOf({ control }: { control: Row }): string | undefined {
  const label = wordsOf(control)

  if (label === undefined) {
    return BUTTON_ROLES.test(control.role) ? NAMELESS : undefined
  }

  return kindsOf({ label }).length ? label : undefined
}

// KEEP: A terminal is one text without a row number, so no step can press it first. What is typed can go nowhere else.
function terminalText({ rows }: { rows: Row[] }): Row | undefined {
  const [
    field,
    ...others
  ] = rows.filter(isText)
  const isTerminal = field?.row === undefined && MANY_LINES.test(field?.role ?? '') && !others.length

  return isTerminal ? field : undefined
}

// KEEP: This reads labels, so it stops a mistake, not an intent.
export function checkSteps({
  steps,
  rows,
  app,
  allowed,
  yes,
  whole = true,
}: {
  steps: Step[]
  rows: Row[]
  app?: string
  allowed: OnePress[]
  yes?: WideYes
  whole?: boolean
}): {
  refusal?: Refusal
  said: OnePress[]
} {
  const said: OnePress[] = []
  let caret: Row | undefined

  const covered = ({
    label,
    onlyWide = false,
  }: {
    label: string
    onlyWide?: boolean
  }) => {
    const left = onlyWide ? [] : allowed.filter(press => !said.includes(press))
    const once = left.find(press => press.label === label)
    const reached = yes && reaches({
      yes,
      label,
      rows,
      whole,
    }) ? {
        label,
        quote: yes.quote,
      } : undefined
    const press = once ?? reached

    if (press) {
      said.push(press)
    }

    return press !== undefined
  }

  // KEEP: Outside a text, Enter and Space press what has the focus, and nobody can tell what that is.
  const pressesFocus = () => covered({
    label: POINT,
    onlyWide: true,
  })

  // KEEP: Enter sends in a chat. Elsewhere it is free in a search and in a text of many lines, and may press any button otherwise.
  const enter = (): Refusal | undefined => {
    const searches = caret && SEARCH_FIELD.test(folded({ text: `${caret.role} ${caret.label ?? ''}` }))

    if (searches) {
      return undefined
    }

    const sends = isChat({
      app,
      rows,
    })

    const isLineBreak = caret && MANY_LINES.test(caret.role) && !sends

    if (isLineBreak || (sends ? covered({ label: ENTER }) : pressesFocus())) {
      return undefined
    }

    return {
      reason: sends ? 'owner-words' : 'button-instead',
      label: ENTER,
    }
  }

  const write = ({ text = '' }: { text?: string }): Refusal | undefined => {
    caret ??= whole ? terminalText({ rows }) : undefined

    if (!caret) {
      return { reason: 'caret-first' }
    }

    if (holdsSecret({ row: caret })) {
      return {
        reason: 'owner-secret',
        label: caret.label,
      }
    }

    return LINE_BREAK.test(text) ? enter() : undefined
  }

  // KEEP: A double click presses twice, and a yes to one press covers one.
  const press = ({
    label,
    twice = false,
  }: {
    label?: string
    twice?: boolean
  }): Refusal | undefined => {
    const isFree = label === undefined || covered({
      label,
      onlyWide: twice,
    })

    return isFree ? undefined : {
      reason: twice ? 'press-once' : 'owner-words',
      label,
    }
  }

  const key = ({ name }: { name?: string }): Refusal | undefined => {
    switch (name) {
      case 'enter':
        return enter()
      case 'space':
        return caret || pressesFocus() ? undefined : { reason: 'button-instead' }
      case 'delete':
      case 'backspace':
        return caret ? undefined : press({ label: DELETE })
      case 'tab':
        caret = undefined

        return undefined
      default:
        return undefined
    }
  }

  const onControl = ({
    step: {
      kind,
      target,
      value,
    },
  }: { step: Step }): Refusal | undefined => {
    const writes = kind === 'type' || kind === 'set'
    const twice = kind === 'double_click'

    if (target && 'point' in target) {
      caret = undefined

      return writes ? { reason: 'unknown-control' } : press({
        label: POINT,
        twice,
      })
    }

    const control = rowOf({
      target,
      rows,
    })

    if (!control || control.doubtful) {
      return { reason: control ? 'doubtful-row' : 'unknown-control' }
    }

    if (holdsSecret({ row: control })) {
      return {
        reason: 'owner-secret',
        label: control.label,
      }
    }

    caret = isText(control) ? control : undefined

    if (caret) {
      return writes ? write({ text: value }) : undefined
    }

    const chosen = kind !== 'set' || value === undefined ? undefined : pressOf({
      control: {
        role: control.role,
        label: value,
      },
    })

    return press({
      label: pressOf({ control }) ?? chosen,
      twice,
    })
  }

  const check = ({ step }: { step: Step }): Refusal | undefined => {
    switch (step.kind) {
      case 'click':
      case 'double_click':
      case 'right_click':
      case 'type':
      case 'set':
        return onControl({ step })
      case 'drag':
        caret = undefined

        return press({ label: POINT })
      case 'insert':
        return write({ text: step.value })
      case 'key':
        return key({ name: step.value })
      case 'shortcut':
        if (step.value === 'find') {
          caret = {
            role: 'AXSearchField',
            label: 'find',
          }
        }

        return undefined
      case 'menu':
      case 'hover':
        return { reason: 'needs-front' }
      default:
        return undefined
    }
  }

  for (const step of steps) {
    const refusal = check({ step })

    if (refusal) {
      return {
        refusal,
        said: [],
      }
    }
  }

  return { said }
}

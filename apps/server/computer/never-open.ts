import { BANKS, PASSWORDS } from './model.ts'
import type { Row } from './steps.ts'

const ADDRESS_NAMES = [
  'address and search bar',
  'smart search field',
  'enter address',
  'barra de endereço',
  'digite um endereço',
  'campo de busca inteligente',
]
const BROWSER = /^(google chrome( beta| canary| dev)?|chromium|safari( technology preview)?|firefox( developer edition| nightly)?|microsoft edge|brave browser|arc|opera( gx)?|vivaldi|orion|zen|dia|comet|duckduckgo|tor browser|librewolf|waterfox|chatgpt atlas)$/i
export const isBrowser = ({ app = '' }: { app?: string }) => BROWSER.test(app)

const HOST = /^(?:[a-z][a-z+.-]*:\/\/)?(?:[^@/\s]*@)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[/:?#]|$)/i

const KNOWN_BANK_SITES = [
  'nubank.com.br',
  'itau.com.br',
  'bradesco.com.br',
  'santander.com.br',
  'bb.com.br',
  'caixa.gov.br',
  'inter.co',
  'c6bank.com.br',
  'btgpactual.com',
  'xpi.com.br',
  'mercadopago.com.br',
  'picpay.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'capitalone.com',
  'americanexpress.com',
  'paypal.com',
  'wise.com',
  'revolut.com',
  'n26.com',
  'monzo.com',
  'hsbc.com',
  'barclays.co.uk',
  'schwab.com',
  'fidelity.com',
  'sicredi.com.br',
  'sicoob.com.br',
  'neon.com.br',
  'binance.com',
  'coinbase.com',
  'kraken.com',
]
const BANK_WORD = /bank|banco/
const BANK_APPS = [
  'Nubank',
  'Itaú',
  'Banco Inter',
  'PayPal',
  'Wise',
  'Revolut',
]

const isSite = ({ entry }: { entry: string }) => HOST.test(entry)

const within = ({
  host,
  site,
}: {
  host: string
  site: string
}) => host === site || host.endsWith(`.${site}`)

export const hostOf = ({ text }: { text: string }) => HOST.exec(text.trim())?.[1]?.toLowerCase()

// KEEP: What an agent looks for, with the address field beside it, so a narrow look still says which site it shows.
export const withAddress = ({ query }: { query: string }) => [
  query,
  ...ADDRESS_NAMES,
].join('|')

export const ADDRESS_QUERY = ADDRESS_NAMES.join('|')

export const isAddressField = ({
  row,
  label,
  doubtful,
}: Row) => row !== undefined && !doubtful && label !== undefined
  && ADDRESS_NAMES.some(name => label.toLowerCase().includes(name))

export const addressField = ({ rows }: { rows: Row[] }) => rows.find(isAddressField)

export const hidesAddress = ({
  app = '',
  rows,
}: {
  app?: string
  rows: Row[]
}) => isBrowser({ app }) && !addressField({ rows })

const PAGE_ADDRESS = /^[a-z][a-z+.-]*:|^localhost\b|^[^\s/]+(?:\.[^\s/]+|:\d+)/i

export const namesNoPage = ({
  app = '',
  rows,
}: {
  app?: string
  rows: Row[]
}) => isBrowser({ app }) && !PAGE_ADDRESS.test(addressField({ rows })?.value ?? '')

export function addressOf({ rows }: { rows: Row[] }): string | undefined {
  const value = addressField({ rows })?.value

  return value === undefined ? undefined : hostOf({ text: value })
}

const OTHRYS_APP = /^othrys$/i

// KEEP: A page of this Othrys, told by the addresses it was reached at. What is typed there is said in the owner's name.
export const showsOthrys = ({
  app = '',
  rows,
  addresses,
}: {
  app?: string
  rows: Row[]
  addresses: Set<string>
}) => {
  const [address = ''] = (addressField({ rows })?.value ?? '').trim().replace(
    /^[a-z][a-z+.-]*:\/\//i,
    '',
  )
    .toLowerCase()
    .split(/[/?#]/)

  return OTHRYS_APP.test(app) || addresses.has(address)
}

export const holdsSites = ({ entries }: { entries: string[] }) =>
  entries.some(entry => entry === BANKS || isSite({ entry }))

export function hiddenApps({ entries }: { entries: string[] }): {
  passwordManagers: boolean
  apps: string[]
} {
  return {
    passwordManagers: entries.includes(PASSWORDS),
    apps: [
      ...entries.filter(entry => entry !== PASSWORDS && entry !== BANKS && !isSite({ entry })),
      ...entries.includes(BANKS) ? BANK_APPS : [],
    ],
  }
}

export function isClosedSite({
  host,
  entries,
}: {
  host: string
  entries: string[]
}): boolean {
  const bank = entries.includes(BANKS)
    && (BANK_WORD.test(host) || KNOWN_BANK_SITES.some(site => within({
      host,
      site,
    })))

  return bank || entries.some(entry => {
    const site = hostOf({ text: entry })?.replace(
      /^www\./,
      '',
    )

    return site !== undefined && within({
      host,
      site,
    })
  })
}

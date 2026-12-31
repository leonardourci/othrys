import { BANKS, PASSWORDS } from './model.ts'
import type { Row } from './steps.ts'

// How browsers name their address field, in English and Portuguese.
const ADDRESS_NAMES = [
  'address and search bar',
  'smart search field',
  'enter address',
  'barra de endereço',
  'digite um endereço',
  'campo de busca inteligente',
]
const BROWSER = /^(google chrome( beta| canary| dev)?|chromium|safari( technology preview)?|firefox( developer edition| nightly)?|microsoft edge|brave browser|arc|opera|vivaldi|orion|zen|dia|comet|duckduckgo)$/i
const HOST = /^(?:[a-z][a-z+.-]*:\/\/)?(?:[^@/\s]*@)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[/:?#]|$)/i

// ponytail: the banks people here use, plus any address with the word in it; the owner adds what is missing.
const BANK_SITES = [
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

// What an agent looks for, with the address field beside it, so a narrow look still says which site it shows.
export const withAddress = ({ query }: { query: string }) => [
  query,
  ...ADDRESS_NAMES,
].join('|')

export const addressField = ({ rows }: { rows: Row[] }) => rows.find(({
  row,
  label,
  doubtful,
}) => row !== undefined && !doubtful && label !== undefined
  && ADDRESS_NAMES.some(name => label.toLowerCase().includes(name)))

export const hidesAddress = ({
  app = '',
  rows,
}: {
  app?: string
  rows: Row[]
}) => BROWSER.test(app) && !addressField({ rows })

// An address, a local one or a page of the browser itself, not a word somebody is typing.
const PAGE_ADDRESS = /^[a-z][a-z+.-]*:|^localhost\b|^[^\s/]+(?:\.[^\s/]+|:\d+)/i

export const namesNoPage = ({
  app = '',
  rows,
}: {
  app?: string
  rows: Row[]
}) => BROWSER.test(app) && !PAGE_ADDRESS.test(addressField({ rows })?.value ?? '')

export function addressOf({ rows }: { rows: Row[] }): string | undefined {
  const value = addressField({ rows })?.value

  return value === undefined ? undefined : hostOf({ text: value })
}

export const holdsSites = ({ entries }: { entries: string[] }) =>
  entries.some(entry => entry === BANKS || isSite({ entry }))

// The apps the driver itself hides from every agent; it brings its own list of password managers.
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
    && (BANK_WORD.test(host) || BANK_SITES.some(site => within({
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

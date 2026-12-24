export const POLIS_COLORS: readonly string[] = [
  'teal',
  'violet',
  'rose',
  'slate',
]

export const POLIS_ICONS: readonly string[] = [
  'temple',
  'walls',
  'harbour',
  'column',
  'theatre',
  'amphora',
  'trireme',
  'lighthouse',
  'acropolis',
  'stoa',
  'lyre',
  'owl',
]

const POLIS_CITIES = [
  [
    'athens',
    'owl',
  ],
  [
    'sparta',
    'walls',
  ],
  [
    'delphi',
    'temple',
  ],
  [
    'corinth',
    'column',
  ],
  [
    'thebes',
    'walls',
  ],
  [
    'rhodes',
    'lighthouse',
  ],
  [
    'piraeus',
    'harbour',
  ],
  [
    'epidaurus',
    'theatre',
  ],
  [
    'olympia',
    'acropolis',
  ],
  [
    'syracuse',
    'trireme',
  ],
  [
    'knossos',
    'amphora',
  ],
  [
    'argos',
    'stoa',
  ],
  [
    'lesbos',
    'lyre',
  ],
  [
    'mycenae',
    'walls',
  ],
  [
    'miletus',
    'harbour',
  ],
] as const

type Looks = Record<string, {
  icon?: string
  color?: string
}>

export function pickPolis({ poleis }: { poleis: Looks }): {
  name: string
  icon: string
  color: string
} {
  const names = Object.keys(poleis)
  const icons = Object.values(poleis).map(polis => polis.icon)
  const colors = Object.values(poleis).map(polis => polis.color)
  const unnamed = POLIS_CITIES.filter(([name]) => !names.includes(name))
  const city = unnamed.find(([
    , icon,
  ]) => !icons.includes(icon)) ?? unnamed[0]
  const freeIcon = POLIS_ICONS.find(icon => !icons.includes(icon)) ?? POLIS_ICONS[0]!
  const icon = city && !icons.includes(city[1]) ? city[1] : freeIcon
  const uses = ({ color }: { color: string }) => colors.filter(used => used === color).length
  const color = POLIS_COLORS.reduce((
    least,
    next,
  ) => uses({ color: next }) < uses({ color: least }) ? next : least)
  let fallbackNumber = names.length + 1

  while (names.includes(`polis-${fallbackNumber}`)) {
    fallbackNumber++
  }

  return {
    name: city?.[0] ?? `polis-${fallbackNumber}`,
    icon,
    color,
  }
}

export const POLIS_COLORS: readonly string[] = [
  'teal',
  'violet',
  'rose',
  'slate',
]

// The city icons drawn for Othrys; the page shows each as the identity icon polis-<name>.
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

// Real Greek cities, each with the icon that fits it; a new polis takes one whose name is not used yet.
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

// A new polis takes a Greek city no polis is named after, the city's icon when no polis has it, else the first free
// icon, and the color fewest poleis use, so nothing it suggests is taken while something is free.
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

  return {
    name: city?.[0] ?? `polis-${names.length + 1}`,
    icon,
    color,
  }
}

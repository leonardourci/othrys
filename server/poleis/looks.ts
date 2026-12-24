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

const FALLBACK_ICON = 'temple'

export function pickPolis({
  taken,
  random = Math.random,
}: {
  taken: string[]
  random?(): number
}): {
  name: string
  icon: string
  color: string
} {
  const unused = POLIS_CITIES.filter(([name]) => !taken.includes(name))
  const [
    name,
    icon,
  ] = unused[Math.floor(random() * unused.length)] ?? [
    `polis-${taken.length + 1}`,
    FALLBACK_ICON,
  ]
  const color = POLIS_COLORS[Math.floor(random() * POLIS_COLORS.length)]!

  return {
    name,
    icon,
    color,
  }
}

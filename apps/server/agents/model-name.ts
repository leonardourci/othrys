import type { ModelOption } from './provider.ts'

// What the agents' own model lists add to the rules below, such as the version `opus` runs now.
export type ModelNames = Record<string, string>

export const CLAUDE_ALIASES = [
  'opus',
  'sonnet',
  'haiku',
  'fable',
]
const ONE_MILLION = /\[1m\]$/i
const CLAUDE_ID = /^claude-([a-z]+)-(\d+(?:[.-]\d{1,2})?)(?:-(\d{8}))?$/
const GPT_ID = /^gpt-(\d[\d.]*[a-z]?)((?:-[a-z]+)*)$/

const capitalized = ({ word }: { word: string }) => word.charAt(0).toUpperCase() + word.slice(1)

function nameById({ id }: { id: string }): string | undefined {
  if (CLAUDE_ALIASES.includes(id)) {
    return `Claude ${capitalized({ word: id })} (latest)`
  }

  const withoutProvider = id.slice(id.lastIndexOf('/') + 1)
  const claude = CLAUDE_ID.exec(withoutProvider)

  if (claude) {
    const [
      , family,
      version,
      date,
    ] = claude
    const name = `Claude ${capitalized({ word: family! })} ${version!.replace(
      '-',
      '.',
    )}`

    return date ? `${name} (${date})` : name
  }

  const gpt = GPT_ID.exec(withoutProvider)

  if (!gpt) {
    return undefined
  }

  const [
    , version,
    variant,
  ] = gpt

  return [
    'GPT',
    version,
    ...variant!.split('-').slice(1)
      .map(word => capitalized({ word })),
  ].join('-')
}

// The full name of a model from its id or alias. A model nobody knows shows its whole id.
export function modelName({
  model,
  names = {},
}: {
  model?: string
  names?: ModelNames
}): string {
  if (!model || model === 'default') {
    return 'default model'
  }

  const id = model.replace(
    ONE_MILLION,
    '',
  )
  const listed = names[model]

  if (listed) {
    return listed
  }

  const name = names[id] ?? nameById({ id })

  if (!name) {
    return model
  }

  return id === model ? name : `${name} (1M context)`
}

// An alias listed without its model may still say the version in its label, as in “Opus 5.5”.
function nameByLabel({ label }: { label: string }): string | undefined {
  const words = label.toLowerCase().replace(
    /^claude /,
    '',
  )

  return nameById({
    id: `claude-${words.replaceAll(
      ' ',
      '-',
    )}`,
  })
}

// The full name of a model in an agent's list, by the model it resolves to.
export function optionName({ option }: { option: ModelOption }): string {
  const id = option.resolvedModel ?? option.value
  const runs = id.replace(
    ONE_MILLION,
    '',
  )
  const versioned = CLAUDE_ALIASES.includes(runs) ? nameByLabel({ label: option.label }) : undefined
  const name = versioned ?? nameById({ id: runs }) ?? option.label
  const extended = [
    id,
    option.value,
  ].some(listed => ONE_MILLION.test(listed))

  return extended ? `${name} (1M context)` : name
}

export function namesOf({ options }: { options: ModelOption[] }): ModelNames {
  const names: ModelNames = {}

  for (const option of options) {
    const isDefault = option.value === 'default'
    const known = names[option.value]
    const name = optionName({ option })
    // Logins can list one alias differently after an update; the newest version is the one in use.
    const isNewer = known === undefined || name.localeCompare(
      known,
      'en',
      { numeric: true },
    ) > 0

    if (!isDefault && isNewer && name !== modelName({ model: option.value })) {
      names[option.value] = name
    }
  }

  return names
}

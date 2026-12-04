import { text, invalid } from '#core/command-validation.ts'
import type { TitanState } from '#core/model.ts'
import { matchesProject } from './identity.ts'

export function projectLabel({
  value,
  state,
}: {
  value: unknown
  state: Pick<TitanState, 'projects'>
}): string | null {
  if (value === null || value === '') {
    return null
  }

  const label = text({
    value,
    what: 'project',
  }).trim()

  if (label.length > 100 || /[\r\n]/.test(label)) {
    throw invalid({ message: 'project must be a single line of up to 100 characters' })
  }

  return (state.projects ?? []).find(project => !project.detached && matchesProject({
    project,
    ref: label,
  }))?.name ?? label
}

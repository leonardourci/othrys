import { text, invalid } from '#app/command-validation.ts'
import type { TitanState } from '#app/model.ts'
import { matchesProject } from './identity.ts'

// A label that names an attached project, by name or folder, becomes its column name; any other label stays as given.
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

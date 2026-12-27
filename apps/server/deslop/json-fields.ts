import { readFileSync } from 'node:fs'

type Fields = Record<string, unknown>

export const fieldsOf = ({ value }: { value: unknown }): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}

export const textOf = ({ value }: { value: unknown }): string | undefined =>
  typeof value === 'string' && value ? value : undefined

export function listOf({ value }: { value: unknown }): unknown[] {
  return Array.isArray(value) ? value : []
}

export function readFields({ path }: { path: string }): Fields {
  try {
    return fieldsOf({
      value: JSON.parse(readFileSync(
        path,
        'utf8',
      )),
    })
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'

    // KEEP: deslop creates its review file empty and fills it when the run ends.
    if (missing || error instanceof SyntaxError) {
      return {}
    }

    throw error
  }
}

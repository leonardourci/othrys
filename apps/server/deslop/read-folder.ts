import { readdir, stat } from 'node:fs/promises'

const isMissing = ({ error }: { error: unknown }): boolean => [
  'ENOENT',
  'ENOTDIR',
].includes((error as NodeJS.ErrnoException).code ?? '')

export async function namesIn({ folder }: { folder: string }): Promise<string[]> {
  try {
    return await readdir(folder)
  } catch (error) {
    if (isMissing({ error })) {
      return []
    }

    throw error
  }
}

export async function changedAt({ path }: { path: string }): Promise<number | undefined> {
  try {
    const { mtimeMs } = await stat(path)

    return mtimeMs
  } catch (error) {
    if (isMissing({ error })) {
      return undefined
    }

    throw error
  }
}

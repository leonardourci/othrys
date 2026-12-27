import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TitanProject } from '#projects/model.ts'
import { repositoryFolder } from './review.ts'

const CONFIG = 'deslop.config.json'

// deslop is set up in the repository, or only on this computer.
export function usesDeslop({
  project,
  repositories = project?.github ?? [],
}: {
  project?: Pick<TitanProject, 'path' | 'github'>
  repositories?: string[]
}): boolean {
  const inRepository = project?.path !== undefined && existsSync(join(
    project.path,
    CONFIG,
  ))

  return inRepository || repositories.some(repo => existsSync(join(
    homedir(),
    '.deslop',
    'repos',
    repositoryFolder({ repo }),
    'config.json',
  )))
}

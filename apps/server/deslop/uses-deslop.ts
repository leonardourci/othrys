import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TitanProject } from '#projects/model.ts'
import { repositoryFolder } from './review.ts'

const CONFIG = 'deslop.config.json'

interface ProjectPlace {
  project?: Pick<TitanProject, 'path' | 'github'>
  repositories?: string[]
}

export function configFile({
  project,
  repositories = project?.github ?? [],
}: ProjectPlace): {
  path: string
  inRepository: boolean
} | undefined {
  const inRepository = project?.path === undefined ? [] : [
    join(
      project.path,
      CONFIG,
    ),
  ]
  const onThisComputer = repositories.map(repo => join(
    homedir(),
    '.deslop',
    'repos',
    repositoryFolder({ repo }),
    'config.json',
  ))
  const path = [
    ...inRepository,
    ...onThisComputer,
  ].find(file => existsSync(file))

  return path === undefined ? undefined : {
    path,
    inRepository: inRepository.includes(path),
  }
}

export const usesDeslop = ({ ...place }: ProjectPlace): boolean => configFile(place) !== undefined

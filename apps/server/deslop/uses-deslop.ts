import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TitanProject } from '#projects/model.ts'
import { repositoryFolder } from './review.ts'

const CONFIG = 'deslop.config.json'

interface ProjectPlace {
  project?: Pick<TitanProject, 'path' | 'github'>
  repositories?: string[]
}

function foldersOf({ repositories }: { repositories: string[] }): string[] {
  const root = join(
    homedir(),
    '.deslop',
    'repos',
  )

  if (!repositories.length || !existsSync(root)) {
    return []
  }

  // KEEP: deslop names the folder as the origin is written, and Othrys saves repositories in lowercase.
  const wanted = new Set(repositories.map(repo => repositoryFolder({ repo }).toLowerCase()))

  return readdirSync(root).filter(name => wanted.has(name.toLowerCase()))
    .map(name => join(
      root,
      name,
    ))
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
  const onThisComputer = foldersOf({ repositories }).map(folder => join(
    folder,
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

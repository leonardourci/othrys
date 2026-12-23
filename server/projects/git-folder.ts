import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

export interface GitFolders {
  gitDir: string
  mainGitDir?: string
}

export function gitFolders({ cwd }: { cwd: string }): GitFolders | undefined {
  const dotGit = join(
    cwd,
    '.git',
  )
  const entry = statSync(
    dotGit,
    { throwIfNoEntry: false },
  )

  if (!entry) {
    return undefined
  }

  if (!entry.isFile()) {
    return { gitDir: dotGit }
  }

  const pointer = /^gitdir: (.+)$/m.exec(readFileSync(
    dotGit,
    'utf8',
  ))?.[1]

  if (!pointer) {
    return undefined
  }

  const gitDir = resolve(
    cwd,
    pointer.trim(),
  )
  const commonDirFile = join(
    gitDir,
    'commondir',
  )

  if (!existsSync(commonDirFile)) {
    return { gitDir }
  }

  return {
    gitDir,
    mainGitDir: resolve(
      gitDir,
      readFileSync(
        commonDirFile,
        'utf8',
      ).trim(),
    ),
  }
}

export function sourceFolder({ path }: { path: string }): string {
  for (let folder = path; folder !== dirname(folder); folder = dirname(folder)) {
    const found = gitFolders({ cwd: folder })

    if (found) {
      const main = found.mainGitDir

      if (!main) {
        return path
      }

      const repository = basename(main) === '.git' ? dirname(main) : main

      return join(
        repository,
        relative(
          folder,
          path,
        ),
      )
    }
  }

  return path
}

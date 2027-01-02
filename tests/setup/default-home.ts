import { mkdirSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { removeScratch } from './scratch.ts'

const defaultHome = join(
  homedir(),
  '.othrys',
)

export function makeThisTheDefaultHome(): void {
  removeScratch({ path: defaultHome })
  symlinkSync(
    othrysHome(),
    defaultHome,
  )
}

export function makeAnotherHomeTheDefault(): void {
  removeScratch({ path: defaultHome })
  mkdirSync(defaultHome)
  onTestFinished(makeThisTheDefaultHome)
}

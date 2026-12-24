import { existsSync, readdirSync } from 'node:fs'

const TEST_SUFFIX = '.test.ts'
export const BROWSER_FOLDER = 'browser/'

const testsIn = ({ folder }: { folder: string }) => {
  if (!existsSync(`tests/${folder}`)) {
    return []
  }

  return readdirSync(`tests/${folder}`)
    .filter(name => name.endsWith(TEST_SUFFIX))
    .map(name => folder + name.slice(
      0,
      -TEST_SUFFIX.length,
    ))
}

export const tests = [
  ...testsIn({ folder: '' }),
  ...testsIn({ folder: BROWSER_FOLDER }),
]

export const fileOf = ({ test }: { test: string }) => `tests/${test}${TEST_SUFFIX}`

export const choosesNoTests = ({ path }: { path: string }) => path.endsWith('.md') && !path.startsWith('skills/')

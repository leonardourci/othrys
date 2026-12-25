import { existsSync, readdirSync } from 'node:fs'

const TESTS_FOLDER = 'tests'
const TEST_SUFFIX = '.test.ts'
const BROWSER_SUFFIX = `.browser${TEST_SUFFIX}`

const files = existsSync(TESTS_FOLDER) ? readdirSync(
  TESTS_FOLDER,
  {
    encoding: 'utf8',
    recursive: true,
  },
) : []

export const tests = files
  .filter(file => file.endsWith(TEST_SUFFIX))
  .map(file => file.slice(
    0,
    -TEST_SUFFIX.length,
  ))

export const fileOf = ({ test }: { test: string }) => `${TESTS_FOLDER}/${test}${TEST_SUFFIX}`

export const isBrowserTest = ({ file }: { file: string }) => file.endsWith(BROWSER_SUFFIX)

export const choosesNoTests = ({ path }: { path: string }) => path.endsWith('.md') && !path.startsWith('skills/')

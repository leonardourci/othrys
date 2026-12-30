import { appendFileSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

type TestResult = {
  fullName: string
  status: string
  failureMessages: string[]
  location?: { line: number }
}

type FileResult = {
  name: string
  status: string
  message: string
  assertionResults: TestResult[]
}

type Report = { testResults: FileResult[] }

type RetriedTest = {
  file: string
  name: string
  line?: number
  error: string
}

const TITLE = 'Passed only when run again'
const OUTSIDE_TESTS = 'the file outside its tests'
const STACK_START = /\n\s+at /
const NEVER_GREEN_AFTER_A_RETRY = /^tests\/(?:(?:hypnos|schedules)\/|titan\/notices\.test\.ts$)/

const readReport = ({ path }: { path: string }): Report => JSON.parse(readFileSync(
  path,
  'utf8',
))

const firstError = ({ text }: { text: string | undefined }) => {
  const plain = stripVTControlCharacters(text ?? '')
  const message = plain.split(STACK_START)[0].trim()

  return message || 'no error message'
}

const retriedTests = ({
  first,
  second,
}: {
  first: Report
  second: Report
}) => {
  const retried: RetriedTest[] = []

  for (const rerun of second.testResults) {
    const before = first.testResults.find(file => file.name === rerun.name)

    if (!before || before.status !== 'failed') {
      continue
    }

    const file = relative(
      process.cwd(),
      rerun.name,
    )
    const failedBefore = before.assertionResults.filter(test => test.status === 'failed')
    const passedAgain = rerun.assertionResults.filter(test => test.status === 'passed')

    if (failedBefore.length === 0) {
      if (rerun.status === 'passed') {
        retried.push({
          file,
          name: OUTSIDE_TESTS,
          error: firstError({ text: before.message }),
        })
      }

      continue
    }

    for (const test of failedBefore) {
      if (passedAgain.some(again => again.fullName === test.fullName)) {
        retried.push({
          file,
          name: test.fullName,
          line: test.location?.line,
          error: firstError({ text: test.failureMessages[0] }),
        })
      }
    }
  }

  return retried
}

const escapeData = ({ text }: { text: string }) => text.replace(
  /[%\r\n]/g,
  encodeURIComponent,
)

const escapeProperty = ({ text }: { text: string }) => text.replace(
  /[%\r\n:,]/g,
  encodeURIComponent,
)

const warning = ({ test }: { test: RetriedTest }) => {
  const line = test.line ? `,line=${test.line}` : ''
  const properties = `file=${escapeProperty({ text: test.file })}${line},title=${escapeProperty({ text: TITLE })}`

  return `::warning ${properties}::${escapeData({ text: `${test.name}\n${test.error}` })}`
}

const summary = ({ retried }: { retried: RetriedTest[] }) => {
  const entries = retried.map(test => {
    const place = test.line ? `${test.file}:${test.line}` : test.file

    return `#### \`${place}\` › ${test.name}\n\n\`\`\`text\n${test.error}\n\`\`\`\n`
  })

  return `## ${TITLE}\n\nThese tests failed in the first run and passed when run again. "Tests that pass only when run again" in docs/testing.md says what happens next.\n\n${entries.join('\n')}`
}

const summaryFile = process.env.GITHUB_STEP_SUMMARY

if (!summaryFile) {
  throw new Error('GITHUB_STEP_SUMMARY is not set')
}

const [
  firstPath,
  secondPath,
] = process.argv.slice(2)
const first = readReport({ path: firstPath })
const second = readReport({ path: secondPath })
const retried = retriedTests({
  first,
  second,
})

for (const test of retried) {
  console.log(warning({ test }))
}

if (retried.length > 0) {
  appendFileSync(
    summaryFile,
    summary({ retried }),
  )
}

for (const file of first.testResults.filter(result => result.status === 'failed')) {
  const path = relative(
    process.cwd(),
    file.name,
  )

  if (NEVER_GREEN_AFTER_A_RETRY.test(path)) {
    throw new Error(`A test of Hypnos, schedules or Titan notices must pass on its first run: ${path}`)
  }

  const rerun = second.testResults.find(result => result.name === file.name)
  const failures = file.assertionResults.filter(test => test.status === 'failed')

  if (!rerun || rerun.status !== 'passed'
    || failures.some(test => !rerun.assertionResults.some(again => again.fullName === test.fullName && again.status === 'passed'))) {
    throw new Error(`Not every first-run failure passed on retry: ${file.name}`)
  }
}

import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { BROWSER_FOLDER, choosesNoTests, fileOf, tests } from './test-files.ts'

type Scope = {
  always: string[]
  everything: string[]
  browser: string[]
  nothing: string[]
}

const RULES = 'tests/scope.json'
const LINE = /^\/\/ Runs for: (.+)/
const LINE_EXAMPLE = '// Runs for: apps/server/tasks, apps/web/src/tasks'
const TEST_FILE = /^tests\/((?:browser\/)?[^/]+)\.test\.ts$/
const SHOWN_REASONS = 3

const {
  always,
  everything: runEverything,
  browser: runBrowserTests,
  nothing: runNothing,
}: Scope = JSON.parse(readFileSync(
  RULES,
  'utf8',
))

const pathsOf = new Map(tests.map((test): [string, string[]] => {
  const text = readFileSync(
    fileOf({ test }),
    'utf8',
  )

  return [
    test,
    LINE.exec(text)?.[1].trim().split(/,\s*/) ?? [],
  ]
}))
const rulePaths = [
  ...runEverything,
  ...runBrowserTests,
  ...runNothing,
]
const knownPaths = [
  ...new Set([
    ...rulePaths,
    ...[...pathsOf.values()].flat(),
  ]),
]

const testsFor = ({ known }: { known: string }) => tests.filter(test =>
  pathsOf.get(test)!.includes(known)
  || (test.startsWith(BROWSER_FOLDER) && runBrowserTests.includes(known)))

const closestKnownPath = ({ path }: { path: string }) => {
  const containing = knownPaths.filter(known => path === known || path.startsWith(`${known}/`))

  return containing.sort((
    left,
    right,
  ) => right.length - left.length)[0]
}

const select = ({ paths }: { paths: string[] }) => {
  const reasons = new Map<string, string[]>()
  const everything: string[] = []
  const add = ({
    test,
    reason,
  }: {
    test: string
    reason: string
  }) => reasons.set(
    test,
    [
      ...reasons.get(test) ?? [],
      reason,
    ],
  )

  for (const test of always) {
    add({
      test,
      reason: 'always runs',
    })
  }

  for (const path of paths) {
    if (choosesNoTests({ path })) {
      continue
    }

    const changedTest = TEST_FILE.exec(path)?.[1]

    if (changedTest) {
      if (tests.includes(changedTest)) {
        add({
          test: changedTest,
          reason: 'changed',
        })
      }

      continue
    }

    const known = closestKnownPath({ path })

    if (!known) {
      everything.push(`no test and no rule in ${RULES} names \`${path}\``)
      continue
    }

    if (runEverything.includes(known)) {
      everything.push(`\`${path}\` is shared code (\`${known}\`)`)
      continue
    }

    for (const test of testsFor({ known })) {
      add({
        test,
        reason: `\`${path}\``,
      })
    }
  }

  for (const test of reasons.keys()) {
    if (/\s/.test(test)) {
      everything.push(`\`${fileOf({ test })}\` contains whitespace`)
    }
  }

  return {
    reasons,
    everything,
  }
}

const summaryOf = ({
  reasons,
  everything,
}: ReturnType<typeof select>) => {
  if (everything.length > 0) {
    const why = everything.map(reason => `- ${reason}`).join('\n')
    const files = [...tests]
      .sort()
      .map(test => `- \`${fileOf({ test })}\``)
      .join('\n')

    return `## Test scope\n\nRuns all ${tests.length} test files:\n\n${why}\n\n${files}\n`
  }

  const rows = [...reasons.keys()].sort().map(test => {
    const why = reasons.get(test) ?? []
    const shown = why.slice(
      0,
      SHOWN_REASONS,
    ).join(', ')
    const more = why.length > SHOWN_REASONS ? ` and ${why.length - SHOWN_REASONS} more` : ''

    return `| \`${fileOf({ test })}\` | ${shown}${more} |`
  })

  return `## Test scope\n\nRuns ${reasons.size} of ${tests.length} test files, chosen by the first line of each test file and ${RULES}.\n\n| Test file | Why |\n|---|---|\n${rows.join('\n')}\n`
}

const problems = () => [
  ...tests.filter(test => pathsOf.get(test)!.length === 0)
    .map(test => `${fileOf({ test })} does not say which changes it runs for: start it with a line such as "${LINE_EXAMPLE}"`),
  ...tests.flatMap(test => pathsOf.get(test)!
    .filter(path => !existsSync(path))
    .map(path => `${fileOf({ test })} runs for ${path}, which does not exist`)),
  ...rulePaths.filter(path => !existsSync(path)).map(path => `${RULES} names ${path}, which does not exist`),
  ...always.filter(test => !tests.includes(test)).map(test => `${RULES} names ${test}, which is no test file`),
]

const [argument] = process.argv.slice(2)

if (argument === '--check') {
  const found = problems()

  if (found.length > 0) {
    console.error(found.join('\n'))
    process.exitCode = 1
  }
} else {
  const changed = readFileSync(
    argument,
    'utf8',
  ).split('\0')
  const selection = select({ paths: changed.filter(Boolean) })
  const summaryFile = process.env.GITHUB_STEP_SUMMARY

  if (summaryFile) {
    appendFileSync(
      summaryFile,
      summaryOf(selection),
    )
  }

  const files = [...selection.reasons.keys()].map(test => fileOf({ test })).sort()

  console.log(selection.everything.length > 0 ? 'all' : files.join(' '))
}

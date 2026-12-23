import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'

type Scope = {
  always: string[]
  paths: Record<string, string[]>
}

const MAP = 'tests/scope.json'
const EVERYTHING = '*'
const PATTERNS_TOO_BROAD_TO_COVER_A_TEST = [
  EVERYTHING,
  'browser/*',
]
const TEST_SUFFIX = '.test.ts'
const FEATURE_FOLDER = /^(?:server|ui\/src)\/([^/]+)$/
const TEST_FILE = /^tests\/((?:browser\/)?[^/]+)\.test\.ts$/
const SHOWN_REASONS = 3

const scope: Scope = JSON.parse(readFileSync(
  MAP,
  'utf8',
))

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

const tests = [
  ...testsIn({ folder: '' }),
  ...testsIn({ folder: 'browser/' }),
]

const fileOf = ({ test }: { test: string }) => `tests/${test}${TEST_SUFFIX}`

const testPatternsForPath = ({ key }: { key: string }) => {
  const name = FEATURE_FOLDER.exec(key)?.[1]

  if (!name) {
    return scope.paths[key]
  }

  return [
    ...scope.paths[key],
    name,
    `${name}-*`,
    `browser/${name}`,
    `browser/${name}-*`,
  ]
}

const matches = ({
  pattern,
  test,
}: {
  pattern: string
  test: string
}) => {
  if (!pattern.endsWith('*')) {
    return test === pattern
  }

  return test.startsWith(pattern.slice(
    0,
    -1,
  ))
}

const matching = ({ patterns }: { patterns: string[] }) => tests.filter(test => patterns.some(
  pattern => matches({
    pattern,
    test,
  }),
))

const keyOf = ({ path }: { path: string }) => {
  const keys = Object.keys(scope.paths).filter(key => path === key || path.startsWith(`${key}/`))

  return keys.sort((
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

  for (const test of scope.always) {
    add({
      test,
      reason: 'always runs',
    })
  }

  for (const path of paths) {
    if (path.endsWith('.md') && !path.startsWith('skills/')) {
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

    const key = keyOf({ path })

    if (!key) {
      everything.push(`\`${path}\` is in no entry of ${MAP}`)
      continue
    }

    const patterns = testPatternsForPath({ key })

    if (patterns.includes(EVERYTHING)) {
      everything.push(`\`${path}\` is shared code (\`${key}\`)`)
      continue
    }

    for (const test of matching({ patterns })) {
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

  return `## Test scope\n\nRuns ${reasons.size} of ${tests.length} test files, chosen by ${MAP}.\n\n| Test file | Why |\n|---|---|\n${rows.join('\n')}\n`
}

const problems = () => {
  const keys = Object.keys(scope.paths)
  const features = [
    'server',
    'ui/src',
  ].flatMap(root => readdirSync(root)
    .map(name => `${root}/${name}`)
    .filter(path => statSync(path).isDirectory()))
  const named = [
    ...Object.values(scope.paths).flat(),
    ...scope.always,
  ].filter(pattern => pattern !== EVERYTHING)
  const covered = new Set(matching({
    patterns: [
      ...keys.flatMap(key => testPatternsForPath({ key })),
      ...scope.always,
    ].filter(pattern => !PATTERNS_TOO_BROAD_TO_COVER_A_TEST.includes(pattern)),
  }))

  return [
    ...features.filter(feature => !keys.includes(feature)).map(feature => `${feature} has no entry in ${MAP}`),
    ...keys.filter(key => !existsSync(key)).map(key => `${MAP} names ${key}, which does not exist`),
    ...named
      .filter(pattern => matching({ patterns: [pattern] }).length === 0)
      .map(pattern => `${MAP} names ${pattern}, which matches no test file`),
    ...tests.filter(test => !covered.has(test)).map(test => `${fileOf({ test })} is in no entry of ${MAP}`),
  ]
}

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

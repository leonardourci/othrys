import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { BROWSER_FOLDER, fileOf, tests } from './test-files.ts'

type FileReport = {
  name: string
  startTime: number
  endTime: number
  assertionResults: object[]
}

type Report = {
  startTime: number
  testResults: FileReport[]
}

type PartReport = {
  part: string
  report: Report
}

const DURATIONS = 'tests/durations.json'
const EVERYTHING = 'all'
const BROWSER_TESTS = `tests/${BROWSER_FOLDER}`
// Raising it means fewer, longer parts. The account runs 20 jobs at once, shared by every open pull request.
const PART_SECONDS = 300
// vitest.config.ts runs this many integration files at once on a GitHub machine, and browser files one at a time.
const INTEGRATION_FILES_AT_ONCE = 2
const MS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60

const sum = ({ numbers }: { numbers: number[] }) => numbers.reduce(
  (
    total,
    number,
  ) => total + number,
  0,
)

const filesOf = ({ selected }: { selected: string }) => selected === EVERYTHING
  ? tests.map(test => fileOf({ test }))
  : selected.split(' ')

const plan = ({ selected }: { selected: string }) => {
  const files = filesOf({ selected })

  if (files.some(file => /\s/.test(file))) {
    return { 1: EVERYTHING }
  }

  const known: Record<string, number> = JSON.parse(readFileSync(
    DURATIONS,
    'utf8',
  ))
  const usual = sum({ numbers: Object.values(known) }) / Math.max(
    1,
    Object.keys(known).length,
  )

  const secondsOf = ({ file }: { file: string }) => {
    const seconds = known[file] ?? usual

    return file.startsWith(BROWSER_TESTS) ? seconds : seconds / INTEGRATION_FILES_AT_ONCE
  }

  const total = sum({ numbers: files.map(file => secondsOf({ file })) })
  const count = Math.max(
    1,
    Math.ceil(total / PART_SECONDS),
  )
  const parts = Array.from(
    { length: count },
    () => ({
      seconds: 0,
      files: [] as string[],
    }),
  )
  const longestFirst = files.toSorted((
    left,
    right,
  ) => secondsOf({ file: right }) - secondsOf({ file: left }))

  for (const file of longestFirst) {
    const lightest = parts.reduce((
      least,
      part,
    ) => part.seconds < least.seconds ? part : least)
    lightest.files.push(file)
    lightest.seconds += secondsOf({ file })
  }

  return Object.fromEntries(parts.map((
    part,
    index,
  ) => [
    index + 1,
    part.files.join(' '),
  ]))
}

const readReports = ({ folder }: { folder: string }): PartReport[] => readdirSync(folder).sort()
  .map(name => ({
    part: name.slice(name.lastIndexOf('-') + 1),
    report: JSON.parse(readFileSync(
      `${folder}/${name}/first.json`,
      'utf8',
    )),
  }))

const fileName = ({ file }: { file: FileReport }) => relative(
  process.cwd(),
  file.name,
)

const problems = ({
  selected,
  reports,
}: {
  selected: string
  reports: PartReport[]
}) => {
  const expected = filesOf({ selected })
  const ran = reports.flatMap(({ report }) => report.testResults.map(file => fileName({ file })))

  return [
    ...expected.filter(file => !ran.includes(file)).map(file => `${file} ran in no part`),
    ...ran.filter((
      file,
      index,
    ) => ran.indexOf(file) !== index).map(file => `${file} ran more than once`),
    ...ran.filter(file => !expected.includes(file)).map(file => `${file} was not chosen for this run`),
  ]
}

const testCount = ({ report }: { report: Report }) => {
  const counts = report.testResults.map(file => file.assertionResults.length)

  return sum({ numbers: counts })
}

const minutesOf = ({ report }: { report: Report }) => {
  const end = Math.max(...report.testResults.map(file => file.endTime))

  return ((end - report.startTime) / MS_PER_SECOND / SECONDS_PER_MINUTE).toFixed(1)
}

const summaryOf = ({ reports }: { reports: PartReport[] }) => {
  const rows = reports.map(({
    part,
    report,
  }) => `| ${part} | ${report.testResults.length} | ${testCount({ report })} | ${minutesOf({ report })} |`)
  const files = sum({ numbers: reports.map(({ report }) => report.testResults.length) })
  const count = sum({ numbers: reports.map(({ report }) => testCount({ report })) })
  const total = `${files} test files with ${count} tests, each file in exactly one part.`

  const table = [
    '| Part | Test files | Tests | Minutes |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n')

  return `## Test parts\n\n${total}\n\n${table}\n`
}

const durationsOf = ({ reports }: { reports: PartReport[] }) => {
  const files = reports.flatMap(({ report }) => report.testResults)
  const entries = files.map((file): [string, number] => [
    fileName({ file }),
    Math.ceil((file.endTime - file.startTime) / MS_PER_SECOND),
  ])

  return Object.fromEntries(entries.sort((
    [left],
    [right],
  ) => left < right ? -1 : 1))
}

const [
  command,
  argument,
  selected = EVERYTHING,
] = process.argv.slice(2)

if (command === 'plan') {
  const parts = plan({ selected: argument })
  const others = Object.keys(parts).filter(part => part !== '1')

  console.log(`parts=${JSON.stringify(parts)}\nothers=${JSON.stringify(others)}`)
} else if (command === 'check') {
  const reports = readReports({ folder: argument })
  const found = problems({
    selected,
    reports,
  })

  if (found.length > 0) {
    throw new Error(`The parts did not run each test file once:\n${found.join('\n')}`)
  }

  const summary = summaryOf({ reports })
  const summaryFile = process.env.GITHUB_STEP_SUMMARY
  console.log(summary)

  if (summaryFile) {
    appendFileSync(
      summaryFile,
      summary,
    )
  }
} else if (command === 'durations') {
  const durations = durationsOf({ reports: readReports({ folder: argument }) })
  writeFileSync(
    DURATIONS,
    `${JSON.stringify(
      durations,
      null,
      2,
    )}\n`,
  )
} else {
  throw new Error('Use plan <tests>, check <reports> [<tests>] or durations <reports>')
}

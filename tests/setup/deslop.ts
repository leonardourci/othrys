import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeRecord } from './fixtures/write-record.ts'

// Files that deslop 0.7 wrote in real runs, cut to one entry per list and with other folders, branches and commits.
const PASSED_WITH_QUESTIONS = {
  status: 'passed',
  step: 'proof',
  cost: {
    calls: [
      {
        call: 'review',
        provider: 'codex',
        tokens: {
          in: 80001,
          cached: 848512,
          out: 3986,
        },
        usd: null,
      },
    ],
    total: {
      tokens: {
        in: 80001,
        cached: 848512,
        out: 3986,
      },
      usd: null,
      partial: true,
    },
  },
  questions: {
    open: 5,
    blockers: 2,
  },
}
const FAILED_CHECK = {
  status: 'failed',
  step: 'check-fix 1',
  error: {
    code: 'NO_FIX',
    message: 'Agent made no changes for the failed checks',
  },
}
const FAILED_CHECKS = [
  {
    name: 'typecheck',
    ok: true,
    log: '/copy/.deslop/runs/id/checks-0-2.log',
    failures: [],
  },
  {
    name: 'tests',
    ok: false,
    log: '/copy/.deslop/runs/id/checks-0-3.log',
    failures: [
      {
        test: 'reserves the measured header above both steps',
        message: '1 failed',
        excerpt: '1 failed',
      },
    ],
  },
]
const RUNS = {
  running: {
    run: {
      status: 'running',
      step: 'checks',
    },
    checks: undefined,
  },
  passed: {
    run: {
      status: 'passed',
      step: 'proof',
      questions: {
        open: 0,
        blockers: 0,
      },
    },
    checks: [],
  },
  asking: {
    run: PASSED_WITH_QUESTIONS,
    checks: [],
  },
  failed: {
    run: FAILED_CHECK,
    checks: FAILED_CHECKS,
  },
}

// Later than the start of any test process, so a run with the test's own process number counts as alive.
const STARTED_AT = '2099-01-01T10:00:00.000Z'

interface WrittenRun {
  id: string
  record: string
  questions: string
}

// Writes what deslop leaves behind for one run: its run file in the checkout and its review file in the home.
export function deslopRun({
  checkout,
  branch,
  kind,
  id = randomUUID(),
  head,
  number,
  pid = process.pid,
  startedAt = STARTED_AT,
  updatedAt = startedAt,
}: {
  checkout: string
  branch: string
  kind: keyof typeof RUNS
  id?: string
  head?: string
  number?: number
  pid?: number
  startedAt?: string
  updatedAt?: string
}): WrittenRun {
  const {
    run,
    checks,
  } = RUNS[kind]
  const folder = join(
    homedir(),
    '.deslop',
    'repos',
    'o--shop',
    'reviews',
    encodeURIComponent(branch),
  )
  const record = join(
    folder,
    `2026-12-26-${id}.json`,
  )
  const questions = join(
    folder,
    'questions.md',
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  writeFileSync(
    record,
    checks ? JSON.stringify({
      id,
      date: startedAt,
      repo: checkout,
      branch,
      pr: number,
      mode: 'run',
      verdict: run.status,
      initialHead: head,
      head,
      checks,
      commits: [],
      findings: '',
    }) : '',
  )
  const file = join(
    checkout,
    '.deslop',
    'runs',
    id,
    'run.json',
  )
  mkdirSync(
    dirname(file),
    { recursive: true },
  )
  writeRecord({
    file,
    content: JSON.stringify({
      id,
      pid,
      startedAt,
      updatedAt,
      record,
      ...run,
      ...'questions' in run ? {
        questions: {
          ...run.questions,
          file: questions,
        },
      } : {},
    }),
  })

  return {
    id,
    record,
    questions,
  }
}

// The number of a process that has just ended.
export function endedProcess(): number {
  return spawnSync('true').pid
}

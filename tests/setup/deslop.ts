import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeRecord } from './fixtures/write-record.ts'

// KEEP: files that deslop 0.7 wrote in real runs, cut to one entry per list and with other folders, branches and commits.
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
const FINDINGS = `Fixed: src/cart.ts:12 the total was counted twice.
  Now one place adds it up.
Question [blocker] src/link.ts:88 A lost connection drops the turn. Send it again, or mark it as cut?
Kept: src/price.ts:3 the comment, the PR lists it.
`

const questionsFile = ({
  branch,
  run,
}: {
  branch: string
  run: string
}) => `# deslop questions: ${branch}
<!-- first commit: 7a5d98476c03f6d911c49a46748ef2a17c7f7df9 -->

<!-- Write your decision under Answer:, then run deslop answer. -->

## Q1 [later] applied
File: src/old.ts:1
Asked: 2026-12-20, run an-older-run
Question: Something settled long ago?
Recommendation: A
Answer: applied

## Q2 [blocker] open
File: src/link.ts:88
Asked: 2026-12-26, run ${run}
Question: A lost connection drops the turn. Send it again, or mark it as cut?
Options: A) send it again B) mark it as cut
Recommendation: A, because the turn carries its own ID.
Answer:

## Q3 [later] open
File: src/start.ts:21
Asked: 2026-12-26, run ${run}
Question: Should a change apply without a restart?
Options: A) yes B) no
Recommendation: B, nobody changes it while agents run.
Answer: keep it
`
const RUNS = {
  running: {
    run: {
      status: 'running',
      step: 'checks',
    },
    checks: undefined,
  },
  reviewed: {
    run: {
      status: 'running',
      step: 'checks',
    },
    checks: [],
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
  unchecked: {
    run: {
      status: 'failed',
      step: 'ci',
      error: {
        code: 'CI_REQUIRED',
        message: 'Required CI has not run on 170b03bec9130017db6570800c9ca1545a2d4b92: refs/heads/the-cart on origin is at a7b4dec3594496cb1f8ecb030fa41380a223566c. The review did not fail; push this commit to that ref and rerun deslop',
      },
    },
    checks: [],
  },
}

const STARTED_AFTER_EVERY_PROCESS = '2099-01-01T10:00:00.000Z'

interface WrittenRun {
  id: string
  record: string
  questions: string
}

export function deslopRun({
  checkout,
  repository = 'o--shop',
  branch,
  kind,
  id = randomUUID(),
  head,
  number,
  pid = process.pid,
  startedAt = STARTED_AFTER_EVERY_PROCESS,
  updatedAt = startedAt,
}: {
  checkout: string
  repository?: string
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
    repository,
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
      error: 'error' in run ? run.error : undefined,
      initialHead: head,
      head,
      checks,
      commits: [],
      findings: kind === 'asking' ? FINDINGS : '',
    }) : '',
  )

  if (kind === 'asking') {
    writeFileSync(
      questions,
      questionsFile({
        branch,
        run: id,
      }),
    )
  }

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

export function endedProcess(): number {
  return spawnSync('true').pid
}

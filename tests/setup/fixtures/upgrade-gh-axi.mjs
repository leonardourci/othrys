#!/usr/bin/env node
import { appendFileSync, cpSync, readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(
  process.env.OTHRYS_FAKE_UPGRADE_ARTIFACT,
  'utf8',
))
const args = process.argv.slice(2)
appendFileSync(
  config.calls,
  `${JSON.stringify(args)}\n`,
)

const fail = ({ code }) => {
  console.log(`error: ${config.message ?? 'simulated GitHub failure'}\ncode: ${code}`)
  process.exit(1)
}

const payload = ({ value }) => console.log(`payload: ${JSON.stringify(JSON.stringify(value))}`)

if (config.error) {
  fail({ code: config.error })
}

if (args[0] === 'api') {
  if (args[1].includes('/runs?')) {
    payload({
      value: {
        workflow_runs: config.runs ?? [
          {
            id: 123,
            head_sha: config.commit,
            head_branch: 'main',
            event: 'push',
            path: '.github/workflows/build.yml',
            conclusion: 'success',
          },
        ],
      },
    })
  } else if (args[1].includes('/actions/artifacts?')) {
    payload({
      value: {
        artifacts: (config.artifacts ?? []).map(artifact => ({
          ...artifact,
          workflow_run: artifact.workflow_run ?? { id: 123 },
        })),
      },
    })
  } else if (/\/actions\/runs\/\d+$/.test(args[1])) {
    const id = Number(args[1].split('/').pop())
    const run = config.runs?.find(run => run.id === id)

    if (!run) {
      fail({ code: 'NOT_FOUND' })
    }

    payload({ value: run })
  } else if (args[1].endsWith('/artifacts')) {
    if (config.listError) {
      fail({ code: config.listError })
    }

    const expired = Boolean(config.expired) || args[1].endsWith(`/runs/${config.expiredRunId}/artifacts`)

    payload({
      value: {
        artifacts: config.artifacts ?? [
          {
            name: `othrys-build-${config.commit}`,
            expired,
          },
        ],
      },
    })
  } else {
    throw new Error(`Unexpected API request: ${args}`)
  }
} else if (args[0] === 'run' && args[1] === 'download') {
  if (config.downloadError) {
    fail({ code: config.downloadError === true ? 'UNKNOWN' : config.downloadError })
  }

  const name = args[args.indexOf('--name') + 1]
  const runDirectories = config.artifactDirectoriesByRun?.[args[2]]
  const source = runDirectories?.[name] ?? config.artifactDirectories?.[name] ?? config.assets

  cpSync(
    source,
    args[args.indexOf('--dir') + 1],
    { recursive: true },
  )
} else {
  throw new Error(`Unexpected command: ${args}`)
}

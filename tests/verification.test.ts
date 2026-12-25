// Runs for: .github
// Holds: which local commands, CI checks and review instructions a change's paths select, how the test files are shared over CI parts, the check that each ran once and the wait for every part, which edits keep the code fingerprint, the CI Tests step that runs failed tests once more and names the ones that then pass, and the staged build.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { afterEach, expect, test } from 'vitest'
import { git } from './setup/upgrade.ts'
import { stagedBuild } from '#upgrade/staged-build.ts'
import { ESLint } from 'eslint'

const temporaryFolders: string[] = []
const CHILD_PROCESS_TIMEOUT_MS = 30_000

test(
  'web lint rejects one-off styles and unsorted classes while accepting tokens and runtime geometry',
  async () => {
    const linter = new ESLint()
    const cases = [
      {
        source: 'classList.add("w-[317px]")',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: 'element.classList.add("w-[317px]")',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: 'element.style.width = `${measuredWidth}px`',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'element["style"].width = "317px"',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'applyRuntimeStyle({ element, values: { left: 317 } })',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'applyRuntimeStyle({ element, "values": { left: 317 } })',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'applyRuntimeStyle({ element, values: { left: -317 } })',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'applyRuntimeStyle({ element, values: { left: `317px` } })',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div className="text-sm/[17px]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className={`text-sm/[${height}px]`} />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div style={runtimeStyle({ left: -317 })} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div style={runtimeStyle({ left: +317 })} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div style={runtimeStyle({ left: `317px` })} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'const itemClassName = "text-ink flex"; <div className={itemClassName} />',
        rule: 'better-tailwindcss/enforce-consistent-class-order',
      },
      {
        source: '<Tooltip anchorClassName="w-[317px]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className={`w-[${width}px]`} />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className={`[width:${width}px]`} />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<Tooltip anchorClassName="text-ink flex" />',
        rule: 'better-tailwindcss/enforce-consistent-class-order',
      },
      {
        source: '<div className="bg-[#123456]/50" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="w-[317px]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="hover:w-[317px]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="[color:red]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="[--card2_width:317px]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="![color:red]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div className="[grid-template-columns:[start]_1fr_[end]]" />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: 'const ITEM_CLASSES = "w-[317px]"; <div className={ITEM_CLASSES} />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: 'const narrow = "w-[317px]"; <div className={narrow} />',
        rule: 'better-tailwindcss/no-restricted-classes',
      },
      {
        source: '<div style={{ width: 317 }} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div style="width: 317px" />',
        rule: 'no-restricted-syntax',
      },
      {
        source: 'const style = { width: 317 }; <div style={style} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div style={runtimeStyle({ width: 317 })} />',
        rule: 'no-restricted-syntax',
      },
      {
        source: '<div className="text-ink flex" />',
        rule: 'better-tailwindcss/enforce-consistent-class-order',
      },
    ]

    for (const {
      source,
      rule,
    } of cases) {
      const reports = await linter.lintText(
        source,
        { filePath: 'apps/web/src/shared/ui/lint-policy.tsx' },
      )
      const messages = reports.flatMap(report => report.messages)
      expect(
        messages.map(message => message.ruleId),
        source,
      ).toContain(rule)
    }

    const valid = 'const width = window.innerWidth; const element = document.createElement("div"); applyRuntimeStyle({ element, values: { width, maxHeight: width } }); element.classList.add("flex", "text-ink"); <div className="flex w-floating-card text-ink hover:text-gold [&>span]:truncate" style={runtimeStyle({ width, left: -width, top: +width, fontSize: `${width}px` })} />'
    const reports = await linter.lintText(
      valid,
      { filePath: 'apps/web/src/shared/ui/lint-policy.tsx' },
    )
    const policyRules = new Set([
      'better-tailwindcss/no-restricted-classes',
      'better-tailwindcss/enforce-consistent-class-order',
      'no-restricted-syntax',
    ])
    const messages = reports.flatMap(report => report.messages)
    const violations = messages.filter(message =>
      message.fatal || (message.ruleId !== null && policyRules.has(message.ruleId)))
    expect(violations).toEqual([])
  },
)

afterEach(() => {
  for (const folder of temporaryFolders.splice(0)) {
    rmSync(
      folder,
      {
        recursive: true,
        force: true,
      },
    )
  }
})

const require = createRequire(import.meta.url)
const selectorPath = require.resolve('deslop/src/config.ts')
const selectorModule = pathToFileURL(selectorPath).href
const {
  select,
  validateConfig,
  instructionsFor,
} = await import(selectorModule)
const policyRoot = fileURLToPath(new URL(
  '..',
  import.meta.url,
))
const config = validateConfig({
  root: policyRoot,
  config: JSON.parse(readFileSync(
    join(
      policyRoot,
      'deslop.config.json',
    ),
    'utf8',
  )),
})

test(
  'the shared verifier selects CI checks and Othrys review instructions',
  () => {
    expect(config.fallbackLint).toBe(false)

    const cases = [
      {
        path: 'apps/server/core/server.ts',
        commands: ['format'],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'apps/vitals/src/main.rs',
        commands: ['vitals'],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'apps/hook/Cargo.lock',
        commands: ['hook'],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'docs/testing.md',
        commands: [],
        instructions: [
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'skills/othrys-use-cli/SKILL.md',
        commands: [],
        instructions: [
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'tests/access.test.ts',
        commands: ['format'],
        instructions: [
          'audit-tests',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: 'apps/web/src/chat/titan-chat.tsx',
        commands: ['format'],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
          'write-front-end',
        ],
      },
      {
        path: 'src/example/fixtures/input.md',
        commands: ['format'],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
        ],
      },
      {
        path: '.github/workflows/tests.yml',
        commands: [],
        instructions: [
          'review-code',
          'audit-tests',
          'kill-ai-slop',
          'project',
          'follow-conventions',
          'write-ci-workflow',
        ],
      },
    ]

    for (const {
      path,
      commands,
      instructions,
    } of cases) {
      const selected = select({
        config,
        paths: [path],
      })
      expect(
        selected.commands,
        path,
      ).toEqual(commands)
      expect(
        selected.instructions,
        path,
      ).toEqual(expect.arrayContaining(instructions))
      expect(
        selected.instructions,
        path,
      ).toHaveLength(instructions.length)
    }

    const selected = select({
      config,
      paths: [
        'docs/testing.md',
        'tests/access.test.ts',
        'apps/web/src/chat/titan-chat.tsx',
        '.github/workflows/tests.yml',
      ],
    })
    expect(selected.commands).toEqual(['format'])
    expect(selected.checks).toEqual(expect.arrayContaining([
      'Test scope',
      'Lint, build and tests',
    ]))
    expect(selected.instructions).toEqual(expect.arrayContaining([
      'project',
      'follow-conventions',
      'review-code',
      'audit-tests',
      'kill-ai-slop',
      'write-front-end',
      'write-ci-workflow',
    ]))
    const reviewText = instructionsFor({
      root: policyRoot,
      config,
      selection: selected,
    })

    for (const file of [
      'AGENTS.md',
      '.agents/skills/follow-conventions/SKILL.md',
      '.agents/skills/write-front-end/SKILL.md',
      '.agents/skills/write-ci-workflow/SKILL.md',
    ]) {
      expect(reviewText).toContain(readFileSync(
        join(
          policyRoot,
          file,
        ),
        'utf8',
      ))
    }
  },
)

const writeTestMap = ({ root }: { root: string }) => {
  const files = {
    'package.json': JSON.stringify({ type: 'module' }),
    'scripts/ci/test-scope.ts': readFileSync(
      join(
        policyRoot,
        'scripts/ci/test-scope.ts',
      ),
      'utf8',
    ),
    'scripts/ci/test-files.ts': readFileSync(
      join(
        policyRoot,
        'scripts/ci/test-files.ts',
      ),
      'utf8',
    ),
    'tests/scope.json': JSON.stringify({
      always: ['basics'],
      everything: ['apps/server/core'],
      browser: ['tests/browser'],
      nothing: ['docs'],
    }),
    'tests/basics.test.ts': '// Runs for: apps/server/core\n',
    'tests/cards.test.ts': '// Runs for: apps/server/tasks, skills\n',
    'tests/release.test.ts': '// Runs for: apps/server/core/version.ts\n',
    'tests/tasks.test.ts': '// Runs for: apps/server/tasks\n',
    'tests/browser/tasks-board.test.ts': '// Runs for: apps/server/tasks\n',
    'apps/server/core/store.ts': '',
    'apps/server/core/version.ts': '',
    'apps/server/tasks/model.ts': '',
    'skills/othrys-use-cli/SKILL.md': '',
    'docs/testing.md': '',
  }

  for (const [
    path,
    text,
  ] of Object.entries(files)) {
    mkdirSync(
      dirname(join(
        root,
        path,
      )),
      { recursive: true },
    )
    writeFileSync(
      join(
        root,
        path,
      ),
      text,
    )
  }
}

const readWorkflow = ({ file }: { file: string }) => parse(readFileSync(
  new URL(
    `../.github/workflows/${file}`,
    import.meta.url,
  ),
  'utf8',
))
const workflow = readWorkflow({ file: 'tests.yml' })
const scopeStep = workflow.jobs.scope.steps.find((step: { id?: string }) => step.id === 'scope')
const scopeScript = scopeStep.run
const notesScript = workflow.jobs.scope.steps.find((step: { id?: string }) => step.id === 'notes').run

test(
  'every configured CI check names a workflow job',
  () => {
    const vitals = readWorkflow({ file: 'vitals.yml' }).jobs.checks
    const jobNames = [
      ...Object.values<{ name: string }>(workflow.jobs).map(job => job.name),
      ...vitals.strategy.matrix.runner.map((runner: string) => vitals.name.replace(
        '${{ matrix.runner }}',
        runner,
      )),
    ]

    for (const kind of config.kinds) {
      for (const check of kind.checks) {
        expect(jobNames).toContain(check)
      }
    }
  },
)

test(
  'a change of the vitals program waits for its jobs on every system but the one that runs only on main',
  () => {
    const { checks } = select({
      config,
      paths: ['apps/vitals/src/main.rs'],
    })
    const {
      runner,
      exclude: [onlyOnMain],
    } = readWorkflow({ file: 'vitals.yml' }).jobs.checks.strategy.matrix
    const onPullRequests = runner.filter((name: string) => !onlyOnMain.runner.includes(`'${name}'`))
    expect(onPullRequests).toHaveLength(runner.length - 1)
    expect(checks.filter((check: string) => check.startsWith('Vitals on '))).toEqual(onPullRequests.map((name: string) => `Vitals on ${name}`))
  },
)

test.each([
  {
    name: 'ordinary docs',
    paths: [
      'docs/testing.md',
      '.github/workflows/README.md',
    ],
    output: 'tests=none\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'docs with quoted or multiline filenames',
    paths: [
      'docs/naïve.md',
      'docs/line\nbreak.md',
      'docs/"quoted".md',
    ],
    output: 'tests=none\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'source',
    paths: ['src/new.ts'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'test-only changes',
    paths: ['tests/access.test.ts'],
    output: 'tests=tests/access.test.ts tests/basics.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a test filename with whitespace',
    paths: ['tests/access policy.test.ts'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a feature folder with docs',
    paths: [
      'apps/server/tasks/model.ts',
      'docs/tasks.md',
      'README.md',
    ],
    output: 'tests=tests/basics.test.ts tests/browser/tasks-board.test.ts tests/cards.test.ts tests/tasks.test.ts\nvoice=false\nhooks=false\n',
    summary: [
      '| `tests/basics.test.ts` | always runs |',
      '| `tests/cards.test.ts` | `apps/server/tasks/model.ts` |',
      '| `tests/browser/tasks-board.test.ts` | `apps/server/tasks/model.ts` |',
    ],
    status: 0,
  },
  {
    name: 'shared code',
    paths: [
      'apps/server/tasks/model.ts',
      'apps/server/core/store.ts',
    ],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    summary: [
      '`apps/server/core/store.ts` is shared code (`apps/server/core`)',
      '- `tests/cards.test.ts`',
    ],
    status: 0,
  },
  {
    name: 'a file that a test names more exactly than its folder',
    paths: ['apps/server/core/version.ts'],
    output: 'tests=tests/basics.test.ts tests/release.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'code that every browser test uses',
    paths: ['tests/browser/page.ts'],
    output: 'tests=tests/basics.test.ts tests/browser/tasks-board.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'feature Markdown chooses no tests',
    paths: [
      'apps/server/tasks/README.md',
      'tests/cards.test.ts',
    ],
    output: 'tests=tests/basics.test.ts tests/cards.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a push to main',
    paths: ['apps/server/tasks/model.ts'],
    push: true,
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'shared test setup',
    paths: ['tests/setup/othrys.ts'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'test configuration',
    paths: ['vitest.config.ts'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'hidden configuration',
    paths: ['.coderabbit.yaml'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'source mixed with docs',
    paths: [
      'docs/testing.md',
      'src/new.ts',
    ],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'workflow',
    paths: ['.github/workflows/example.yml'],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'shipped skills',
    paths: ['skills/othrys-use-cli/SKILL.md'],
    output: 'tests=tests/basics.test.ts tests/cards.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'fixture Markdown',
    paths: ['skills/othrys-use-cli/fixtures/input.md'],
    output: 'tests=tests/basics.test.ts tests/cards.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'check requirement without local commands or ciRequired',
    paths: ['docs/testing.md'],
    checkOnly: true,
    output: 'tests=tests/basics.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'code renamed into docs',
    paths: [],
    rename: true,
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'empty diff',
    paths: [],
    output: '',
    status: 1,
  },
  {
    name: 'unavailable config',
    paths: ['docs/testing.md'],
    missingConfig: true,
    output: '',
    status: 1,
  },
  {
    name: 'unavailable selector',
    paths: ['docs/testing.md'],
    missingSelector: true,
    output: '',
    status: 1,
  },
  {
    name: 'native voice source',
    paths: ['apps/voice-server/src/service.rs'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
    status: 0,
  },
  {
    name: 'native voice lockfile',
    paths: ['apps/voice-server/Cargo.lock'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
    status: 0,
  },
  {
    name: 'voice build options',
    paths: ['scripts/voice-server/portable.env'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
    status: 0,
  },
  {
    name: 'native voice documentation',
    paths: [
      'apps/voice-server/README.md',
      'scripts/voice-server/README.md',
    ],
    output: 'tests=none\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'hook program source',
    paths: ['apps/hook/src/main.rs'],
    output: 'tests=all\nvoice=false\nhooks=true\n',
    status: 0,
  },
  {
    name: 'hook program workflow',
    paths: ['.github/workflows/hook-program.yml'],
    output: 'tests=all\nvoice=false\nhooks=true\n',
    status: 0,
  },
  {
    name: 'native voice workflow',
    paths: ['.github/workflows/tests.yml'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
    status: 0,
  },
  {
    name: 'native release workflow',
    paths: ['.github/workflows/release.yml'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a push of only release notes after a green run',
    paths: [
      'apps/voice-server/src/service.rs',
      'apps/hook/src/main.rs',
    ],
    onlyNotes: true,
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
])(
  'CI scope handles $name from the merge diff',
  ({
    paths,
    rename = false,
    missingConfig = false,
    missingSelector = false,
    checkOnly = false,
    push = false,
    onlyNotes = false,
    output,
    summary = [],
    status,
  }: {
    paths: string[]
    rename?: boolean
    missingConfig?: boolean
    missingSelector?: boolean
    checkOnly?: boolean
    push?: boolean
    onlyNotes?: boolean
    output: string
    summary?: string[]
    status: number
  }) => {
    const runnerTemp = mkdtempSync(join(
      tmpdir(),
      'ci-scope-',
    ))
    temporaryFolders.push(runnerTemp)
    const root = join(
      runnerTemp,
      'repo',
    )
    mkdirSync(
      join(
        root,
        'src',
      ),
      { recursive: true },
    )
    const configPath = join(
      root,
      'deslop.config.json',
    )
    const scopeConfig = JSON.parse(readFileSync(
      join(
        policyRoot,
        'deslop.config.json',
      ),
      'utf8',
    ))

    if (checkOnly) {
      scopeConfig.kinds = [
        {
          name: 'check only',
          match: ['**'],
          commands: [],
          checks: ['Lint, build and tests'],
          instructions: [],
        },
      ]
    }

    writeFileSync(
      configPath,
      JSON.stringify(scopeConfig),
    )
    writeFileSync(
      join(
        root,
        'src/old.ts',
      ),
      'export {}\n',
    )
    writeTestMap({ root })
    git({
      cwd: root,
      args: [
        'init',
        '--initial-branch=main',
      ],
    })
    git({
      cwd: root,
      args: [
        'add',
        '.',
      ],
    })
    git({
      cwd: root,
      args: [
        'commit',
        '-m',
        'base',
      ],
    })
    git({
      cwd: root,
      args: [
        'switch',
        '-c',
        'change',
      ],
    })

    for (const path of paths) {
      mkdirSync(
        dirname(join(
          root,
          path,
        )),
        { recursive: true },
      )
      writeFileSync(
        join(
          root,
          path,
        ),
        'fixture\n',
      )
    }

    if (rename) {
      mkdirSync(
        join(
          root,
          'docs',
        ),
        { recursive: true },
      )
      git({
        cwd: root,
        args: [
          'mv',
          'src/old.ts',
          'docs/renamed.md',
        ],
      })
    }

    if (missingConfig) {
      rmSync(configPath)
    }

    git({
      cwd: root,
      args: [
        'add',
        '-A',
      ],
    })
    git({
      cwd: root,
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'change',
      ],
    })
    git({
      cwd: root,
      args: [
        'switch',
        'main',
      ],
    })
    git({
      cwd: root,
      args: [
        'merge',
        '--no-ff',
        'change',
        '-m',
        'merge',
      ],
    })
    const modules = join(
      runnerTemp,
      'deslop-scope/node_modules',
    )
    mkdirSync(
      modules,
      { recursive: true },
    )
    symlinkSync(
      fileURLToPath(new URL(
        missingSelector ? '../missing-selector' : '../node_modules/deslop',
        import.meta.url,
      )),
      join(
        modules,
        'deslop',
      ),
    )
    const outputPath = join(
      runnerTemp,
      'output',
    )
    const summaryPath = join(
      runnerTemp,
      'summary.md',
    )
    const result = spawnSync(
      '/bin/bash',
      [
        '-e',
        '-o',
        'pipefail',
        '-c',
        scopeScript,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
        env: {
          ...process.env,
          RUNNER_TEMP: runnerTemp,
          GITHUB_OUTPUT: outputPath,
          GITHUB_STEP_SUMMARY: summaryPath,
          GITHUB_EVENT_NAME: push ? 'push' : 'pull_request',
          ONLY_NOTES: String(onlyNotes),
        },
      },
    )
    expect(
      result.status,
      result.stderr,
    ).toBe(status)
    expect(result.stdout).toBe(output)
    expect(existsSync(outputPath) ? readFileSync(
      outputPath,
      'utf8',
    ) : '').toBe(output)

    for (const line of summary) {
      expect(readFileSync(
        summaryPath,
        'utf8',
      )).toContain(line)
    }
  },
)

test.each([
  {
    name: 'a renamed note after a green run',
    earlier: ['success'],
    only: true,
  },
  {
    name: 'a renamed note after a failed run',
    earlier: ['failure'],
    only: false,
  },
  {
    name: 'a renamed note without an earlier run',
    earlier: [],
    only: false,
  },
  {
    name: 'a renamed note when only another pull request with the same commit passed',
    earlier: [
      'success',
      '',
    ],
    only: false,
  },
  {
    name: 'a renamed note together with code after a green run',
    code: true,
    earlier: ['success'],
    only: false,
  },
  {
    name: 'an earlier commit that is gone',
    gone: true,
    earlier: ['success'],
    only: false,
  },
])(
  'CI runs nothing again only for release notes pushed after a green run, wherever main is: $name',
  ({
    code = false,
    gone = false,
    earlier,
    only,
  }: {
    code?: boolean
    gone?: boolean
    earlier: string[]
    only: boolean
  }) => {
    const folder = mkdtempSync(join(
      tmpdir(),
      'ci-notes-',
    ))
    temporaryFolders.push(folder)
    const root = join(
      folder,
      'repo',
    )
    const origin = join(
      folder,
      'origin',
    )
    const bin = join(
      folder,
      'bin',
    )
    mkdirSync(
      join(
        root,
        'changelog/next',
      ),
      { recursive: true },
    )
    mkdirSync(bin)
    const run = ({ args }: { args: string[] }) => git({
      cwd: root,
      args,
    })

    const commit = ({ files }: { files: Record<string, string> }) => {
      for (const [
        path,
        text,
      ] of Object.entries(files)) {
        writeFileSync(
          join(
            root,
            path,
          ),
          text,
        )
      }

      run({
        args: [
          'add',
          '-A',
        ],
      })
      run({
        args: [
          'commit',
          '-m',
          'change',
        ],
      })
    }

    run({
      args: [
        'init',
        '--initial-branch=main',
      ],
    })
    commit({ files: { 'code.ts': 'first\n\n\n\nlast\n' } })
    run({
      args: [
        'switch',
        '-c',
        'change',
      ],
    })
    commit({
      files: {
        'code.ts': 'first\n\n\n\nlast changed\n',
        'changelog/next/2026-01-05-1-note.md': 'A note\n',
      },
    })
    const before = run({
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    run({
      args: [
        'mv',
        'changelog/next/2026-01-05-1-note.md',
        'changelog/next/2026-01-06-1-note.md',
      ],
    })
    commit({ files: code ? { 'code.ts': 'first\n\n\n\nlast changed again\n' } : {} })
    run({
      args: [
        'switch',
        'main',
      ],
    })
    commit({ files: { 'code.ts': 'first on main\n\n\n\nlast\n' } })
    run({
      args: [
        'merge',
        '--no-ff',
        'change',
        '-m',
        'merge',
      ],
    })
    run({
      args: [
        'clone',
        '--bare',
        root,
        origin,
      ],
    })
    run({
      args: [
        'remote',
        'add',
        'origin',
        origin,
      ],
    })
    writeFileSync(
      join(
        bin,
        'gh',
      ),
      `#!/bin/sh
for filter; do :; done
case "$*" in
  "run list --workflow tests.yml "*"--commit ${before} "*) echo '${JSON.stringify(earlier.map(conclusion => ({ conclusion })))}' | jq "$filter" ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`,
      { mode: 0o755 },
    )
    const outputPath = join(
      folder,
      'output',
    )
    const result = spawnSync(
      '/bin/bash',
      [
        '-e',
        '-o',
        'pipefail',
        '-c',
        notesScript,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          BEFORE: gone ? '1'.repeat(before.length) : before,
          GITHUB_OUTPUT: outputPath,
        },
      },
    )
    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(readFileSync(
      outputPath,
      'utf8',
    )).toBe(`only=${only}\n`)
  },
)

test(
  'the check of the test scope names a test file without its line, and folders and tests that are gone',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'test-scope-',
    ))
    temporaryFolders.push(root)
    writeTestMap({ root })

    const check = () => spawnSync(
      process.execPath,
      [
        'scripts/ci/test-scope.ts',
        '--check',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
      },
    )
    const clean = check()
    expect(
      clean.status,
      clean.stderr,
    ).toBe(0)

    for (const [
      file,
      text,
    ] of [
        [
          'tests/new.test.ts',
          "import { test } from 'vitest'\n// Runs for: apps/server/tasks\n",
        ],
        [
          'tests/browser/moved.test.ts',
          '// Runs for: apps/server/gone\n',
        ],
      ]) {
      writeFileSync(
        join(
          root,
          file,
        ),
        text,
      )
    }

    rmSync(join(
      root,
      'tests/basics.test.ts',
    ))
    rmSync(
      join(
        root,
        'docs',
      ),
      { recursive: true },
    )
    const result = check()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')
      .sort()).toEqual([
      'tests/browser/moved.test.ts runs for apps/server/gone, which does not exist',
      'tests/new.test.ts does not say which changes it runs for: start it with a line such as "// Runs for: apps/server/tasks, apps/web/src/tasks"',
      'tests/scope.json names basics, which is no test file',
      'tests/scope.json names docs, which does not exist',
    ])
  },
)

const fingerprintScript = workflow.jobs.scope.steps.find((step: { id?: string }) => step.id === 'fingerprint').run

test(
  'CI fingerprint ignores changelog notes and unrelated base changes but follows the pull request\'s own changes, where they are and the tests chosen for them',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'ci-fingerprint-',
    ))
    temporaryFolders.push(root)
    const run = ({ args }: { args: string[] }) => git({
      cwd: root,
      args,
    })

    const commit = ({
      branch,
      files = {},
      moves = {},
    }: {
      branch: string
      files?: Record<string, string>
      moves?: Record<string, string>
    }) => {
      run({
        args: [
          'switch',
          branch,
        ],
      })

      for (const [
        path,
        text,
      ] of Object.entries(files)) {
        mkdirSync(
          dirname(join(
            root,
            path,
          )),
          { recursive: true },
        )
        writeFileSync(
          join(
            root,
            path,
          ),
          text,
        )
      }

      for (const [
        from,
        to,
      ] of Object.entries(moves)) {
        run({
          args: [
            'mv',
            from,
            to,
          ],
        })
      }

      run({
        args: [
          'add',
          '-A',
        ],
      })
      run({
        args: [
          'commit',
          '--allow-empty',
          '-m',
          'change',
        ],
      })
    }

    const fingerprint = ({ tests = 'all' }: { tests?: string } = {}) => {
      run({
        args: [
          'switch',
          '--detach',
          'main',
        ],
      })
      run({
        args: [
          'merge',
          '--no-ff',
          '--no-edit',
          'change',
        ],
      })
      const output = join(
        root,
        '.git/fingerprint-output',
      )
      const result = spawnSync(
        '/bin/bash',
        [
          '-e',
          '-o',
          'pipefail',
          '-c',
          fingerprintScript,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: CHILD_PROCESS_TIMEOUT_MS,
          env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            TESTS: tests,
          },
        },
      )
      expect(
        result.status,
        result.stderr,
      ).toBe(0)
      const value = /^fingerprint=(.*)$/m.exec(readFileSync(
        output,
        'utf8',
      ))?.[1]
      rmSync(output)

      return value
    }

    run({
      args: [
        'init',
        '--initial-branch=main',
      ],
    })
    run({
      args: [
        'commit',
        '--allow-empty',
        '-m',
        'start',
      ],
    })
    commit({
      branch: 'main',
      files: { 'src/base.ts': 'export const base = 1\n' },
    })
    run({
      args: [
        'branch',
        'change',
      ],
    })
    commit({
      branch: 'change',
      files: { 'changelog/next/2026-12-21-7-note.md': '## Internal\n' },
    })
    expect(fingerprint()).toBe('')

    commit({
      branch: 'change',
      files: { 'src/feature.ts': 'export const feature = 1\n' },
    })
    const tested = fingerprint()
    expect(tested).toMatch(/^[0-9a-f]{40}$/)
    expect(fingerprint({ tests: 'tests/basics.test.ts' })).not.toBe(tested)

    commit({
      branch: 'change',
      moves: { 'changelog/next/2026-12-21-7-note.md': 'changelog/next/2026-12-22-7-note.md' },
    })
    commit({
      branch: 'main',
      files: { 'src/other.ts': 'export const other = 1\n' },
    })
    expect(fingerprint()).toBe(tested)

    run({
      args: [
        'switch',
        'change',
      ],
    })
    run({
      args: [
        'merge',
        '--no-edit',
        'main',
      ],
    })
    expect(fingerprint()).toBe(tested)

    commit({
      branch: 'change',
      files: { 'src/feature.ts': 'export const feature = 2\n' },
    })
    expect(fingerprint()).not.toBe(tested)

    const block = 'if (ready) {\n  start()\n}\n'
    const stopped = block.replace(
      'start',
      'stop',
    )
    commit({
      branch: 'main',
      files: { 'src/blocks.ts': `${block}\n${block}` },
    })
    run({
      args: [
        'switch',
        'change',
      ],
    })
    run({
      args: [
        'merge',
        '--no-edit',
        'main',
      ],
    })
    commit({
      branch: 'change',
      files: { 'src/blocks.ts': `${stopped}\n${block}` },
    })
    const firstBlock = fingerprint()
    commit({
      branch: 'change',
      files: { 'src/blocks.ts': `${block}\n${stopped}` },
    })
    expect(fingerprint()).not.toBe(firstBlock)
  },
)

test(
  'comments and spacing keep the code fingerprint, and anything that can change behaviour gives a new one',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'code-fingerprint-',
    ))
    temporaryFolders.push(root)
    const run = ({ args }: { args: string[] }) => git({
      cwd: root,
      args,
    })

    const commit = ({ files }: { files: Record<string, string> }) => {
      for (const [
        path,
        text,
      ] of Object.entries(files)) {
        writeFileSync(
          join(
            root,
            path,
          ),
          text,
        )
      }

      run({
        args: [
          'add',
          '.',
        ],
      })
      run({
        args: [
          'commit',
          '-m',
          'change',
        ],
      })
    }

    const fingerprint = ({
      files,
      parts = 'all',
    }: {
      files: Record<string, string>
      parts?: string
    }) => {
      run({
        args: [
          'switch',
          '--detach',
          'main',
        ],
      })
      commit({ files })
      const result = spawnSync(
        process.execPath,
        [
          join(
            policyRoot,
            'scripts/ci/code-fingerprint.ts',
          ),
          require.resolve('deslop/package.json'),
          parts,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: CHILD_PROCESS_TIMEOUT_MS,
        },
      )
      expect(
        result.status,
        result.stderr,
      ).toBe(0)

      return result.stdout.trim()
    }

    run({
      args: [
        'init',
        '--initial-branch=main',
      ],
    })
    commit({
      files: {
        'code.ts': 'export const next = (x: number) => {\n  return x\n}\n',
        'style.css': 'a { color: red }\n',
      },
    })
    const tested = fingerprint({ files: { 'code.ts': 'export const next = (x: number) => {\n  // One more.\n  return x + 1\n}\n' } })
    expect(tested).toMatch(/^[0-9a-f]{64}$/)
    expect(fingerprint({ files: { 'code.ts': '/** Adds one. */\nexport const next = (x: number) => {\n\n  return x  +  1 // done\n}\n' } })).toBe(tested)
    expect(fingerprint({ files: { 'code.ts': 'export const next = (x: number) => {\n  return x // same\n}\n' } })).toBe('')
    expect(fingerprint({
      files: {
        'code.ts': 'export const next = (x: number) => {\n  return x + 1\n}\n',
        'guide.md': 'How to add one.\n',
      },
    })).toBe(tested)

    const others: Record<string, string>[] = [
      { 'code.ts': 'export const next = (x: number) => {\n  return x - 1\n}\n' },
      { 'code.ts': 'export const next = (x: number) => {\n  return\n  x + 1\n}\n' },
      { 'code.ts': 'export const next = (x: number) => {\n  return /* @__PURE__ */ x + 1\n}\n' },
      { 'code.ts': 'export const next = (x: number) => {\n  return x +\n}\n' },
      {
        'code.ts': 'export const next = (x: number) => {\n  return x + 1\n}\n',
        'style.css': '/* red */ a { color: red }\n',
      },
    ]

    for (const files of others) {
      expect(
        [
          '',
          tested,
        ],
        JSON.stringify(files),
      ).not.toContain(fingerprint({ files }))
    }

    expect(fingerprint({
      files: { 'code.ts': 'export const next = (x: number) => {\n  return x + 1\n}\n' },
      parts: 'fewer',
    })).not.toBe(tested)

    const spacedText = fingerprint({ files: { 'page.tsx': 'export const Left = ({ name }: { name: string }) => <p>{name} left</p>\n' } })
    expect(fingerprint({ files: { 'page.tsx': 'export const Left = ({ name }: { name: string }) =>  <p>{name} left</p> // shown\n' } })).toBe(spacedText)
    expect(fingerprint({ files: { 'page.tsx': 'export const Left = ({ name }: { name: string }) => <p>{name}left</p>\n' } })).not.toBe(spacedText)
  },
)

const partsRepository = ({
  files,
  durations,
}: {
  files: string[]
  durations: Record<string, number>
}) => {
  const root = mkdtempSync(join(
    tmpdir(),
    'test-parts-',
  ))
  temporaryFolders.push(root)
  const contents = {
    'package.json': JSON.stringify({ type: 'module' }),
    'tests/durations.json': JSON.stringify(durations),
    ...Object.fromEntries(files.map(file => [
      file,
      '',
    ])),
    ...Object.fromEntries([
      'scripts/ci/test-files.ts',
      'scripts/ci/test-parts.ts',
    ].map(path => [
      path,
      readFileSync(
        join(
          policyRoot,
          path,
        ),
        'utf8',
      ),
    ])),
  }

  for (const [
    path,
    text,
  ] of Object.entries(contents)) {
    const target = join(
      root,
      path,
    )
    mkdirSync(
      dirname(target),
      { recursive: true },
    )
    writeFileSync(
      target,
      text,
    )
  }

  return realpathSync(root)
}

const testParts = ({
  root,
  args,
}: {
  root: string
  args: string[]
}) => spawnSync(
  process.execPath,
  [
    'scripts/ci/test-parts.ts',
    ...args,
  ],
  {
    cwd: root,
    encoding: 'utf8',
    timeout: CHILD_PROCESS_TIMEOUT_MS,
    env: {
      ...process.env,
      GITHUB_STEP_SUMMARY: join(
        root,
        'summary.md',
      ),
    },
  },
)

test(
  'the test files are shared over parts by how long they take, and a small choice stays on one machine',
  () => {
    const root = partsRepository({
      files: [
        'tests/browser/slow.test.ts',
        'tests/new.test.ts',
        'tests/quick.test.ts',
        'tests/slow.test.ts',
        'tests/small.test.ts',
      ],
      durations: {
        'tests/browser/slow.test.ts': 350,
        'tests/quick.test.ts': 20,
        'tests/slow.test.ts': 700,
        'tests/small.test.ts': 10,
      },
    })

    const planned = ({ selected }: { selected: string }) => {
      const result = testParts({
        root,
        args: [
          'plan',
          selected,
        ],
      })
      expect(
        result.status,
        result.stderr,
      ).toBe(0)
      const [
        parts,
        others,
      ] = result.stdout.trim().split('\n')

      return {
        parts: JSON.parse(parts.replace(
          'parts=',
          '',
        )),
        others: JSON.parse(others.replace(
          'others=',
          '',
        )),
      }
    }

    const everything = planned({ selected: 'all' })
    const files = Object.values<string>(everything.parts).map(part => part.split(' '))
    expect(everything.others).toEqual([
      '2',
      '3',
    ])
    expect(files.flat().sort()).toEqual([
      'tests/browser/slow.test.ts',
      'tests/new.test.ts',
      'tests/quick.test.ts',
      'tests/slow.test.ts',
      'tests/small.test.ts',
    ])
    expect(files.find(part => part.includes('tests/slow.test.ts'))).not.toContain('tests/browser/slow.test.ts')
    expect(planned({ selected: 'tests/quick.test.ts tests/small.test.ts' })).toEqual({
      parts: { 1: 'tests/quick.test.ts tests/small.test.ts' },
      others: [],
    })
  },
)

test(
  'a slow file does not create empty parts that run the whole suite',
  () => {
    const root = partsRepository({
      files: ['tests/browser/slow.test.ts'],
      durations: { 'tests/browser/slow.test.ts': 900 },
    })
    const result = testParts({
      root,
      args: [
        'plan',
        'all',
      ],
    })

    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(result.stdout.trim()).toBe('parts={"1":"tests/browser/slow.test.ts"}\nothers=[]')
  },
)

test(
  'zero-duration files still fill every planned part',
  () => {
    const root = partsRepository({
      files: [
        'tests/browser/slow.test.ts',
        'tests/a.test.ts',
        'tests/b.test.ts',
      ],
      durations: {
        'tests/browser/slow.test.ts': 900,
        'tests/a.test.ts': 0,
        'tests/b.test.ts': 0,
      },
    })
    const result = testParts({
      root,
      args: [
        'plan',
        'all',
      ],
    })

    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    const parts = JSON.parse(result.stdout.split('\n')[0].replace(
      'parts=',
      '',
    ))
    expect(Object.values(parts).every(part => typeof part === 'string' && part.length > 0)).toBe(true)
  },
)

test(
  'refreshing durations saves repository-relative test paths',
  () => {
    const root = partsRepository({
      files: ['tests/a.test.ts'],
      durations: {},
    })
    const folder = join(
      root,
      'reports/test-report-1',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    writeFileSync(
      join(
        folder,
        'first.json',
      ),
      JSON.stringify({
        startTime: 0,
        testResults: [
          {
            name: '/home/runner/work/othrys/othrys/tests/a.test.ts',
            startTime: 1000,
            endTime: 3500,
            assertionResults: [],
          },
        ],
      }),
    )

    const result = testParts({
      root,
      args: [
        'durations',
        'reports',
      ],
    })
    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(JSON.parse(readFileSync(
      join(
        root,
        'tests/durations.json',
      ),
      'utf8',
    ))).toEqual({
      'tests/a.test.ts': 3,
    })
  },
)

test.each([
  {
    name: 'each file in one part',
    reports: [
      ['tests/a.test.ts'],
      ['tests/browser/b.test.ts'],
    ],
    selected: 'all',
    problem: undefined,
  },
  {
    name: 'a file no part ran',
    reports: [['tests/a.test.ts']],
    selected: 'all',
    problem: 'tests/browser/b.test.ts ran in no part',
  },
  {
    name: 'a file two parts ran',
    reports: [
      ['tests/a.test.ts'],
      [
        'tests/a.test.ts',
        'tests/browser/b.test.ts',
      ],
    ],
    selected: 'all',
    problem: 'tests/a.test.ts ran more than once',
  },
  {
    name: 'a file the run did not choose',
    reports: [
      ['tests/a.test.ts'],
      ['tests/browser/b.test.ts'],
    ],
    selected: 'tests/a.test.ts',
    problem: 'tests/browser/b.test.ts was not chosen for this run',
  },
])(
  'the parts check judges $name',
  ({
    reports,
    selected,
    problem,
  }) => {
    const root = partsRepository({
      files: [
        'tests/a.test.ts',
        'tests/browser/b.test.ts',
      ],
      durations: {},
    })

    for (const [
      index,
      files,
    ] of reports.entries()) {
      const folder = join(
        root,
        `reports/test-report-${index + 1}`,
      )
      mkdirSync(
        folder,
        { recursive: true },
      )
      writeFileSync(
        join(
          folder,
          'first.json',
        ),
        JSON.stringify({
          startTime: 0,
          testResults: files.map(file => ({
            name: `/home/runner/work/othrys/othrys/${file}`,
            startTime: 0,
            endTime: 60_000,
            assertionResults: [
              {},
              {},
            ],
          })),
        }),
      )
    }

    const result = testParts({
      root,
      args: [
        'check',
        'reports',
        selected,
      ],
    })

    if (problem) {
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(problem)

      return
    }

    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(readFileSync(
      join(
        root,
        'summary.md',
      ),
      'utf8',
    )).toContain('2 test files with 4 tests')
  },
)

type Outcome = 'success' | 'failure' | 'cancelled'
type WorkflowJob = {
  if: string
  needs: string | string[]
  environment?: string
}
type CheckStep = {
  env: Record<string, string>
  run: string
}

const verdictOf = ({
  event = 'pull_request',
  scope,
  outputs = {},
  first = 'success',
  others = 'success',
}: {
  event?: string
  scope: Outcome
  outputs?: Record<string, string>
  first?: Outcome
  others?: Outcome | 'skipped'
}) => {
  const needs: Record<string, {
    result: string
    outputs: Record<string, string>
  }> = {
    scope: {
      result: scope,
      outputs: {
        tests: 'tests/a.test.ts tests/b.test.ts',
        parts: '{"1":"tests/a.test.ts","2":"tests/b.test.ts"}',
        others: '["2"]',
        covered: 'false',
        ...outputs,
      },
    },
  }

  const evaluate = ({ text }: { text: string }) => runInNewContext(
    text.replace(
      /^\$\{\{(.*)\}\}$/s,
      '$1',
    ),
    {
      needs,
      github: {
        event_name: event,
        event: { repository: { private: false } },
      },
      cancelled: () => false,
    },
  )

  const starts = ({ job }: { job: WorkflowJob }) => {
    const allPassed = [job.needs].flat().every(name => needs[name].result === 'success')

    return (allPassed || job.if.includes('cancelled()')) && Boolean(evaluate({ text: job.if }))
  }

  const approvals: string[] = []

  for (const [
    name,
    result,
  ] of [
      [
        'first',
        first,
      ],
      [
        'part',
        others,
      ],
    ]) {
    const job: WorkflowJob = workflow.jobs[name]
    const started = starts({ job })
    needs[name] = {
      result: started ? result : 'skipped',
      outputs: {},
    }

    if (started) {
      approvals.push(evaluate({ text: job.environment! }))
    }
  }

  const { result: last } = workflow.jobs

  if (!starts({ job: last })) {
    return {
      check: 'skipped',
      approvals,
    }
  }

  const [step]: CheckStep[] = last.steps
  const { status } = spawnSync(
    '/bin/bash',
    [
      '-e',
      '-c',
      step.run,
    ],
    {
      timeout: CHILD_PROCESS_TIMEOUT_MS,
      env: Object.fromEntries(Object.entries(step.env).map(([
        name,
        text,
      ]) => [
        name,
        evaluate({ text }),
      ])),
    },
  )

  return {
    check: status === 0 ? 'green' : 'red',
    approvals: last.environment ? approvals.concat(last.environment) : approvals,
  }
}

const BOTH_PARTS = [
  'ci',
  'ci',
]

test.each<{
  name: string
  run: Parameters<typeof verdictOf>[0]
  check: string
  approvals: string[]
}>([
  {
    name: 'green when every part passed',
    run: { scope: 'success' },
    check: 'green',
    approvals: BOTH_PARTS,
  },
  {
    name: 'green when part 1 is the only one',
    run: {
      scope: 'success',
      outputs: { others: '[]' },
    },
    check: 'green',
    approvals: ['ci'],
  },
  {
    name: 'green without a part or an approval when an earlier run covers the changes',
    run: {
      scope: 'success',
      outputs: { covered: 'true' },
    },
    check: 'green',
    approvals: [],
  },
  {
    name: 'skipped, which GitHub counts as passed, when the change needs no tests',
    run: {
      scope: 'success',
      outputs: {
        tests: 'none',
        parts: '',
        others: '',
      },
    },
    check: 'skipped',
    approvals: [],
  },
  {
    name: 'green on main only after every part, without an approval, also when the change needs no tests',
    run: {
      event: 'push',
      scope: 'success',
      outputs: { tests: 'none' },
    },
    check: 'green',
    approvals: [
      '',
      '',
    ],
  },
  {
    name: 'red when part 1 failed',
    run: {
      scope: 'success',
      first: 'failure',
    },
    check: 'red',
    approvals: BOTH_PARTS,
  },
  {
    name: 'red when another part failed',
    run: {
      scope: 'success',
      others: 'failure',
    },
    check: 'red',
    approvals: BOTH_PARTS,
  },
  {
    name: 'red when a part was cancelled',
    run: {
      scope: 'success',
      others: 'cancelled',
    },
    check: 'red',
    approvals: BOTH_PARTS,
  },
  {
    name: 'red when a planned part never ran',
    run: {
      scope: 'success',
      others: 'skipped',
    },
    check: 'red',
    approvals: BOTH_PARTS,
  },
  {
    name: 'red when the scope job failed',
    run: {
      scope: 'failure',
      outputs: { tests: 'none' },
    },
    check: 'red',
    approvals: [],
  },
  {
    name: 'red when the scope job failed after it found an earlier run',
    run: {
      scope: 'failure',
      outputs: { covered: 'true' },
    },
    check: 'red',
    approvals: [],
  },
  {
    name: 'red when the scope job was cancelled',
    run: { scope: 'cancelled' },
    check: 'red',
    approvals: [],
  },
])(
  'the required check is $name',
  ({
    run,
    check,
    approvals,
  }) => {
    expect(verdictOf(run)).toEqual({
      check,
      approvals,
    })
  },
)

type PreparedRun = {
  status: number
  report: object
  junit?: string
}

const testsStep = workflow.jobs.first.steps.find((step: { name?: string }) => step.name === 'Tests')
const flakyFile = join(
  policyRoot,
  'tests/area.test.ts',
)
const setupFile = join(
  policyRoot,
  'tests/setup-fails.test.ts',
)
const flakyWarning = '::warning file=tests/area.test.ts,line=12,title=Passed only when run again::passes when run again%0AAssertionError: expected 1 to be 2'
const setupWarning = '::warning file=tests/setup-fails.test.ts,title=Passed only when run again::the file outside its tests%0AHook timed out in 60000ms'
const firstRun = {
  status: 1,
  report: {
    testResults: [
      {
        name: flakyFile,
        status: 'failed',
        message: '',
        assertionResults: [
          {
            fullName: 'passes when run again',
            status: 'failed',
            failureMessages: ['AssertionError: expected 1 to be 2\n    at check (tests/area.test.ts:12:5)'],
            location: { line: 12 },
          },
          {
            fullName: 'fails twice',
            status: 'failed',
            failureMessages: ['Error: still broken'],
            location: { line: 20 },
          },
        ],
      },
      {
        name: setupFile,
        status: 'failed',
        message: '\u001b[31mHook timed out in 60000ms\u001b[39m',
        assertionResults: [],
      },
    ],
  },
}
const secondRun = ({ failedAgain }: { failedAgain: string[] }) => ({
  status: failedAgain.length > 0 ? 1 : 0,
  report: {
    testResults: [
      {
        name: flakyFile,
        status: failedAgain.length > 0 ? 'failed' : 'passed',
        message: '',
        assertionResults: [
          'passes when run again',
          'fails twice',
        ].map(fullName => ({
          fullName,
          status: failedAgain.includes(fullName) ? 'failed' : 'passed',
          failureMessages: [],
        })),
      },
      {
        name: setupFile,
        status: 'passed',
        message: '',
        assertionResults: [],
      },
    ],
  },
})

test.each<{
  name: string
  first: PreparedRun
  second?: PreparedRun
  status: number
  warnings: string[]
  tests?: string
}>([
  {
    name: 'a green first run skips the second',
    first: {
      status: 0,
      report: { testResults: [] },
    },
    status: 0,
    warnings: [],
  },
  {
    name: 'a run of every test file names none',
    first: {
      status: 0,
      report: { testResults: [] },
    },
    status: 0,
    warnings: [],
    tests: 'all',
  },
  {
    name: 'a first run that failed with no failed test or file keeps its exit code',
    first: {
      status: 1,
      report: { testResults: [] },
    },
    status: 1,
    warnings: [],
  },
  {
    name: 'an unhandled error in the first run keeps its exit code',
    first: {
      ...firstRun,
      junit: '<testsuites><testsuite name="vitest unhandled errors" tests="1" errors="1"></testsuite></testsuites>\n',
    },
    status: 1,
    warnings: [],
  },
  {
    name: 'a missing JUnit report keeps the first failure',
    first: {
      ...firstRun,
      junit: '',
    },
    status: 1,
    warnings: [],
  },
  {
    name: 'failed tests that pass when run again keep the job green and are named',
    first: firstRun,
    second: secondRun({ failedAgain: [] }),
    status: 0,
    warnings: [
      flakyWarning,
      '::warning file=tests/area.test.ts,line=20,title=Passed only when run again::fails twice%0AError: still broken',
      setupWarning,
    ],
  },
  {
    name: 'a test that fails again fails the job and is not named as passing',
    first: firstRun,
    second: secondRun({ failedAgain: ['fails twice'] }),
    status: 1,
    warnings: [
      flakyWarning,
      setupWarning,
    ],
  },
  {
    name: 'a retry that omits first-run failures keeps the job red',
    first: firstRun,
    second: {
      status: 0,
      report: { testResults: [] },
    },
    status: 1,
    warnings: [],
  },
])(
  'CI tests: $name',
  ({
    first,
    second,
    status,
    warnings,
    tests = 'tests/area.test.ts tests/setup-fails.test.ts',
  }) => {
    const runnerTemp = realpathSync(mkdtempSync(join(
      tmpdir(),
      'ci-tests-',
    )))
    temporaryFolders.push(runnerTemp)
    const bin = join(
      runnerTemp,
      'bin',
    )
    const runs = join(
      runnerTemp,
      'runs',
    )
    const summaryPath = join(
      runnerTemp,
      'summary.md',
    )
    mkdirSync(bin)

    for (const [
      run,
      result,
    ] of Object.entries({
        first,
        second,
      })) {
      if (result) {
        writeFileSync(
          join(
            runnerTemp,
            `${run}.json`,
          ),
          JSON.stringify(result.report),
        )
        writeFileSync(
          join(
            runnerTemp,
            `${run}.status`,
          ),
          String(result.status),
        )
        writeFileSync(
          join(
            runnerTemp,
            `${run}.xml`,
          ),
          result.junit ?? '<testsuites></testsuites>\n',
        )
      }
    }

    writeFileSync(
      join(
        bin,
        'pnpm',
      ),
      `#!/bin/sh
run=first
for arg; do
  case "$arg" in
    --outputFile.json=*) out="\${arg#--outputFile.json=}" ;;
    --outputFile.junit=*) junit="\${arg#--outputFile.junit=}" ;;
    --lastFailed) run=second ;;
  esac
done
echo "$run" >> "${runs}"
printf '%s\\n' "$@" > "${runnerTemp}/$run.args"
mkdir -p "$(dirname "$out")"
cp "${runnerTemp}/$run.json" "$out"
if [ -n "$junit" ]; then cp "${runnerTemp}/$run.xml" "$junit"; fi
exit "$(cat "${runnerTemp}/$run.status")"
`,
      { mode: 0o755 },
    )
    const result = spawnSync(
      '/bin/bash',
      [
        '-e',
        '-c',
        testsStep.run,
      ],
      {
        cwd: policyRoot,
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          REPORTS: join(
            runnerTemp,
            'reports',
          ),
          GITHUB_STEP_SUMMARY: summaryPath,
          TESTS: tests,
        },
      },
    )
    expect(
      result.status,
      result.stderr,
    ).toBe(status)
    expect(readFileSync(
      runs,
      'utf8',
    )).toBe(second ? 'first\nsecond\n' : 'first\n')
    const testArguments = readFileSync(
      join(
        runnerTemp,
        'first.args',
      ),
      'utf8',
    ).split('\n')
    expect(testArguments.filter(argument => argument.startsWith('tests/'))).toEqual(
      tests === 'all' ? [] : tests.split(' '),
    )
    const output = result.stdout.split('\n')
    expect(output.filter(line => line.startsWith('::'))).toEqual(warnings)

    if (warnings.length === 0) {
      expect(existsSync(summaryPath)).toBe(false)

      return
    }

    const summary = readFileSync(
      summaryPath,
      'utf8',
    )
    expect(summary).toContain('#### `tests/area.test.ts:12` › passes when run again\n\n```text\nAssertionError: expected 1 to be 2\n```')
    expect(summary).toContain('#### `tests/setup-fails.test.ts` › the file outside its tests')
    expect(summary.includes('fails twice')).toBe(status === 0)
  },
)

// A failed build must leave the last working dist, which every upgrade's rollback and every test run on it.
test(
  'a passing build replaces dist and leaves nothing beside it, and a failing build keeps the old dist',
  () => {
    const root = mkdtempSync(join(
      tmpdir(),
      'staged-',
    ))
    temporaryFolders.push(root)
    const writeBuild = ({
      version,
      fail = false,
    }: {
      version: string
      fail?: boolean
    }) => stagedBuild({
      root,
      build: ({ out }) => {
        mkdirSync(out)
        writeFileSync(
          join(
            out,
            'built.txt',
          ),
          version,
        )

        if (fail) {
          throw new Error('type error')
        }
      },
    })
    const built = () => readFileSync(
      join(
        root,
        'dist',
        'built.txt',
      ),
      'utf8',
    )

    writeBuild({ version: 'one' })
    writeBuild({ version: 'two' })
    expect(built()).toBe('two')
    expect(readdirSync(root)).toEqual(['dist'])

    expect(() => writeBuild({
      version: 'broken',
      fail: true,
    })).toThrow('type error')
    expect(built()).toBe('two')
    expect(readdirSync(root)).toEqual(['dist'])
  },
)

test(
  'the quick run starts the named test files or only the type check for a pushed commit, and shows the log of a failure',
  () => {
    const folder = mkdtempSync(join(
      tmpdir(),
      'quick-tests-',
    ))
    temporaryFolders.push(folder)
    const root = join(
      folder,
      'repo',
    )
    const calls = join(
      folder,
      'calls',
    )
    const bin = join(
      folder,
      'bin',
    )
    mkdirSync(
      join(
        root,
        'tests',
      ),
      { recursive: true },
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        root,
        'tests/area.test.ts',
      ),
      '',
    )
    writeFileSync(
      join(
        bin,
        'gh',
      ),
      `#!/bin/sh
echo "$*" >> "${calls}"
case "$2" in
  run) echo https://github.com/owner/repo/actions/runs/42 ;;
  watch) if [ "$WATCH_STATUS" != 0 ]; then echo 'watch failed' >&2; fi; exit "$WATCH_STATUS" ;;
  view) echo 'AssertionError: expected 1 to be 2' ;;
esac
`,
      { mode: 0o755 },
    )
    const run = ({ args }: { args: string[] }) => git({
      cwd: root,
      args,
    })

    const quick = ({
      files,
      watchStatus = 0,
    }: {
      files: string[]
      watchStatus?: number
    }) => {
      rmSync(
        calls,
        { force: true },
      )
      const result = spawnSync(
        process.execPath,
        [
          join(
            policyRoot,
            'scripts/ci/quick-tests.ts',
          ),
          ...files,
        ],
        {
          cwd: root,
          encoding: 'utf8',
          timeout: CHILD_PROCESS_TIMEOUT_MS,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            WATCH_STATUS: String(watchStatus),
          },
        },
      )

      return {
        ...result,
        calls: existsSync(calls) ? readFileSync(
          calls,
          'utf8',
        ) : '',
      }
    }

    git({
      cwd: folder,
      args: [
        'init',
        '--bare',
        'origin.git',
      ],
    })
    run({
      args: [
        'init',
        '--initial-branch=change',
      ],
    })
    run({
      args: [
        'remote',
        'add',
        'origin',
        '../origin.git',
      ],
    })
    run({
      args: [
        'add',
        '.',
      ],
    })
    run({
      args: [
        'commit',
        '-m',
        'change',
      ],
    })

    const files = ['tests/area.test.ts']
    const unpushed = quick({ files })
    expect(unpushed.status).toBe(1)
    expect(unpushed.stderr).toContain('Push change first')
    expect(unpushed.calls).toBe('')

    run({
      args: [
        'push',
        'origin',
        'change',
      ],
    })
    const missing = quick({ files: ['tests/gone.test.ts'] })
    expect(missing.status).toBe(1)
    expect(missing.calls).toBe('')
    const unnamed = quick({ files: [] })
    expect(unnamed.status).toBe(1)
    expect(unnamed.stderr).toContain('--types')
    expect(unnamed.calls).toBe('')

    const passed = quick({ files })
    expect(
      passed.status,
      passed.stderr,
    ).toBe(0)
    expect(passed.calls).toContain('workflow run quick-tests.yml --ref change --raw-field files=tests/area.test.ts\n')
    expect(passed.calls).toContain('run watch 42 --exit-status --interval 60\n')
    expect(quick({ files: ['--types'] }).calls).toContain('workflow run quick-tests.yml --ref change --raw-field files=\n')

    const failed = quick({
      files,
      watchStatus: 1,
    })
    expect(failed.status).toBe(1)
    expect(failed.stdout).toContain('AssertionError: expected 1 to be 2')
    expect(failed.stderr).toContain('watch failed')
  },
)

test.each([
  {
    name: 'passes when the types and the build are right',
    types: 0,
    build: 0,
    status: 0,
    shown: [],
    hidden: ['build log'],
  },
  {
    name: 'fails with only the type error, also when the build fails too',
    types: 2,
    build: 1,
    status: 2,
    shown: ['error TS2322'],
    hidden: ['build log'],
  },
  {
    name: 'fails with the log of a broken build',
    types: 0,
    build: 1,
    status: 1,
    shown: ['build log'],
    hidden: ['error TS2322'],
  },
])(
  'the check before the quick tests $name',
  ({
    types,
    build,
    status,
    shown,
    hidden,
  }) => {
    const folder = mkdtempSync(join(
      tmpdir(),
      'quick-types-',
    ))
    temporaryFolders.push(folder)
    writeFileSync(
      join(
        folder,
        'pnpm',
      ),
      `#!/bin/sh
case "$2" in
  typecheck) if [ ${types} != 0 ]; then echo 'error TS2322'; fi; exit ${types} ;;
  build) echo 'build log'; exit ${build} ;;
esac
`,
      { mode: 0o755 },
    )
    const typesAndBuild = readWorkflow({ file: 'quick-tests.yml' }).jobs.quick.steps
      .find((candidate: { name?: string }) => candidate.name === 'Types and build')
    const result = spawnSync(
      '/bin/bash',
      [
        '-e',
        '-c',
        typesAndBuild.run,
      ],
      {
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
        env: {
          ...process.env,
          PATH: `${folder}:${process.env.PATH}`,
          RUNNER_TEMP: folder,
        },
      },
    )
    expect(result.status).toBe(status)

    for (const text of shown) {
      expect(result.stdout).toContain(text)
    }

    for (const text of hidden) {
      expect(result.stdout).not.toContain(text)
    }
  },
)

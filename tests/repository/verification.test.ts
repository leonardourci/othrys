// Runs for: .github, deslop.config.json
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
import { git } from '../setup/upgrade.ts'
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
  '../..',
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
        path: 'apps/server/app/server.ts',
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
        commands: [],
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
        path: 'tests/connection/access.test.ts',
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

    expect(select({
      config,
      paths: ['apps/hook/src/titan_files.rs'],
    }).checks).toEqual(expect.arrayContaining([
      'Lint, build and tests',
      'Hook program on ubuntu-24.04',
      'Hook program on macos-15-intel',
      'Hook program on windows-2025',
    ]))

    const selected = select({
      config,
      paths: [
        'docs/testing.md',
        'tests/connection/access.test.ts',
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
      always: ['app/basics'],
      everything: ['apps/server/store'],
      browser: ['tests/setup/browser'],
      nothing: ['docs'],
    }),
    'tests/app/basics.test.ts': '// Runs for: apps/server/store\n',
    'tests/tasks/cards.test.ts': '// Runs for: apps/server/tasks, skills\n',
    'tests/upgrade/release.test.ts': '// Runs for: apps/server/store/version.ts\n',
    'tests/tasks/tasks.test.ts': '// Runs for: apps/server/tasks\n',
    'tests/tasks/board.browser.test.ts': '// Runs for: apps/server/tasks\n',
    'tests/setup/browser/page.ts': '',
    'apps/server/store/store.ts': '',
    'apps/server/store/version.ts': '',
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
    `../../.github/workflows/${file}`,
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
    const matrixJobs: {
      name: string
      strategy: { matrix: { runner: string[] } }
    }[] = [
      readWorkflow({ file: 'vitals.yml' }).jobs.checks,
      workflow.jobs['hook-checks'],
    ]
    const jobNames = [
      ...Object.values<{ name: string }>(workflow.jobs).map(job => job.name),
      readWorkflow({ file: 'android.yml' }).jobs.debug.name,
      readWorkflow({ file: 'guarded-runner.yml' }).jobs.check.name,
      ...matrixJobs.flatMap(({
        name,
        strategy,
      }) => strategy.matrix.runner.map(runner => name.replace(
        '${{ matrix.runner }}',
        runner,
      ))),
    ]

    for (const kind of config.kinds) {
      for (const check of kind.checks) {
        expect(jobNames).toContain(check)
      }
    }
  },
)

test(
  'guarded runner changes require the native check while a real docs-only change skips code checks',
  () => {
    const examples = JSON.parse(readFileSync(
      new URL(
        '../setup/fixtures/guarded-trial-pr-paths.json',
        import.meta.url,
      ),
      'utf8',
    )) as {
      docs: {
        pr: number
        paths: string[]
      }
      code: {
        pr: number
        paths: string[]
      }
    }
    const native = readWorkflow({ file: 'guarded-runner.yml' })
    const matched = config.kinds.filter((kind: { name: string }) => kind.name.startsWith('guarded runner'))
      .flatMap((kind: { match: string[] }) => kind.match)
    expect(native.on.pull_request.paths.toSorted()).toEqual(matched.toSorted())
    expect(native.on.push.paths).toEqual(native.on.pull_request.paths)
    expect(native.permissions).toEqual({ contents: 'read' })
    expect(native.jobs.check.environment).toContain("'ci'")
    expect(native.jobs.check['runs-on']).toBe('macos-15-intel')
    expect(native.jobs.check['timeout-minutes']).toBeGreaterThan(0)
    expect(native.jobs.check.steps[0].with['persist-credentials']).toBe(false)
    const docs = select({
      config,
      paths: examples.docs.paths,
    })
    const code = select({
      config,
      paths: examples.code.paths,
    })
    expect(
      docs.checks,
      `docs PR ${examples.docs.pr}`,
    ).not.toContain('Lint, build and tests')
    expect(docs.checks).not.toContain('Guarded runner trial on macOS')
    expect(
      code.checks,
      `source PR ${examples.code.pr}`,
    ).toContain('Lint, build and tests')
    expect(code.checks).toContain('Guarded runner trial on macOS')
  },
)

test(
  'a change of the phone app waits for the job that compiles it, which runs for each such change',
  () => {
    const app = config.kinds.find((kind: { name: string }) => kind.name === 'phone app')
    const { paths } = readWorkflow({ file: 'android.yml' }).on.pull_request
    expect(paths).toEqual(expect.arrayContaining(app.match))
    expect(paths.filter((path: string) => path.startsWith('!'))).toEqual([])
    expect(select({
      config,
      paths: ['apps/mobile/android/app/src/main/java/app/othrys/mobile/MainActivity.java'],
    }).checks).toContain('Android app')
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
    name: 'docs, also the voice server’s and those with odd filenames',
    paths: [
      'docs/testing.md',
      '.github/workflows/README.md',
      'docs/naïve.md',
      'docs/line\nbreak.md',
      'docs/"quoted".md',
      'apps/voice-server/README.md',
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
    paths: ['tests/connection/access.test.ts'],
    output: 'tests=tests/app/basics.test.ts tests/connection/access.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a test filename with whitespace',
    paths: ['tests/connection/access policy.test.ts'],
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
    output: 'tests=tests/app/basics.test.ts tests/tasks/board.browser.test.ts tests/tasks/cards.test.ts tests/tasks/tasks.test.ts\nvoice=false\nhooks=false\n',
    summary: [
      '| `tests/app/basics.test.ts` | always runs |',
      '| `tests/tasks/cards.test.ts` | `apps/server/tasks/model.ts` |',
      '| `tests/tasks/board.browser.test.ts` | `apps/server/tasks/model.ts` |',
    ],
    status: 0,
  },
  {
    name: 'shared code',
    paths: [
      'apps/server/tasks/model.ts',
      'apps/server/store/store.ts',
    ],
    output: 'tests=all\nvoice=false\nhooks=false\n',
    summary: [
      '`apps/server/store/store.ts` is shared code (`apps/server/store`)',
      '- `tests/tasks/cards.test.ts`',
    ],
    status: 0,
  },
  {
    name: 'a file that a test names more exactly than its folder',
    paths: ['apps/server/store/version.ts'],
    output: 'tests=tests/app/basics.test.ts tests/upgrade/release.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'code that every browser test uses',
    paths: ['tests/setup/browser/page.ts'],
    output: 'tests=tests/app/basics.test.ts tests/tasks/board.browser.test.ts\nvoice=false\nhooks=false\n',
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
    name: 'a manual release check after only notes changed',
    paths: ['changelog/0.6.1.md'],
    event: 'workflow_dispatch',
    output: 'tests=all\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'a manual release check after an empty commit',
    paths: [],
    event: 'workflow_dispatch',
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
    name: 'shipped skills',
    paths: ['skills/othrys-use-cli/SKILL.md'],
    output: 'tests=tests/app/basics.test.ts tests/tasks/cards.test.ts\nvoice=false\nhooks=false\n',
    status: 0,
  },
  {
    name: 'check requirement without local commands or ciRequired',
    paths: ['docs/testing.md'],
    checkOnly: true,
    output: 'tests=tests/app/basics.test.ts\nvoice=false\nhooks=false\n',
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
    name: 'voice build options',
    paths: ['apps/voice-server/build.env'],
    output: 'tests=all\nvoice=true\nhooks=false\n',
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
    name: 'a push of only release notes after a green run of voice and hook changes',
    paths: [
      'apps/voice-server/src/service.rs',
      'apps/hook/src/main.rs',
    ],
    onlyNotes: true,
    output: 'tests=all\nvoice=false\nhooks=true\n',
    status: 0,
  },
  {
    name: 'a push of only release notes after a green run of docs changes',
    paths: ['docs/testing.md'],
    onlyNotes: true,
    output: 'tests=none\nvoice=false\nhooks=false\n',
    status: 0,
  },
])(
  'CI scope handles $name from the merge diff',
  ({
    paths,
    rename = false,
    missingSelector = false,
    checkOnly = false,
    push = false,
    event,
    onlyNotes = false,
    output,
    summary = [],
    status,
  }: {
    paths: string[]
    rename?: boolean
    missingSelector?: boolean
    checkOnly?: boolean
    push?: boolean
    event?: string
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
      join(
        root,
        'deslop.config.json',
      ),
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
        missingSelector ? '../../missing-selector' : '../../node_modules/deslop',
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
          GITHUB_EVENT_NAME: event ?? (push ? 'push' : 'pull_request'),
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
          'tests/tasks/new.test.ts',
          "import { test } from 'vitest'\n// Runs for: apps/server/tasks\n",
        ],
        [
          'tests/tasks/moved.test.ts',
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
      'tests/app/basics.test.ts',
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
      'tests/scope.json names app/basics, which is no test file',
      'tests/scope.json names docs, which does not exist',
      'tests/tasks/moved.test.ts runs for apps/server/gone, which does not exist',
      'tests/tasks/new.test.ts does not say which changes it runs for: start it with a line such as "// Runs for: apps/server/tasks, apps/web/src/tasks"',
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
    expect(fingerprint({ tests: 'tests/app/basics.test.ts' })).not.toBe(tested)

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
        'tests/chat/new.test.ts',
        'tests/chat/quick.test.ts',
        'tests/chat/slow.browser.test.ts',
        'tests/chat/slow.test.ts',
        'tests/chat/small.test.ts',
      ],
      durations: {
        'tests/chat/slow.browser.test.ts': 350,
        'tests/chat/quick.test.ts': 20,
        'tests/chat/slow.test.ts': 700,
        'tests/chat/small.test.ts': 10,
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
      'tests/chat/new.test.ts',
      'tests/chat/quick.test.ts',
      'tests/chat/slow.browser.test.ts',
      'tests/chat/slow.test.ts',
      'tests/chat/small.test.ts',
    ])
    expect(files.find(part => part.includes('tests/chat/slow.test.ts'))).not.toContain('tests/chat/slow.browser.test.ts')
    expect(planned({ selected: 'tests/chat/quick.test.ts tests/chat/small.test.ts' })).toEqual({
      parts: { 1: 'tests/chat/quick.test.ts tests/chat/small.test.ts' },
      others: [],
    })
  },
)

test.each<{
  name: string
  durations: Record<string, number>
  parts: number
}>([
  {
    name: 'one slow file',
    durations: { 'tests/chat/slow.browser.test.ts': 900 },
    parts: 1,
  },
  {
    name: 'a slow file and two that take no time',
    durations: {
      'tests/chat/slow.browser.test.ts': 900,
      'tests/chat/a.test.ts': 0,
      'tests/chat/b.test.ts': 0,
    },
    parts: 3,
  },
])(
  'no part is planned empty, which would run the whole suite: $name',
  ({
    durations,
    parts,
  }) => {
    const root = partsRepository({
      files: Object.keys(durations),
      durations,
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
    const planned = Object.values(JSON.parse(result.stdout.split('\n')[0].replace(
      'parts=',
      '',
    )) as Record<string, string>)
    expect(planned).toHaveLength(parts)
    expect(planned.filter(files => !files)).toEqual([])
  },
)

test(
  'refreshing durations saves repository-relative test paths',
  () => {
    const root = partsRepository({
      files: ['tests/chat/a.test.ts'],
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
            name: '/home/runner/work/othrys/othrys/tests/chat/a.test.ts',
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
      'tests/chat/a.test.ts': 3,
    })
  },
)

test.each([
  {
    name: 'each file in one part',
    reports: [
      ['tests/chat/a.test.ts'],
      ['tests/chat/b.browser.test.ts'],
    ],
    selected: 'all',
    problem: undefined,
  },
  {
    name: 'a file no part ran',
    reports: [['tests/chat/a.test.ts']],
    selected: 'all',
    problem: 'tests/chat/b.browser.test.ts ran in no part',
  },
  {
    name: 'a file two parts ran',
    reports: [
      ['tests/chat/a.test.ts'],
      [
        'tests/chat/a.test.ts',
        'tests/chat/b.browser.test.ts',
      ],
    ],
    selected: 'all',
    problem: 'tests/chat/a.test.ts ran more than once',
  },
  {
    name: 'a file the run did not choose',
    reports: [
      ['tests/chat/a.test.ts'],
      ['tests/chat/b.browser.test.ts'],
    ],
    selected: 'tests/chat/a.test.ts',
    problem: 'tests/chat/b.browser.test.ts was not chosen for this run',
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
        'tests/chat/a.test.ts',
        'tests/chat/b.browser.test.ts',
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
        tests: 'tests/chat/a.test.ts tests/chat/b.test.ts',
        parts: '{"1":"tests/chat/a.test.ts","2":"tests/chat/b.test.ts"}',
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

test(
  'a manual release check cannot replace a pending main push in the concurrency queue',
  () => {
    const group = ({ event }: { event: string }) => workflow.concurrency.group.replace(
      /\$\{\{(.*?)\}\}/g,
      (
        _match: string,
        expression: string,
      ) => String(runInNewContext(
        expression,
        {
          github: {
            event_name: event,
            event: { pull_request: {} },
            ref: 'refs/heads/main',
          },
        },
      )),
    )

    expect(group({ event: 'push' })).toBe('tests-refs/heads/main')
    expect(group({ event: 'workflow_dispatch' })).not.toBe(group({ event: 'push' }))
  },
)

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
    name: 'green on manual release checks only after both approved parts passed',
    run: {
      event: 'workflow_dispatch',
      scope: 'success',
      outputs: { tests: 'all' },
    },
    check: 'green',
    approvals: BOTH_PARTS,
  },
  {
    name: 'red on manual release checks when another approved part failed',
    run: {
      event: 'workflow_dispatch',
      scope: 'success',
      outputs: { tests: 'all' },
      others: 'failure',
    },
    check: 'red',
    approvals: BOTH_PARTS,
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
  file?: string
}>([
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
  ...[
    'tests/hypnos/hypnos.browser.test.ts',
    'tests/schedules/schedules.test.ts',
    'tests/titan/notices.test.ts',
  ].map(file => ({
    name: `a retried pass in ${file} keeps the job red`,
    file,
    first: firstRun,
    second: secondRun({ failedAgain: [] }),
    status: 1,
    warnings: [
      flakyWarning,
      '::warning file=tests/area.test.ts,line=20,title=Passed only when run again::fails twice%0AError: still broken',
      setupWarning,
    ],
  })),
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
    file = 'tests/area.test.ts',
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
          JSON.stringify(result.report).replaceAll(
            flakyFile,
            join(
              policyRoot,
              file,
            ),
          ),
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
    expect(output.filter(line => line.startsWith('::'))).toEqual(warnings.map(warning => warning.replaceAll(
      'tests/area.test.ts',
      file,
    )))

    if (warnings.length === 0) {
      expect(existsSync(summaryPath)).toBe(false)

      return
    }

    const summary = readFileSync(
      summaryPath,
      'utf8',
    )
    expect(summary).toContain(`#### \`${file}:12\` › passes when run again\n\n\`\`\`text\nAssertionError: expected 1 to be 2\n\`\`\``)
    expect(summary).toContain('#### `tests/setup-fails.test.ts` › the file outside its tests')
    expect(summary.includes('fails twice')).toBe(second?.status === 0)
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
  'the quick run starts the named test files or only the type check for a pushed commit, asks again when GitHub does not know the run yet, and shows the log of a failure',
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
        'tests/tasks',
      ),
      { recursive: true },
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        root,
        'tests/tasks/area.test.ts',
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
  watch) if [ "$(grep -c '^run watch' "${calls}")" -le "$LOST" ]; then echo 'HTTP 404' >&2; exit 1; fi ;;
  view)
    if [ "$4" = --log-failed ]; then echo 'AssertionError: expected 1 to be 2'
    elif [ "$(grep -c '^run watch' "${calls}")" -gt "$LOST" ]; then echo "$CONCLUSION"
    fi ;;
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
      conclusion = 'success',
      lost = 0,
    }: {
      files: string[]
      conclusion?: string
      lost?: number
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
            CONCLUSION: conclusion,
            LOST: String(lost),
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

    const files = ['tests/tasks/area.test.ts']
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
    const missing = quick({ files: ['tests/tasks/gone.test.ts'] })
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
    expect(passed.calls).toContain('workflow run quick-tests.yml --ref change --raw-field files=tests/tasks/area.test.ts\n')
    expect(passed.calls).toContain('run watch 42 --interval 60\n')
    const native = quick({
      files: [
        '--mac',
        ...files,
      ],
    })
    expect(
      native.status,
      native.stderr,
    ).toBe(0)
    expect(native.calls).toContain('--raw-field runner=macos-15-intel')
    expect(quick({ files: ['--types'] }).calls).toContain('workflow run quick-tests.yml --ref change --raw-field files=\n')

    const failed = quick({
      files,
      conclusion: 'failure',
    })
    expect(failed.status).toBe(1)
    expect(failed.stdout).toContain('AssertionError: expected 1 to be 2')

    const lost = quick({
      files,
      lost: 1,
    })
    expect(
      lost.status,
      lost.stderr,
    ).toBe(0)
    expect(lost.stdout).toContain('Passed')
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

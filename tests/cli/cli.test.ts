// Runs for: apps/server, skills
import { taskFolder } from '../setup/task-folder.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import ts from 'typescript'
import { runCli } from '#cli/run.ts'
import { runForClient } from '#cli/request-context.ts'
import * as usageService from '#accounts/usage.service.ts'
import { runningVoice } from '#voice/cli.ts'
import { claimServer, localToken } from '#app/server-state.ts'
import { MAX_BODY } from '#connection/server-protocol.ts'
import { dirname, join } from 'node:path'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { CLI, parsed, othrys, startOthrys, openPage, until, type Titan, type Othrys } from '../setup/othrys.ts'

let app: Othrys
let titan: Titan
const env = () => ({ ...process.env })
const run = ({ args }: { args: string[] }) => othrys({
  args: [
    ...args,
    '--titan',
    titan.id,
  ],
  env: env(),
})

beforeAll(async () => {
  app = await startOthrys()
  titan = await app.titan()
})

describe(
  'plain CLI',
  () => {
    it(
      'accepts every command named in shipped skills and CLI hints',
      async () => {
        const probeTitan = await app.titan()
        const installer = vi.spyOn(
          usageService,
          'installOrUpdateQuotaTool',
        ).mockRejectedValue(new Error('Command reference probe stops before installing'))
        onTestFinished(() => installer.mockRestore())
        const voiceRequest = runningVoice.service && vi.spyOn(
          runningVoice.service,
          'request',
        ).mockRejectedValue(new Error('Command reference probe stops before downloading'))
        onTestFinished(() => voiceRequest?.mockRestore())
        const references = new Map<string, Set<string>>()

        const remember = ({
          text,
          file,
        }: {
          text: string
          file: string
        }) => {
          for (const match of text.matchAll(/(?:^|`|\b(?:[Rr]un|[Uu]se|[Rr]ead|[Ss]ave|[Ww]ith|rerun) )othrys ((?:[a-z][a-z-]*(?:\|[a-z][a-z-]*)*)(?: [a-z][a-z-]*(?:\|[a-z][a-z-]*)*)*)/gm)) {
            const words = match[1]!.split(' ')
            const prose = words.findIndex(word => [
              'to',
              'with',
              'for',
              'again',
              'as',
              'prints',
              'action',
            ].includes(word))
            const commandWords = prose < 0 ? words : words.slice(
              0,
              prose,
            )

            if (!commandWords.length) {
              continue
            }

            let commands = ['']

            for (const word of commandWords) {
              commands = commands.flatMap(prefix => word.split('|').map(alternative => `${prefix} ${alternative}`.trim()))
            }

            for (const command of commands) {
              const files = references.get(command) ?? new Set<string>()
              files.add(file)
              references.set(
                command,
                files,
              )
            }
          }
        }

        for (const root of [
          'skills',
          'apps/server',
        ]) {
          for (const entry of readdirSync(
            root,
            {
              recursive: true,
              withFileTypes: true,
            },
          )) {
            if (!entry.isFile() || !/\.(md|ts)$/.test(entry.name)) {
              continue
            }

            const file = join(
              entry.parentPath,
              entry.name,
            )
            const text = readFileSync(
              file,
              'utf8',
            )

            if (file.endsWith('.md')) {
              remember({
                text,
                file,
              })
              continue
            }

            const source = ts.createSourceFile(
              file,
              text,
              ts.ScriptTarget.Latest,
              true,
            )

            const visit = ({ node }: { node: ts.Node }) => {
              if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
                || ts.isTemplateHead(node) || ts.isTemplateMiddle(node)
                || ts.isTemplateTail(node)) {
                remember({
                  text: node.text,
                  file,
                })
              }

              for (const child of node.getChildren(source)) {
                visit({ node: child })
              }
            }

            visit({ node: source })
          }
        }

        expect(references.size).toBeGreaterThan(0)
        const failures: string[] = []

        for (const [
          command,
          files,
        ] of references) {
          let output = ''
          const stream = new PassThrough()
          stream.on(
            'data',
            chunk => {
              output += String(chunk)
            },
          )
          const argv = command.split(' ')
          const local = [
            'serve',
            'runner',
            'setup',
            'help',
          ].includes(argv[0]!)

          if (argv[0] === 'setup') {
            argv.push('--preview')
          }

          if (!local) {
            argv.push(
              '--titan',
              probeTitan.id,
            )
          }

          await runForClient({
            identity: { OTHRYS_ACTOR: 'worker:command-reference-probe' },
            cwd: process.cwd(),
            run: () => runCli({
              argv,
              stdout: stream,
              stderr: stream,
              remote: argv[0] === 'serve',
            }),
          })
          stream.end()

          if (/unknown (?:command|(?:\w+ )*action|setup target):|no command named/i.test(output)) {
            failures.push(`${command} (${[...files].join(', ')}): ${output}`)
          }

          const usage = output.match(/usage: othrys ([^\n]+)/)?.[1]

          if (command.startsWith('runner ') && usage && !usage.startsWith(command)) {
            failures.push(`${command} (${[...files].join(', ')}): ${output}`)
          }
        }

        expect(failures).toEqual([])
      },
    )

    it(
      'sends the message of a job whose folder is gone',
      async () => {
        const { worker } = await titan.startTask({ key: 'gone-folder' })
        const task = await titan.task({ key: 'gone-folder' })
        const folder = titan.folder({ name: 'removed-while-the-job-ran' })
        const text = 'Background job finished: make'
        const job = spawn(
          'sh',
          [
            '-c',
            'rmdir "$1" && shift && exec "$@"',
            'job',
            folder,
            process.execPath,
            CLI,
            'send',
            '--task',
            task.id,
            '--titan',
            titan.id,
            '--text',
            text,
          ],
          {
            cwd: folder,
            env: worker.env,
          },
        )
        let output = ''
        job.stderr.on(
          'data',
          data => output += String(data),
        )
        const [status] = await once(
          job,
          'close',
        )
        expect(
          status,
          output,
        ).toBe(0)
        await until({
          what: 'the worker to hear that its job ended',
          check: () => worker.received.some(message => message.includes(text)),
        })
      },
    )

    it(
      'prints its help, the help of one command and its version without a server, and refuses help for a command that does not exist',
      async () => {
        const print = ({ args }: { args: string[] }) => othrys({
          args,
          env: {
            ...env(),
            OTHRYS_HOME: titan.folder({ name: 'no-server' }),
          },
        })

        for (const [
          args,
          command,
        ] of [
            [
              ['--help'],
              'othrys task create',
            ],
            [
              [
                'help',
                'task',
              ],
              'othrys task create',
            ],
            [
              [
                'help',
                'dispatch',
              ],
              'othrys dispatch',
            ],
            [
              [
                'dispatch',
                '--help',
              ],
              'othrys dispatch',
            ],
          ] as const) {
          const help = await print({ args: [...args] })
          expect(
            help.status,
            args.join(' '),
          ).toBe(0)
          expect(help.stdout).toContain(command)
        }

        const one = await print({
          args: [
            'help',
            'dispatch',
          ],
        })
        expect(one.stdout).not.toContain('othrys task create')

        const unknown = await print({
          args: [
            'help',
            'nope',
          ],
        })
        expect(unknown.status).toBe(2)
        expect(unknown.stderr).toMatch(/^fix: choose one of .*\btask\b/m)
        const version = await print({
          args: [
            '--version',
            '--json',
          ],
        })
        expect(parsed(version).version).toMatch(/^(?:v\d+\.\d+\.\d+|canary-\d{4}-\d{2}-\d{2}-\d{4}(?:-[\da-f]{7})?)\+[\da-f]{7,}$/)
      },
    )

    it(
      'sets and clears a task outcome',
      async () => {
        const managedOutcome = await run({
          args: [
            'outcome',
            '$titan',
            'done',
          ],
        })
        expect(managedOutcome.status).toBe(2)
        expect(managedOutcome.stderr).toContain('Choose a work task for the outcome')
        await titan.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--key',
            'plain-outcome',
            '--title',
            'Plain outcome',
          ],
        })
        expect((await run({
          args: [
            'outcome',
            'plain-outcome',
            'done',
            '--note',
            'Shipped',
          ],
        })).status).toBe(0)
        expect((await titan.task({ key: 'plain-outcome' })).status).toBe('done')
        expect((await run({
          args: [
            'outcome',
            'plain-outcome',
            '--clear',
          ],
        })).status).toBe(0)
        expect((await titan.task({ key: 'plain-outcome' })).status).toBe('not started')
      },
    )

    it(
      'saves a task without a worker through the public create command and replays it without a second card',
      async () => {
        const folder = titan.folder({ name: 'deferred-project' })
        await titan.owner({
          args: [
            'project',
            'add',
            folder,
          ],
        })
        const args = [
          'task',
          'create',
          '--no-start',
          '--event-id',
          'public-unstarted-1',
          '--title',
          'Public unstarted',
          '--brief',
          'Review the export settings',
          '--project',
          folder,
          '--json',
        ]
        const first = await run({ args })
        expect(first.status).toBe(0)
        const receipt = parsed(first)
        expect(receipt).toMatchObject({
          task: expect.any(String),
          launch: 'not started',
        })
        const replay = await run({ args })
        expect(replay.status).toBe(0)
        expect(parsed(replay).task).toBe(receipt.task)
        expect(await titan.task({ key: receipt.task })).toMatchObject({
          title: 'Public unstarted',
          project: 'deferred-project',
          status: 'not started',
        })
        const brief = join(
          taskFolder({ task: receipt.task }),
          'brief.md',
        )
        expect(readFileSync(
          brief,
          'utf8',
        )).toContain('Review the export settings')
      },
    )

    it(
      'starts a worker on a level through the public create and start commands and names the missing level',
      async () => {
        const created = await run({
          args: [
            'task',
            'create',
            '--level',
            'hard',
            '--key',
            'public-level',
            '--title',
            'Public level',
            '--folder',
            titan.folder({ name: 'public-level' }),
            '--json',
          ],
        })
        expect(created.status).toBe(0)
        expect(parsed(created)).toMatchObject({ launch: 'started' })
        await titan.agent({ cwd: titan.folder({ name: 'public-level' }) })

        const unleveled = await run({
          args: [
            'task',
            'create',
            '--key',
            'public-unleveled',
            '--title',
            'Public unleveled',
            '--folder',
            titan.folder({ name: 'public-unleveled' }),
            '--json',
          ],
        })
        expect(unleveled.status).toBe(0)
        expect(parsed(unleveled)).toMatchObject({
          launch: 'not started',
          code: 'VALIDATION_ERROR',
          blocker: 'missing level for dispatch',
          help: expect.arrayContaining([expect.stringContaining('--level simple, medium, hard, premium')]),
        })

        await titan.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--key',
            'public-start',
            '--title',
            'Public start',
            '--folder',
            titan.folder({ name: 'public-start' }),
          ],
        })
        const unnamed = await run({
          args: [
            'task',
            'start',
            'public-start',
            '--json',
          ],
        })
        expect(unnamed.status).toBe(2)
        expect(JSON.parse(unnamed.stderr)).toMatchObject({
          code: 'VALIDATION_ERROR',
          error: 'missing level for dispatch',
          help: expect.arrayContaining([expect.stringContaining('--level simple, medium, hard, premium')]),
        })

        const started = await run({
          args: [
            'task',
            'start',
            'public-start',
            '--level',
            'hard',
            '--json',
          ],
        })
        expect(started.status).toBe(0)
        await titan.agent({ cwd: titan.folder({ name: 'public-start' }) })
      },
    )

    it(
      'shows the pick of a level without starting anything, and premium and --prefer need the owner\'s words',
      async () => {
        const shown = await run({
          args: [
            'dispatch',
            '--level',
            'medium',
          ],
        })
        expect(shown.status).toBe(0)
        expect(shown.stdout).toContain(`dispatch: medium for Titan ${titan.id}`)
        expect(shown.stdout).toContain('pick: claude:test harness default model effort medium')
        expect(shown.stdout).toContain('Run `othrys task create')

        await titan.owner({
          args: [
            'project',
            'add',
            titan.folder({ name: 'dispatch-project' }),
          ],
        })
        const forProject = await run({
          args: [
            'dispatch',
            '--level',
            'medium',
            '--project',
            'dispatch-project',
          ],
        })
        expect(forProject.status).toBe(0)
        expect(forProject.stdout).toContain('--project dispatch-project --level medium` to start on this pick')
        expect(forProject.stdout).toContain('Run `othrys dispatch` to compare every level')

        const refusals = [
          {
            args: [
              '--level',
              'medium',
              '--prefer',
              'not json',
              '--ask',
              'use opus',
            ],
            error: '--prefer is not valid JSON',
          },
          {
            args: [
              '--level',
              'medium',
              '--prefer',
              '{"harness":"gemini"}',
              '--ask',
              'use gemini',
            ],
            error: '--prefer harness gemini is not one of agent, claude, codex, pi',
          },
          {
            args: [
              '--level',
              'medium',
              '--prefer',
              '{"harness":"claude","speed":"max"}',
              '--ask',
              'use opus',
            ],
            error: '--prefer: an override may only set account, model, effort and fast',
          },
          {
            args: [
              '--level',
              'medium',
              '--project',
              'no-such-project',
            ],
            error: 'no project named no-such-project',
          },
          {
            args: [
              '--level',
              'extreme',
            ],
            error: '--level extreme is not one of simple, medium, hard, premium',
          },
        ]

        for (const {
          args,
          error,
        } of refusals) {
          const refused = await run({
            args: [
              'dispatch',
              ...args,
            ],
          })
          expect(
            refused.status,
            args.join(' '),
          ).toBe(2)
          expect(refused.stderr).toContain(`error: ${error}`)
          expect(refused.stderr).toContain('fix: ')
          expect(refused.stderr).toContain('example: othrys dispatch --level medium')
        }

        const unregistered = await run({
          args: [
            'dispatch',
            '--level',
            'hard',
            '--prefer',
            '{"harness":"claude","account":"claude:nobody"}',
          ],
        })
        expect(unregistered.status).toBe(1)
        expect(unregistered.stderr).toContain('Read accounts in settings.json')

        const refusedAsJson = await run({
          args: [
            'dispatch',
            '--level',
            'extreme',
            '--json',
          ],
        })
        expect(refusedAsJson.status).toBe(2)
        expect(JSON.parse(refusedAsJson.stderr)).toMatchObject({
          code: 'VALIDATION_ERROR',
          error: '--level extreme is not one of simple, medium, hard, premium',
        })

        const premium = await run({
          args: [
            'dispatch',
            '--level',
            'premium',
            '--ask',
            'use the best model for this',
          ],
        })
        expect(premium.status).toBe(0)
        expect(premium.stdout).toContain(`dispatch: premium for Titan ${titan.id}`)
        expect(premium.stdout).toContain('--level premium` to start on this pick')

        const preferred = await run({
          args: [
            'dispatch',
            '--level',
            'medium',
            '--prefer',
            '{"harness":"claude","model":"claude-opus-5-5","fast":true}',
            '--ask',
            'use opus',
          ],
        })
        expect(preferred.status).toBe(0)
        expect(preferred.stdout).toContain('pick: claude:test Claude Opus 5.5')
        expect(preferred.stdout).toContain('owner override')
        expect(preferred.stdout).toContain('--harness claude --model claude-opus-5-5 --fast on')
      },
    )

    it(
      'runs a level with no models in settings on the Othrys defaults, skipping a default whose agent has no login here',
      async () => {
        const original = savedSettings()
        onTestFinished(() => editSettings({
          change: ({ document }) => {
            document.dispatch = original.dispatch
            document.accounts = original.accounts
          },
        }))
        editSettings({
          change: ({ document }) => {
            delete document.dispatch.levels!.simple
            delete document.accounts['codex:test']
          },
        })

        const simple = parsed(await run({
          args: [
            'dispatch',
            '--level',
            'simple',
            '--json',
          ],
        }))
        expect(simple).toMatchObject({
          pick: expect.stringMatching(/^claude:test Claude Haiku .+ effort low$/),
          skipped: [expect.stringMatching(/^codex: no account of Titan /)],
        })
      },
    )

    it(
      'lists every level with its one effort, its models with the efforts each takes and the one that starts now, ignores a model effort left in an older file, and shows the Othrys defaults for a level with no models',
      async () => {
        const original = savedSettings()
        onTestFinished(() => editSettings({
          change: ({ document }) => {
            document.dispatch.levels = original.dispatch.levels
            Object.values(document.titans).forEach(titan => delete titan.accounts)
          },
        }))
        editSettings({
          change: ({ document }) => {
            document.dispatch.levels!.medium = {
              effort: 'max',
              models: [
                { harness: 'codex' },
                {
                  harness: 'claude',
                  model: 'claude-opus-5-5',
                  effort: 'high',
                },
              ],
            }
            delete document.dispatch.levels!.premium
            Object.values(document.titans).forEach(titan => titan.accounts = ['claude:test'])
          },
        })

        const listed = await run({
          args: [
            'dispatch',
            '--json',
          ],
        })
        expect(listed.status).toBe(0)
        const { levels } = parsed(listed)
        expect(levels.medium).toMatchObject({
          description: expect.stringContaining('well-defined implementation'),
          effort: 'max',
          models: [
            expect.stringMatching(/^codex\/harness default model; takes \w.*; codex: max not offered, uses xhigh$/),
            'Claude Opus 5.5 (claude/claude-opus-5-5); takes low, medium, high, xhigh, max',
          ],
          efforts: [
            'xhigh',
            'max',
          ],
          starts: 'Claude Opus 5.5 on claude:test, effort max',
          skipped: [expect.stringMatching(/^codex: no account of Titan /)],
        })
        expect(levels.premium).toMatchObject({
          description: 'Only when you ask for it. The strongest models, for work where a mistake costs the most.',
          effort: 'xhigh',
          'models from': 'Othrys defaults',
          models: [
            expect.stringMatching(/^Claude Fable .+ \(claude\/.*fable.*\); takes /),
            expect.stringMatching(/^GPT-6.3-Astra \(codex\/gpt-6.3-astra\); takes /),
          ],
          efforts: [
            'xhigh',
            'xhigh',
          ],
          starts: expect.stringMatching(/^Claude Fable .+ on claude:test, effort xhigh$/),
        })
        expect(levels.medium).not.toHaveProperty('models from')

        const plain = await run({ args: ['dispatch'] })
        expect(plain.status).toBe(0)
        expect(plain.stdout).toContain('starts: Claude Opus 5.5 on claude:test, effort max')
        expect(plain.stdout).toContain('Run `othrys dispatch --level <level>` for one level\'s pick and why')

        const shownMedium = () => app.home().scopes[titan.id]?.starts?.find(row => row.level === 'medium')
        await until({
          what: 'the page to show which effort each medium model takes',
          check: () => shownMedium()?.efforts.length === 2,
        })
        expect(shownMedium()).toMatchObject({
          efforts: [
            'xhigh',
            'max',
          ],
          notes: ['codex: max not offered, uses xhigh'],
        })

        editSettings({
          change: ({ document }) => {
            Object.values(document.titans).forEach(titan => titan.accounts = ['codex:test'])
          },
        })
        const lower = parsed(await run({
          args: [
            'dispatch',
            '--level',
            'medium',
            '--json',
          ],
        }))
        expect(lower).toMatchObject({
          pick: 'codex:test harness default model effort xhigh',
          warnings: ['codex: max not offered, uses xhigh'],
        })

        const unknownProject = await run({
          args: [
            'dispatch',
            '--project',
            'missing-project',
          ],
        })
        expect(unknownProject.status).toBe(2)
        expect(unknownProject.stderr).toContain('no project named missing-project')
      },
    )

    it(
      'refuses an effort the model lacks with the efforts it takes, for a dry run and a start alike',
      async () => {
        const levels = savedSettings().dispatch.levels
        onTestFinished(() => editSettings({
          change: ({ document }) => {
            document.dispatch.levels = levels
          },
        }))
        editSettings({
          change: ({ document }) => {
            document.dispatch.levels!.hard = {
              effort: 'medium',
              models: [
                {
                  harness: 'claude',
                  model: 'claude-opus-5-5',
                },
              ],
            }
          },
        })
        const problem = 'Claude Opus 5.5 has no effort turbo; it takes low, medium, high, xhigh, max'

        const dryRun = await run({
          args: [
            'dispatch',
            '--level',
            'hard',
            '--prefer',
            '{"harness":"claude","model":"claude-opus-5-5","effort":"turbo"}',
            '--json',
          ],
        })
        expect(dryRun.status).toBe(2)
        expect(JSON.parse(dryRun.stderr)).toMatchObject({
          code: 'VALIDATION_ERROR',
          error: problem,
          help: expect.arrayContaining(['Run `othrys dispatch` to see each level and its models']),
        })

        const started = await run({
          args: [
            'task',
            'create',
            '--level',
            'hard',
            '--effort',
            'turbo',
            '--key',
            'turbo-effort',
            '--title',
            'Turbo effort',
            '--folder',
            titan.folder({ name: 'turbo-effort' }),
            '--json',
          ],
        })
        expect(started.status).toBe(0)
        expect(parsed(started)).toMatchObject({
          launch: 'not started',
          code: 'VALIDATION_ERROR',
          blocker: problem,
        })
      },
    )

    it(
      'starts a worker by level and gives a new Titan an agent when settings have no rules or default list',
      async () => {
        const original = savedSettings().dispatch
        onTestFinished(() => editSettings({
          change: ({ document }) => {
            document.dispatch = original
          },
        }))
        editSettings({
          change: ({ document }) => {
            delete document.dispatch.rules
            delete document.dispatch.default
          },
        })

        const created = await run({
          args: [
            'task',
            'create',
            '--level',
            'medium',
            '--key',
            'no-rules',
            '--title',
            'No rules',
            '--folder',
            titan.folder({ name: 'no-rules' }),
            '--json',
          ],
        })
        expect(created.status).toBe(0)
        expect(parsed(created)).toMatchObject({ launch: 'started' })
        await titan.agent({ cwd: titan.folder({ name: 'no-rules' }) })

        const fresh = await app.titan()
        const shown = await fresh.owner({
          args: [
            'titan',
            'show',
          ],
        })
        expect(shown.titan.titan.agent).toMatchObject({ harness: 'claude' })
      },
    )

    it(
      'runs the task and diagnostic actions the docs name',
      async () => {
        await titan.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--key',
            'plain-actions',
            '--title',
            'Plain actions',
          ],
        })

        const json = async ({ args }: { args: string[] }) => {
          const result = await run({
            args: [
              ...args,
              '--json',
            ],
          })
          expect(
            result.status,
            result.stderr,
          ).toBe(0)

          return parsed(result)
        }

        const folder = titan.folder({ name: 'plain-actions-project' })
        await titan.owner({
          args: [
            'project',
            'add',
            folder,
          ],
        })
        await json({
          args: [
            'task',
            'project',
            'plain-actions',
            '--project',
            folder,
          ],
        })
        expect((await titan.task({ key: 'plain-actions' })).project).toBe('plain-actions-project')
        const merge = await run({
          args: [
            'task',
            'merge',
            'plain-actions',
          ],
        })
        expect(merge.status).not.toBe(0)
        expect(merge.stderr).toContain('the task has no open linked pull request')
        expect(await json({ args: ['logs'] })).toHaveProperty('folder')
        await json({
          args: [
            'debug',
            'performance',
          ],
        })
        await json({
          args: [
            'debug',
            'timeline',
          ],
        })
      },
    )

    it(
      'runs the inscribe skill\'s commands',
      async () => {
        const scope = await app.titan()
        await scope.chat({ text: 'Remember the release steps' })

        const json = async ({ args }: { args: string[] }) => {
          const result = await othrys({
            args: [
              ...args,
              '--titan',
              scope.id,
              '--json',
            ],
            env: env(),
          })
          expect(
            result.status,
            result.stderr,
          ).toBe(0)

          return parsed(result)
        }

        const started = await json({
          args: [
            'titan',
            'inscribe',
            'start',
          ],
        })
        const page = await json({
          args: [
            'titan',
            'messages',
            '--after',
            String(started.after),
          ],
        })
        expect(page.messages).toContainEqual(expect.objectContaining({ text: 'Remember the release steps' }))
        const reply = await until({
          what: 'Titan\'s recorded reply',
          check: async () => (await json({
            args: [
              'titan',
              'message',
              '--from',
              '1970-01-01T00:00:00Z',
            ],
          })).messages.find((item: { role: string }) => item.role === 'assistant'),
        })
        expect(await json({
          args: [
            'titan',
            'message',
            '--id',
            reply.id,
            '--before',
            '1',
            '--after',
            '1',
          ],
        })).toMatchObject({ anchor: reply.id })
        expect(await json({
          args: [
            'titan',
            'inscribe',
            'finish',
            '--key',
            started.milestone,
            '--through',
            String(started.through),
          ],
        })).toMatchObject({ milestone: started.milestone })
        const next = await json({
          args: [
            'titan',
            'inscribe',
            'start',
          ],
        })
        expect(await json({
          args: [
            'titan',
            'inscribe',
            'fail',
            '--key',
            next.milestone,
            '--error',
            'sweep stopped',
          ],
        })).toMatchObject({ milestone: next.milestone })
      },
    )

    it(
      'creates and starts a task once, messages its worker and Titan, and prints a plain Titan',
      async () => {
        const folder = titan.folder({ name: 'plain-cli-worker' })
        const args = [
          'task',
          '--titan',
          titan.id,
          'create',
          '--title',
          'Plain CLI task',
          '--brief',
          'Check the requested behavior',
          '--folder',
          folder,
          '--harness',
          'claude',
          '--key',
          'plain-cli-public',
          '--event-id',
          'plain-create',
          '--json',
        ]
        const first = await othrys({
          args,
          env: env(),
        })
        expect(first.status).toBe(0)
        const receipt = parsed(first)
        expect(receipt).toMatchObject({
          launch: 'started',
          task: expect.any(String),
        })
        expect(receipt).not.toHaveProperty('help')
        const worker = await titan.agent({ cwd: folder })
        expect(parsed(await othrys({
          args,
          env: env(),
        })).task).toBe(receipt.task)
        expect(app.claude.sessions.filter(session => session.cwd === folder)).toHaveLength(1)

        const message = join(
          folder,
          'message.txt',
        )
        writeFileSync(
          message,
          'Check the file input too',
        )
        const sent = await run({
          args: [
            'send',
            '--task',
            receipt.task,
            '--file',
            message,
            '--idempotency-key',
            'plain-send',
            '--json',
          ],
        })
        expect(sent.status).toBe(0)
        expect(parsed(sent).reply.card).toBe(receipt.task)
        await until({
          what: 'the message to reach the worker',
          check: () => worker.received.some(text => text.includes(readFileSync(
            message,
            'utf8',
          ))),
        })
        const repeated = await run({
          args: [
            'send',
            '--task',
            receipt.task,
            '--file',
            message,
            '--idempotency-key',
            'plain-send',
            '--json',
          ],
        })
        expect(repeated.status).toBe(0)
        expect(parsed(sent).reply.reply).toEqual(expect.any(String))
        expect(parsed(repeated).reply.reply).toBe(parsed(sent).reply.reply)
        expect(worker.received.filter(text => text.includes('Check the file input too'))).toHaveLength(1)

        const scoped = await othrys({
          args: [
            'send',
            '--task',
            receipt.task,
            '--text',
            'Scoped worker message',
            '--titan',
            titan.id,
            '--json',
          ],
          env: {
            ...env(),
            OTHRYS_WORKER_HOME: process.env.OTHRYS_HOME,
            OTHRYS_TASK: receipt.task,
            OTHRYS_ACTOR: `worker:${receipt.task}`,
          },
        })
        expect(scoped.status).toBe(0)
        expect(parsed(scoped).notices ?? []).toEqual([])
        expect((await titan.task({ key: receipt.task })).notices ?? []).toEqual([])
        await until({
          what: 'the scoped job completion to reach its worker',
          check: () => worker.received.some(text => text.includes('Scoped worker message')),
        })

        const direct = await fetch(
          `http://127.0.0.1:${app.port()}/api/run`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${localToken()}`,
            },
            body: JSON.stringify({
              argv: [
                'send',
                '--task',
                receipt.task,
                '--file',
                message,
                '--titan',
                titan.id,
                '--json',
              ],
              cwd: process.cwd(),
              env: {},
            }),
          },
        )
        expect(await direct.json()).toMatchObject({ exitCode: 2 })
        const fromStdin = await othrys({
          args: [
            'send',
            '--task',
            receipt.task,
            '--file=-',
            '--titan',
            titan.id,
            '--json',
          ],
          input: 'Input from stdin',
          env: env(),
        })
        expect(fromStdin.status).toBe(0)
        await until({
          what: 'stdin content to reach the worker',
          check: () => worker.received.some(text => text.includes('Input from stdin')),
        })
        writeFileSync(
          message,
          'x'.repeat(MAX_BODY + 1),
        )
        const oversized = await run({
          args: [
            'send',
            '--task',
            receipt.task,
            '--file',
            message,
            '--json',
          ],
        })
        expect(oversized.status).toBe(2)
        expect(JSON.parse(oversized.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })

        const oversizedStdin = await othrys({
          args: [
            'send',
            '--task',
            receipt.task,
            '--file',
            '-',
            '--titan',
            titan.id,
            '--json',
          ],
          input: 'x'.repeat(MAX_BODY + 1),
          env: env(),
        })
        expect(oversizedStdin.status).toBe(2)
        expect(JSON.parse(oversizedStdin.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })

        const titanRead = await run({ args: ['titan'] })
        expect(titanRead.status).toBe(0)
        expect(titanRead.stdout).toContain('Plain CLI task')
        expect(titanRead.stdout).not.toContain('help[')
        expect(parsed(await run({
          args: [
            'titan',
            '--json',
          ],
        })).titanId).toBe(titan.id)

        const toTitan = await run({
          args: [
            'send',
            '--text',
            'Review these tasks',
            '--json',
          ],
        })
        expect(toTitan.status).toBe(0)
        expect(parsed(toTitan).message).toEqual(expect.any(String))
        await until({
          what: 'Titan to receive the message',
          check: () => app.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
            && session.received.some(text => text.includes('Review these tasks'))),
        })
      },
    )

    it(
      'acknowledges exact file-read instruction IDs once across a lost receipt and restart, without crossing assignments',
      async () => {
        const scope = await app.titan()
        const created = await scope.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--title',
            'Read and acknowledge',
            '--key',
            'ack-file',
          ],
        })
        const id = created.card.id as string
        const transcript = join(
          scope.folder({ name: 'ack-file-session' }),
          'worker.jsonl',
        )
        writeFileSync(
          transcript,
          '',
        )
        await scope.owner({
          args: [
            'push',
            '--key',
            'ack-file',
            '--file',
            '-',
          ],
          input: JSON.stringify({
            agent: {
              provider: 'claude',
              sessionId: 'ack-outside',
              transcriptPath: transcript,
            },
            activity: 'finished',
          }),
        })
        await scope.owner({
          args: [
            'task',
            'inbox',
            'enqueue',
            id,
            'read-one',
            '--text',
            'Read this instruction without replaying its effect',
          ],
        })
        await scope.owner({
          args: [
            'task',
            'inbox',
            'enqueue',
            id,
            'leave-pending',
            '--text',
            'Another instruction stays unread',
          ],
        })
        const active = await scope.owner({
          args: [
            'task',
            'inbox',
            'read',
            id,
          ],
        })
        await scope.owner({
          args: [
            'task',
            'inbox',
            'notify',
            id,
            'read-one',
            '--session',
            active.claim.session,
            '--generation',
            String(active.claim.generation),
            '--attempt',
            'unconfirmed-injection',
            '--result',
            'unknown',
          ],
        })
        expect((await scope.owner({
          args: [
            'task',
            'inbox',
            'read',
            id,
          ],
        })).messages)
          .toContainEqual(expect.objectContaining({
            id: 'read-one',
            attempts: [expect.objectContaining({ result: 'unknown' })],
          }))
        const log = join(
          taskFolder({ task: id }),
          'task.log',
        )
        const records = () => readFileSync(
          log,
          'utf8',
        ).trimEnd()
          .split('\n')
          .map(line => JSON.parse(line))
        const queued = records().find(record => record.event?.type === 'task.steering.queued' && record.event.data.message.id === 'read-one')
        expect(queued.event.data.message.text).toBe('Read this instruction without replaying its effect')
        const claim = queued.event.data.message.queuedFor
        const args = [
          'task',
          'ack',
          id,
          'read-one',
          '--session',
          claim.session,
          '--generation',
          JSON.stringify(claim.generation),
          '--titan',
          scope.id,
          '--json',
        ]
        const workerEnv = {
          ...env(),
          OTHRYS_ACTOR: `worker:${id}`,
          OTHRYS_TASK: id,
        }
        const acknowledgements = () => records().filter(record => record.event?.type === 'task.steering.handled')
        expect(acknowledgements()).toHaveLength(0)
        const wrongActor = await othrys({
          args,
          env: env(),
        })
        expect(wrongActor.status).not.toBe(0)
        expect(JSON.parse(wrongActor.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })
        const actorOverride = await othrys({
          args: [
            ...args,
            '--actor',
            `worker:${id}`,
          ],
          env: env(),
        })
        expect(actorOverride.status).toBe(2)
        expect(JSON.parse(actorOverride.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })
        const otherWorker = await othrys({
          args,
          env: {
            ...workerEnv,
            OTHRYS_ACTOR: 'worker:another-task',
            OTHRYS_TASK: 'another-task',
          },
        })
        expect(otherWorker.status).not.toBe(0)
        expect(JSON.parse(otherWorker.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })
        const permissionAttempt = await othrys({
          args: [
            ...args,
            '--choice',
            'allow',
          ],
          env: workerEnv,
        })
        expect(permissionAttempt.status).toBe(2)
        expect(JSON.parse(permissionAttempt.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })
        const staleSession = args.map(value => value === claim.session ? 'claude:another-session' : value)
        const refusedSession = await othrys({
          args: staleSession,
          env: workerEnv,
        })
        expect(refusedSession.status).not.toBe(0)
        expect(JSON.parse(refusedSession.stderr)).toMatchObject({ code: 'STALE_CLAIM' })
        const staleGeneration = args.map(value => value === JSON.stringify(claim.generation)
          ? JSON.stringify({ native: `${id}\u0000${queued.id}` }) : value)
        const staleAssignment = await othrys({
          args: staleGeneration,
          env: workerEnv,
        })
        expect(staleAssignment.status).not.toBe(0)
        expect(JSON.parse(staleAssignment.stderr)).toMatchObject({ code: 'STALE_CLAIM' })
        expect(acknowledgements()).toHaveLength(0)
        const accepted = await othrys({
          args,
          env: workerEnv,
        })
        expect(
          accepted.status,
          accepted.stderr,
        ).toBe(0)
        expect(parsed(accepted)).toMatchObject({
          instruction: 'read-one',
          acknowledged: 'read',
        })
        const saved = acknowledgements()
        expect(saved).toHaveLength(1)
        expect((await othrys({
          args,
          env: workerEnv,
        })).status).toBe(0)
        expect(acknowledgements()).toEqual(saved)
        await app.restart()
        const retry = await othrys({
          args,
          env: workerEnv,
        })
        expect(
          retry.status,
          retry.stderr,
        ).toBe(0)
        expect(acknowledgements()).toEqual(saved)
        expect(acknowledgements().some(record => record.event.data.message === 'leave-pending')).toBe(false)
        await scope.owner({
          args: [
            'task',
            'detach',
            id,
          ],
        })
        const detached = await othrys({
          args,
          env: workerEnv,
        })
        expect(detached.status).not.toBe(0)
        expect(JSON.parse(detached.stderr)).toMatchObject({ code: 'STALE_CLAIM' })
        expect(acknowledgements()).toEqual(saved)
      },
    )

    it(
      'starts through the service entry path and isolates concurrent Titan notices and retries',
      async ({ onTestFinished }) => {
        const serverEnv = {
          ...env(),
          OTHRYS_HOME: titan.folder({ name: 'cli-serve-home' }),
        }
        const child = spawn(
          process.execPath,
          [
            join(
              dirname(CLI),
              'othrys-axi.js',
            ),
            'serve',
            '--port',
            '0',
            '--json',
          ],
          {
            env: serverEnv,
          },
        )
        let stdout = '', stderr = ''
        child.stdout.on(
          'data',
          chunk => stdout += String(chunk),
        )
        child.stderr.on(
          'data',
          chunk => stderr += String(chunk),
        )
        onTestFinished(async () => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM')
          }

          await until({
            what: 'the scratch server to stop',
            check: () => child.exitCode !== null || child.signalCode !== null,
          })
        })
        const line = await until({
          what: 'the scratch server startup receipt',
          check: () => {
            if (child.exitCode !== null) {
              throw new Error(stderr)
            }

            return stdout.includes('\n') && stdout.split('\n')[0]
          },
        })
        const startup = JSON.parse(line)
        expect(startup).toMatchObject({
          server: 'running',
          url: expect.stringMatching(/^http:/),
        })

        const command = async ({ args }: { args: string[] }) => {
          const result = await othrys({
            args: [
              ...args,
              '--json',
            ],
            env: serverEnv,
          })
          expect(
            result.status,
            result.stderr || result.stdout,
          ).toBe(0)

          return parsed(result)
        }

        const page = await openPage({
          port: Number(new URL(startup.url).port),
          titanId: 'default',
          token: readFileSync(
            join(
              serverEnv.OTHRYS_HOME,
              'token',
            ),
            'utf8',
          ).trim(),
        })
        onTestFinished(() => page.close())
        expect(await page.send({
          name: 'titan',
          args: [
            'create',
            'second',
            '--helper',
            'off',
            '--reason',
            'Isolate receipts',
          ],
        })).toMatchObject({ type: 'receipt' })
        const folderTaskArgs = [
          'task',
          'create',
          '--actor',
          'titan',
          '--titan',
          'second',
          '--title',
          'Folder task',
          '--folder',
          titan.folder({ name: 'unmapped-repository' }),
          '--event-id',
          'shared-create-id',
        ]
        const explainedTaskArgs = [
          'task',
          'create',
          '--actor',
          'titan',
          '--titan',
          'default',
          '--title',
          'Explained task',
          '--reason',
          'Exercise isolated receipts',
          '--event-id',
          'shared-create-id',
        ]
        const folderTask = await command({ args: folderTaskArgs })
        const [
          folderTaskRetry,
          explainedTask,
        ] = await Promise.all([
          command({ args: folderTaskArgs }),
          command({ args: explainedTaskArgs }),
        ])
        const explainedTaskRetry = await command({ args: explainedTaskArgs })
        expect(folderTask.notices).toHaveLength(2)
        expect(folderTaskRetry.notices).toEqual(folderTask.notices)
        expect(folderTaskRetry.task).toBe(folderTask.task)
        expect(explainedTask.notices ?? []).toEqual([])
        expect(explainedTaskRetry.notices ?? []).toEqual([])
        expect(explainedTaskRetry.task).toBe(explainedTask.task)
        expect(explainedTask.task).not.toBe(folderTask.task)
      },
    )

    it(
      'rejects removed commands and unknown flags without hint output',
      async () => {
        const beforeView = await titan.owner({
          args: [
            'view',
            'show',
          ],
        })

        for (const args of [
          [
            'task',
            'not-a-real-action',
          ],
          [
            'column',
            'resize',
            'queued',
            '--width',
            '600',
          ],
          [
            'serve',
            '--port',
            '65536',
          ],
          [
            'serve',
            '--port',
            '0',
            '--port',
            '0',
          ],
          [
            'setup',
            'postgres',
            '--preview',
            '--check',
          ],
          ['toString'],
          [
            'send',
            '--task=',
            '--text',
            'This must stay out of Titan chat',
          ],
          [
            'titan',
            '--json=false',
          ],
          [
            'send',
            '--text',
            'Unexpected revision',
            '--if-revision',
            '1',
          ],
          [
            'titan',
            '--full',
          ],
        ]) {
          const refused = await run({
            args: [
              ...args,
              '--json',
            ],
          })
          expect(refused.status).toBe(2)
          const refusal = JSON.parse(refused.stderr)
          expect(refusal).toMatchObject({ code: 'VALIDATION_ERROR' })

          if (args[0] === 'column') {
            expect(refusal.error).toContain('unknown command')
          }

          expect(refused.stdout).toBe('')
          expect(refused.stderr).not.toContain('help[')
        }

        expect(await titan.owner({
          args: [
            'view',
            'show',
          ],
        })).toEqual(beforeView)

        const literal = await run({
          args: [
            'send',
            '--text=--json',
            '--json',
          ],
        })
        expect(literal.status).toBe(0)
      },
    )
  },
)

it(
  'a second server on the same home names the address of the one that runs',
  async () => {
    await expect(claimServer()).rejects.toMatchObject({
      code: 'ALREADY_RUNNING',
      help: [expect.stringContaining(`http://127.0.0.1:${app.port()}/`)],
    })
  },
)

it(
  'a refused command says what to do instead',
  async () => {
    const refused = await run({
      args: [
        'setup',
        'nowhere',
      ],
    })
    expect(refused.stderr).toContain('unknown setup target: nowhere\nRun `othrys setup`')
  },
)

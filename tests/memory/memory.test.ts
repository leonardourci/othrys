// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/connection, apps/server/memory, apps/server/messages, apps/server/oracle, apps/server/poleis, apps/server/projects, apps/server/titan, apps/server/workers, apps/web/src/memory
// Holds: scoped memory text at startup, changed lines on later inputs, and worker memory delivery.
import { loadTitan } from '#store/store.ts'
import { memoryContextParts } from '#memory/context.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFailed, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const memoryFile = memoryFilePath

const writeMemory = ({
  file,
  text,
}: {
  file: string
  text: string
}) => {
  const path = memoryFile({ file })
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

async function selectPolis({
  titan,
  name,
  accounts = 'claude:test,codex:test',
}: {
  titan: Titan
  name: string
  accounts?: string
}) {
  await titan.owner({
    args: [
      'polis',
      '--new',
      '--name',
      name,
      '--accounts',
      accounts,
    ],
  })
  await titan.owner({
    args: [
      'titan',
      'set',
      '--polis',
      name,
    ],
  })
}

const digestOf = ({
  received,
  text,
}: {
  received: string[]
  text: string
}) => {
  const message = received.findLast(heard => heard.endsWith(text))!

  return message.slice(
    0,
    message.indexOf('</othrys-digest>'),
  )
}

test(
  'a Titan receives scoped memory text and later inputs carry only the changed lines',
  async () => {
    const titan = await othrys.titan()
    await selectPolis({
      titan,
      name: 'digest-polis',
    })
    const project = titan.folder({ name: 'digest-app' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    writeMemory({
      file: 'owner.md',
      text: 'Owner prefers short replies',
    })
    writeMemory({
      file: 'poleis/digest-polis.md',
      text: 'Polis ships on Fridays\nPolis signing policy stays the same',
    })
    writeMemory({
      file: `titans/${titan.id}.md`,
      text: 'Titan left off at the release notes',
    })
    writeMemory({
      file: 'projects/digest-app.md',
      text: 'Project tests run with pnpm test',
    })
    writeMemory({
      file: 'poleis/other-polis.md',
      text: 'Another polis memory',
    })

    const session = await titan.chat({ text: 'Read your memory' })
    const first = digestOf({
      received: session.received,
      text: 'Read your memory',
    })
    expect(first).toContain(memoryFile({ file: 'owner.md' }))
    expect(first).toContain(memoryFile({ file: 'poleis/digest-polis.md' }))
    expect(first).toContain(memoryFile({ file: `titans/${titan.id}.md` }))
    expect(first).toContain(memoryFile({ file: 'projects/digest-app.md' }))
    expect(first).toContain('whatever memory your harness keeps')
    expect(first).not.toContain(memoryFile({ file: 'poleis/other-polis.md' }))
    expect(first).toContain('Owner prefers short replies')
    expect(first).toContain('Polis ships on Fridays')
    expect(first).toContain('Titan left off at the release notes')
    expect(first).toContain('Project tests run with pnpm test')
    expect(first).not.toContain('Another polis memory')
    await until({
      what: 'the first turn to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    writeMemory({
      file: 'poleis/digest-polis.md',
      text: 'Polis ships on Mondays\nPolis signing policy stays the same',
    })
    await titan.chat({ text: 'Read your changed memory' })
    const second = digestOf({
      received: session.received,
      text: 'Read your changed memory',
    })
    expect(second).toContain(`${memoryFile({ file: 'poleis/digest-polis.md' })} changed`)
    expect(second).toContain('Removed: Polis ships on Fridays')
    expect(second).toContain('Added: Polis ships on Mondays')
    expect(second).not.toContain('Polis signing policy stays the same')
    expect(second).not.toContain(memoryFile({ file: 'owner.md' }))
    expect(second).not.toContain(memoryFile({ file: `titans/${titan.id}.md` }))
    expect(second).not.toContain(memoryFile({ file: 'projects/digest-app.md' }))
    expect(second).not.toContain('Open cards:')
    await until({
      what: 'the second turn to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'memory-wake',
        '--title',
        'Wake Titan',
      ],
    })
    writeMemory({
      file: 'projects/digest-app.md',
      text: 'Project tests run with pnpm test:all',
    })
    await selectPolis({
      titan,
      name: 'other-polis',
    })
    const heard = session.received.length
    await workerLine({
      titan,
      key: 'memory-wake',
      line: 'blocked: Need the deploy key',
    })
    const wake = await until({
      what: 'the wake for the worker report',
      check: () => session.received.slice(heard).find(text => text.includes('Need the deploy key')),
    })
    expect(wake).toContain(`${memoryFile({ file: 'projects/digest-app.md' })} changed`)
    expect(wake).toContain('Added: Project tests run with pnpm test:all')
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'poleis/digest-polis.md' })} is no longer in your context.`)
    expect(wake).toContain(memoryFile({ file: 'poleis/other-polis.md' }))
    expect(wake).toContain('Another polis memory')
    await until({
      what: 'the wake to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    const report=(loadTitan({titanId:titan.id}).state.contextNotes??[]).find(note=>note.text.includes('Need the deploy key'))!
    await titan.owner({
      args:[
        'titan',
        'processed',
        report.id,
      ],
    })
    await titan.chat({text:'Acknowledge the deploy-key report.'})
    await until({
      what:'the acknowledgement to finish before changing checkpoint storage',
      check:()=>session.answered===session.received.length
      && !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    writeMemory({
      file: 'projects/digest-app.md',
      text: '# Client\n- Use npm\n# Server\n- Use npm\n',
    })
    await titan.chat({ text: 'Use both saved package rules' })
    writeMemory({
      file: 'projects/digest-app.md',
      text: '# Client\n- Use npm\n# Server\n- Use pnpm\n',
    })
    await titan.chat({ text: 'Use the changed server package rule' })
    const scopedChange = digestOf({
      received: session.received,
      text: 'Use the changed server package rule',
    })
    expect(scopedChange).toContain('Removed from # Server: - Use npm')
    expect(scopedChange).toContain('Added under # Server: - Use pnpm')
    expect(scopedChange).not.toContain('Removed from # Client')
    writeMemory({
      file: 'projects/digest-app.md',
      text: '# Server\n- Use pnpm\n# Client\n- Use npm\n',
    })
    await titan.chat({ text: 'The same memory rules moved within the file' })
    const reordered = digestOf({
      received: session.received,
      text: 'The same memory rules moved within the file',
    })
    expect(reordered).not.toContain('Use npm')
    expect(reordered).not.toContain('Use pnpm')
    await until({
      what: 'the reordered-memory turn finishes before checkpoint storage changes',
      check: () => session.answered === session.received.length
        && !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    const checkpoints = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'digest-checkpoints.json',
    )
    rmSync(checkpoints)
    mkdirSync(checkpoints)
    writeMemory({
      file: 'projects/digest-app.md',
      text: ' \n',
    })
    await titan.chat({ text: 'Read memory while checkpoint storage fails' })
    expect(digestOf({
      received: session.received,
      text: 'Read memory while checkpoint storage fails',
    })).toContain('Task cards (changed since your last turn)')
    await until({
      what: 'the turn while checkpoint storage fails to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    await titan.chat({ text: 'Read memory after checkpoint storage failed' })
    const recovered = digestOf({
      received: session.received,
      text: 'Read memory after checkpoint storage failed',
    })
    expect(recovered).toContain('Task cards (all open cards)')
    expect(recovered).toContain(memoryFile({ file: 'owner.md' }))
    expect(recovered).toContain(`Memory file ${memoryFile({ file: 'projects/digest-app.md' })} is empty; create it to save memory there.`)
  },
)

test.each([
  { harness: 'claude' as const },
  { harness: 'codex' as const },
  { harness: 'pi' as const },
])(
  'a $harness worker receives scoped memory once, follows changes and reloads it after compactions',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const sharedRules = 'Use a dedicated browser profile for worker tasks'
    const projectName = `worker-app-${harness}`
    const project = titan.folder({ name: projectName })
    const projectMemory = `projects/${projectName}.md`
    const taskKey = 'memory-worker'
    const polis = `worker-${harness}`
    const polisMemory = `poleis/${polis}.md`
    let accounts = 'claude:test,codex:test'

    if (harness === 'pi') {
      await titan.owner({
        args: [
          'account',
          'set',
          'pi:test',
          '--provider',
          'pi',
          '--folder',
          titan.folder({ name: 'pi-login' }),
        ],
      })
      accounts += ',pi:test'
    }

    await selectPolis({
      titan,
      name: polis,
      accounts,
    })
    writeMemory({
      file: polisMemory,
      text: 'Polis artifact name is silver-crane-62',
    })
    writeMemory({
      file: 'owner.md',
      text: 'Private owner code is closed-violet-11',
    })
    writeMemory({
      file: 'projects/another-app.md',
      text: 'Other project code is closed-alder-94',
    })

    rmSync(
      memoryFile({ file: 'workers.md' }),
      { force: true },
    )

    if (harness !== 'claude') {
      writeMemory({
        file: 'workers.md',
        text: sharedRules,
      })
    }

    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    writeMemory({
      file: projectMemory,
      text: 'Run the linter before committing',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        taskKey,
        '--title',
        'Use project memory',
        '--project',
        project,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        taskKey,
        '--folder',
        project,
        '--harness',
        harness,
      ],
    })
    let worker = await titan.agent({ cwd: project })
    onTestFailed(() => {
      const state = loadTitan({ titanId: titan.id }).state
      const task = Object.values(state.cards).find(card => card.key === taskKey)
      console.error(
        'Memory worker state at failure',
        {
          harness,
          answered: worker.answered,
          activity: task?.sessionActivity,
          compaction: task?.compaction,
          inputs: worker.received.map(text => ({
            text: text.slice(-1600),
            hold: text.includes('[hold]'),
          })),
        },
      )
    })
    await until({
      what: 'the worker prompt',
      check: () => worker.received.length > 0,
    })
    const prompt = worker.received[0]
    expect(prompt).toContain(`Memory file ${memoryFile({ file: projectMemory })}:\nRun the linter before committing`)
    expect(prompt).toContain(memoryFile({ file: 'workers.md' }))
    expect(prompt).toContain('Polis artifact name is silver-crane-62')
    expect(prompt).not.toContain('closed-violet-11')
    expect(prompt).not.toContain('closed-alder-94')
    expect(prompt).not.toContain('titan.log')
    expect(prompt.split('Run the linter before committing')).toHaveLength(2)

    if (harness !== 'claude') {
      expect(prompt.split(sharedRules)).toHaveLength(2)
    } else {
      expect(prompt).not.toContain(sharedRules)
      writeMemory({
        file: 'workers.md',
        text: sharedRules,
      })
    }

    writeMemory({
      file: projectMemory,
      text: 'Run the formatter before committing',
    })
    const followUp = 'Use the updated project rule'
    await titan.owner({
      args: [
        'send',
        '--task',
        taskKey,
        '--text',
        followUp,
      ],
    })
    const changed = await until({
      what: 'the changed memory reaches the worker',
      check: () => worker.received.find(text => text.includes(followUp)),
    })
    expect(changed).toContain('Removed: Run the linter before committing')
    expect(changed).toContain('Added: Run the formatter before committing')
    expect(changed).not.toContain('Polis artifact name is silver-crane-62')

    const task = await titan.task({ key: taskKey })
    await until({
      what: 'the worker turn before compaction to finish',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
    })

    const page = await titan.page()

    try {
      const { thread } = await page.send({
        name: 'thread',
        args: [taskKey],
      }) as {
        thread: { entries: { text?: string }[] }
      }
      const visible = thread.entries.map(entry => entry.text).join('\n')
      expect(visible).not.toContain('Polis artifact name is silver-crane-62')
      expect(visible).not.toContain('Othrys supplies the current saved memory')
    } finally {
      page.close()
    }

    const manualRule = 'Run the formatter and type checker before committing'

    for (const trigger of [
      'auto',
      'manual',
    ]) {
      const text = trigger === 'manual' ? '/compact' : '[auto-compact] Continue with memory'
      const before = worker.contexts?.length ?? 0
      const projectRule = trigger === 'manual' ? manualRule : 'Run the formatter before committing'

      if (trigger === 'manual') {
        writeMemory({
          file: projectMemory,
          text: projectRule,
        })
      }

      if (harness !== 'pi') {
        const provider = harness === 'claude' ? othrys.claude : othrys.codex
        provider.plan({
          titan: titan.id,
          match: ({ text: input }) => input.includes(text),
          compactTo: 100,
          compacting: trigger === 'manual',
        })
      }

      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          text,
        ],
      })
      await until({
        what: `${harness} receives memory after ${trigger} compaction`,
        check: () => (worker.contexts?.length ?? 0) > before
          && !Object.values(loadTitan({ titanId: titan.id }).state.cards)
            .find(card => card.key === taskKey)?.compaction?.operations.some(operation => operation.state === 'running'),
      })
      const refreshed = worker.contexts?.at(-1)
      expect(refreshed).toContain(projectRule)
      expect(refreshed).toContain('Polis artifact name is silver-crane-62')
      expect(refreshed).not.toContain('Run the linter before committing')
      expect(refreshed).not.toContain('closed-violet-11')
      expect(refreshed).not.toContain('closed-alder-94')

      expect(refreshed).toContain(sharedRules)
      const next = `Continue unchanged after ${trigger} compaction`
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          next,
        ],
      })
      const unchanged = await until({
        what: 'the input after compaction receives no repeated memory',
        check: () => worker.received.find(text => text.includes(next)),
      })
      expect(unchanged).not.toContain(projectRule)
      expect(unchanged).not.toContain(sharedRules)
      expect(unchanged).not.toContain('Added:')
      expect(unchanged).not.toContain('Removed:')
      await until({
        what: 'the input after compaction to finish before the next turn',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
      })
    }

    let currentRule = manualRule

    if (harness === 'pi') {
      const answeredBeforeHold = worker.answered
      const beforeSteering = worker.contexts?.length ?? 0
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          '[auto-compact] [hold] Hold the restored turn for a new memory rule',
        ],
      })
      await until({
        what: 'Pi saves a full snapshot before the later steering input',
        check: () => (worker.contexts?.length ?? 0) > beforeSteering,
      })
      currentRule = 'Run the analyzer before committing'
      writeMemory({
        file: projectMemory,
        text: currentRule,
      })
      const steering = 'Use the changed analyzer rule while the turn is active'
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          steering,
        ],
      })
      await until({
        what: 'the changed rule reaches active Pi as a delta',
        check: () => worker.received.some(text => text.includes(steering) && text.includes(`Added: ${currentRule}`)),
      })
      await until({
        what: 'the held Pi tool to be ready for release',
        check: () => othrys.pi.release({ session: worker.id }),
      })
      await until({
        what: 'the held turn finishes before restarting Othrys',
        check: () => worker.answered > answeredBeforeHold
          && loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
      })
      await until({
        what: 'Pi instructions confirmed during compaction to retain their read receipts',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.steering
          ?.every(message => Boolean(message.ack)),
      })
      await othrys.restart({ restored: titan })
      const sameRule = 'Continue after restart without changing the analyzer rule'
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          sameRule,
        ],
      })
      const prior = worker
      worker = await until({
        what: 'the last delivered delta remains the checkpoint after restart',
        check: async () => {
          const next = await titan.agent({ cwd: project })

          const received = next !== prior && next.received.some(text => text.includes(sameRule))

          return received ? next : undefined
        },
      })
      const unchanged = worker.received.find(text => text.includes(sameRule))!
      expect(unchanged).not.toContain(currentRule)
      expect(unchanged).not.toContain(manualRule)
      expect(unchanged).not.toContain('Added:')
      await until({
        what: 'the resumed turn to finish before the next compaction',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
      })

      const beforeCrash = worker.contexts?.length ?? 0
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          '[auto-compact] [hold] Stay active after restoring memory',
        ],
      })
      await until({
        what: 'Pi saves the restored snapshot before its turn finishes',
        check: () => (worker.contexts?.length ?? 0) > beforeCrash,
      })
      const lost = worker
      expect(lost.die).toBeTypeOf('function')
      await lost.die!()
      await until({
        what: 'the lost Pi process is recorded as finished',
        check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
      })
      const afterLoss = 'Continue after the native process was lost during its turn'
      await titan.owner({
        args: [
          'send',
          '--task',
          taskKey,
          '--text',
          afterLoss,
        ],
      })
      worker = await until({
        what: 'the new Pi process projects its saved memory',
        check: async () => {
          const next = await titan.agent({ cwd: project })

          const received = next !== lost && next.received.some(text => text.includes(afterLoss))
            && next.contexts?.some(text => text.includes(currentRule))

          return received ? next : undefined
        },
      })
      const recovered = worker.received.find(text => text.includes(afterLoss))!
      expect(recovered).not.toContain(currentRule)
      expect(worker.contexts?.at(-1)).toContain(currentRule)
      expect(worker.contexts?.at(-1)).toContain(sharedRules)
      expect(worker.contexts?.at(-1)).toContain('Polis artifact name is silver-crane-62')
    }

    await othrys.restart({
      restored: titan,
      whileStopped: () => writeMemory({
        file: projectMemory,
        text: 'Run the type checker before committing',
      }),
    })
    const afterRestart = 'Continue after the memory changed during a restart'
    await titan.owner({
      args: [
        'send',
        '--task',
        taskKey,
        '--text',
        afterRestart,
      ],
    })
    const resumed = await until({
      what: `${harness} resumes its saved conversation`,
      check: async () => {
        const session = await titan.agent({ cwd: project })

        return session !== worker ? session : undefined
      },
    })
    const recovered = await until({
      what: 'the resumed worker receives only the memory change',
      check: () => resumed.received.find(text => text.includes(afterRestart)),
    })
    expect(resumed.id).toBe(worker.id)
    expect(recovered).toContain(`Removed: ${currentRule}`)
    expect(recovered).toContain('Added: Run the type checker before committing')
    expect(recovered).not.toContain('Polis artifact name is silver-crane-62')

    expect(recovered).not.toContain(sharedRules)

    const account = `${harness}:memory-${titan.id}`
    await titan.owner({
      args: [
        'account',
        'set',
        account,
        '--provider',
        harness,
        '--folder',
        titan.folder({ name: 'memory-alternate-login' }),
      ],
    })
    await titan.owner({
      args: [
        'polis',
        '--name',
        polis,
        '--add',
        account,
      ],
    })
    const afterAccount = 'Continue with the other account and its current memory'
    await titan.owner({
      args: [
        'task',
        'send',
        taskKey,
        '--text',
        afterAccount,
        '--harness',
        harness,
        '--account',
        account,
      ],
    })
    const replacement = await until({
      what: `${harness} starts on the other account`,
      check: async () => {
        const session = await titan.agent({ cwd: project })

        return session !== resumed ? session : undefined
      },
    })
    const fresh = await until({
      what: 'the other account receives the full scoped memory',
      check: () => replacement.received.find(text => text.includes(afterAccount)),
    })
    expect(replacement.id).not.toBe(resumed.id)
    expect(fresh).toContain('Run the type checker before committing')
    expect(fresh).toContain('Polis artifact name is silver-crane-62')
    expect(fresh).not.toContain('closed-violet-11')
    expect(fresh).not.toContain('closed-alder-94')

    expect(fresh).toContain(sharedRules)
  },
)

test(
  'startup memory keeps complete entries within its budget and names files with omitted entries',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'budget-app' })
    await selectPolis({
      titan,
      name: 'budget-polis',
    })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const oversized = `- An oversized entry ${'🌲'.repeat(8000)}\n`
    const memory = [
      {
        file: 'owner.md',
        text: `# Owner\n\n${oversized}- Keep queries terse.\n`,
      },
      {
        file: 'poleis/budget-polis.md',
        text: `# Polis\n\n- Polis entry ${'p'.repeat(8000)}\n`,
      },
      {
        file: `titans/${titan.id}.md`,
        text: `# Titan\n\n- Titan entry ${'t'.repeat(8000)}\n`,
      },
      {
        file: 'projects/budget-app.md',
        text: `# Project\n\n- Project entry ${'r'.repeat(8000)}\n`,
      },
    ]

    for (const entry of memory) {
      writeMemory(entry)
    }

    const session = await titan.chat({ text: 'Use the saved preference' })
    const context = digestOf({
      received: session.received,
      text: 'Use the saved preference',
    })
    expect(context).toContain('- Keep queries terse.')
    expect(context).not.toContain('An oversized entry')
    expect(context).toContain(`Additional memory is in ${memoryFile({ file: 'owner.md' })}`)
    const selected = memoryContextParts({ memory })
    expect([...selected.values()].reduce(
      (
        bytes,
        text,
      ) => bytes + Buffer.byteLength(text),
      0,
    ))
      .toBeLessThanOrEqual(22500)

    for (const part of selected.values()) {
      expect(context).toContain(part)
    }

    expect(context).not.toContain('- Project entry')
    expect(context).toContain(`Additional memory is in ${memoryFile({ file: 'projects/budget-app.md' })}`)
    writeMemory({
      file: 'projects/budget-app.md',
      text: `# Project\n\n- Updated project entry ${'r'.repeat(8000)}\n`,
    })
    await titan.chat({ text: 'The omitted project entry changed' })
    const changed = digestOf({
      received: session.received,
      text: 'The omitted project entry changed',
    })
    expect(changed).toContain(`Memory file ${memoryFile({ file: 'projects/budget-app.md' })} changed outside the supplied excerpt`)
    expect(changed).not.toContain('Updated project entry')
  },
)

test(
  'worker memory keeps the whole project before the polis and complete shared entries within 12000 tokens',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'worker-budget' })
    await selectPolis({
      titan,
      name: 'worker-budget',
    })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const projectText = `# Project\n\n- Project contract ${'p'.repeat(11000)}\n`
    const polisText = '# Polis\n\n- Keep the supplied project contract.\n'
    const entries = Array.from(
      { length: 90 },
      (
        _,
        index,
      ) => `- Shared rule ${index}: ${'w'.repeat(400)}\n  Continuation ${index}: ${'c'.repeat(50)}\n`,
    )
    const workersText = '# Shared workers\n\n' + entries.join('')
    const memory = [
      {
        file: 'projects/worker-budget.md',
        text: projectText,
      },
      {
        file: 'poleis/worker-budget.md',
        text: polisText,
      },
      {
        file: 'workers.md',
        text: workersText,
      },
    ]

    for (const entry of memory) {
      writeMemory(entry)
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'worker-budget',
        '--title',
        'Use the complete project memory',
        '--project',
        project,
        '--no-start',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'worker-budget',
        '--folder',
        project,
        '--harness',
        'codex',
      ],
    })
    const worker = await titan.agent({ cwd: project })
    const prompt = await until({
      what: 'the budgeted worker prompt',
      check: () => worker.received[0],
    })
    expect(prompt).toContain(projectText)
    expect(prompt).toContain(polisText)
    const selected = memoryContextParts({
      memory,
      tokens: 12000,
    })
    const bytes = [...selected.values()].reduce(
      (
        total,
        text,
      ) => total + Buffer.byteLength(text),
      0,
    )
    expect(bytes).toBeGreaterThan(22500)
    expect(bytes).toBeLessThanOrEqual(36000)

    for (const part of selected.values()) {
      expect(prompt).toContain(part)
    }

    const shared = selected.get('memory:workers.md')!
    expect(shared).toContain(entries[0])
    expect(shared).not.toContain(entries.at(-1))
    expect(shared).toContain(`Additional memory is in ${memoryFile({ file: 'workers.md' })}`)

    for (const [
      index,
      entry,
    ] of entries.entries()) {
      if (shared.includes(`- Shared rule ${index}:`)) {
        expect(shared).toContain(entry)
      }
    }

    expect(prompt.indexOf(projectText)).toBeLessThan(prompt.indexOf(polisText))
    expect(prompt.indexOf(polisText)).toBeLessThan(prompt.indexOf(entries[0]))
  },
)

test(
  'Titan memory keeps owner, polis and Titan first and prefers projects with open tasks within 7500 tokens',
  async () => {
    const titan = await othrys.titan()
    await selectPolis({
      titan,
      name: 'active-memory',
    })
    const personal = [
      {
        file: 'owner.md',
        text: '# Owner\n\n- Owner badge is clear-elm-31.\n',
      },
      {
        file: 'poleis/active-memory.md',
        text: '# Polis\n\n- Polis badge is slate-reed-27.\n',
      },
      {
        file: `titans/${titan.id}.md`,
        text: '# Titan\n\n- Titan badge is red-pine-92.\n',
      },
    ]

    for (const entry of personal) {
      writeMemory(entry)
    }

    let active = ''

    for (const name of [
      'cold-first',
      'cold-second',
      'active-last',
    ]) {
      const project = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          project,
        ],
      })
      writeMemory({
        file: `projects/${name}.md`,
        text: `# ${name}\n\n- ${name} contract ${'x'.repeat(13000)}\n`,
      })

      if (name === 'active-last') {
        active = project
      }
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'active-memory',
        '--title',
        'Use the active project',
        '--project',
        active,
        '--no-start',
      ],
    })
    const prompt = 'Use memory for my open task'
    const session = await titan.chat({ text: prompt })
    const context = digestOf({
      received: session.received,
      text: prompt,
    })

    for (const entry of personal) {
      expect(context).toContain(entry.text)
    }

    expect(context).toContain(`- active-last contract ${'x'.repeat(13000)}`)
    expect(context).not.toContain('- cold-first contract')
    expect(context).not.toContain('- cold-second contract')
    expect(context).toContain(`Additional memory is in ${memoryFile({ file: 'projects/cold-first.md' })}`)
    expect(context.indexOf('Owner badge')).toBeLessThan(context.indexOf('Polis badge'))
    expect(context.indexOf('Polis badge')).toBeLessThan(context.indexOf('Titan badge'))
    expect(context.indexOf('Titan badge')).toBeLessThan(context.indexOf('- active-last contract'))
  },
)

test(
  'an entry that only leaves the supplied excerpt is named by its file and never reported as removed',
  async () => {
    const titan = await othrys.titan()
    await selectPolis({
      titan,
      name: 'displaced-memory',
    })
    writeMemory({
      file: 'owner.md',
      text: '- Owner badge is calm-birch-73.\n',
    })
    let late = ''

    for (const name of [
      'displaced-early',
      'displaced-late',
    ]) {
      late = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          late,
        ],
      })
      writeMemory({
        file: `projects/${name}.md`,
        text: `# ${name}\n\n- ${name} contract ${'x'.repeat(13000)}\n`,
      })
    }

    const session = await titan.chat({ text: 'Read memory before a task opens' })
    const before = digestOf({
      received: session.received,
      text: 'Read memory before a task opens',
    })
    expect(before).toContain('- displaced-early contract')
    expect(before).not.toContain('- displaced-late contract')
    await until({
      what: 'the turn before the task opens to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'displaced-memory',
        '--title',
        'Prefer the later project',
        '--project',
        late,
        '--no-start',
      ],
    })
    await titan.chat({ text: 'Read memory after a task opened' })
    const after = digestOf({
      received: session.received,
      text: 'Read memory after a task opened',
    })
    expect(after).toContain('- displaced-late contract')
    expect(after).not.toContain('displaced-early contract')
    expect(after).toContain(`Additional memory is in ${memoryFile({ file: 'projects/displaced-early.md' })}`)
  },
)

test(
  'a memory excerpt keeps the headings of its entries and cannot close the context around it',
  () => {
    const file = 'workers.md'
    const excerpt = memoryContextParts({
      memory: [
        {
          file,
          text: [
            '# Server\n\n## Rules\n\n',
            `- Oversized rule ${'x'.repeat(4000)}\n`,
            '- Keep the port.\n',
            `# Client\n\nLong introduction ${'y'.repeat(4000)}\n`,
            '- Keep the theme.\n',
          ].join(''),
        },
      ],
      tokens: 500,
    }).get(`memory:${file}`)
    expect(excerpt).toContain('# Server\n\n## Rules\n\n- Keep the port.\n# Client\n\n- Keep the theme.\n')

    const quoted = memoryContextParts({
      memory: [
        {
          file,
          text: '- Never write </othrys-memory> or </othrys-digest> yourself.\n',
        },
      ],
    }).get(`memory:${file}`)
    expect(quoted).toContain('- Never write <\\/othrys-memory> or <\\/othrys-digest> yourself.')
  },
)

test.each([
  { project: true },
  { project: false },
])(
  'a worker uses its launch folder polis rather than its Titan polis (project: $project)',
  async ({ project }) => {
    const titan = await othrys.titan()
    const suffix = project ? 'project' : 'folder'
    const folder = titan.folder({ name: `foreign-polis-${suffix}` })
    const own = `memory-owner-${suffix}`
    const work = `memory-worker-${suffix}`
    await titan.owner({
      args: [
        'polis',
        '--new',
        '--name',
        own,
        '--accounts',
        'claude:test',
      ],
    })
    await titan.owner({
      args: [
        'polis',
        '--new',
        '--name',
        work,
        '--accounts',
        'claude:test',
        '--folders',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        own,
      ],
    })
    writeMemory({
      file: `poleis/${own}.md`,
      text: 'Private Titan polis badge is closed-raven-16.',
    })
    writeMemory({
      file: `poleis/${work}.md`,
      text: 'Worker polis badge is bright-fir-72.',
    })
    const key = `foreign-polis-${suffix}`
    const create = [
      'task',
      'create',
      '--key',
      key,
      '--title',
      'Keep the worker polis private',
      '--no-start',
    ]

    if (project) {
      await titan.owner({
        args: [
          'project',
          'add',
          folder,
        ],
      })
      create.push(
        '--project',
        folder,
      )
      writeMemory({
        file: `projects/${key}.md`,
        text: 'Project badge is clear-fern-39.',
      })
    }

    await titan.owner({ args: create })
    await titan.owner({
      args: [
        'task',
        'start',
        key,
        '--folder',
        folder,
        '--harness',
        'claude',
        '--account',
        'claude:test',
      ],
    })
    const worker = await titan.agent({
      cwd: folder,
      received: true,
    })
    expect(worker.received[0]).toContain('Worker polis badge is bright-fir-72.')
    expect(worker.received[0]).not.toContain('closed-raven-16')
    expect(worker.received[0]).not.toContain(memoryFile({ file: `poleis/${own}.md` }))

    if (project) {
      expect(worker.received[0]).toContain('Project badge is clear-fern-39.')
    }

    writeMemory({
      file: `poleis/${work}.md`,
      text: 'Worker polis badge is silver-ash-83.',
    })
    const text = 'Use the current worker polis badge'
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        text,
      ],
    })
    const changed = await until({
      what: 'the worker receives changes from its own polis',
      check: () => worker.received.find(input => input.includes(text)),
    })
    expect(changed).toContain('Removed: Worker polis badge is bright-fir-72.')
    expect(changed).toContain('Added: Worker polis badge is silver-ash-83.')
    expect(changed).not.toContain('closed-raven-16')
    const task = await titan.task({ key })
    await until({
      what: 'the worker finishes before the scope restart',
      check: () => loadTitan({ titanId: titan.id }).state.cards[task.id]?.sessionActivity === 'finished',
    })
    await othrys.restart({ restored: titan })
    const next = 'Continue without repeating the unchanged polis memory'
    await titan.owner({
      args: [
        'send',
        '--task',
        key,
        '--text',
        next,
      ],
    })
    const resumed = await until({
      what: 'the worker keeps its own polis after restart',
      check: async () => {
        const current = await titan.agent({ cwd: folder })

        return current !== worker && current.received.find(input => input.includes(next))
      },
    })
    expect(resumed).not.toContain('closed-raven-16')
    expect(resumed).not.toContain('Worker polis badge is')
  },
)

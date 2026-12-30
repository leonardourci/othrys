// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/connection, apps/server/memory, apps/server/messages, apps/server/oracle, apps/server/titan, apps/server/projects, apps/server/workers, apps/web/src/memory
// Holds: scoped memory text at startup, changed lines on later inputs, and worker memory delivery.
import { loadTitan } from '#store/store.ts'
import { memoryContextParts } from '#memory/context.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFailed, test } from 'vitest'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'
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

const openCard = ({
  titan,
  project,
  key,
}: {
  titan: Titan
  project: string
  key: string
}) => titan.owner({
  args: [
    'task',
    'create',
    '--no-start',
    '--key',
    key,
    '--title',
    `Work on ${key}`,
    '--project',
    project,
  ],
})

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
    const other = await othrys.titan()
    const project = titan.folder({ name: 'digest-app' })
    const extra = titan.folder({ name: 'digest-extra' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    await titan.owner({
      args: [
        'project',
        'add',
        extra,
      ],
    })
    await openCard({
      titan,
      project,
      key: 'digest-app-card',
    })
    await openCard({
      titan,
      project: extra,
      key: 'digest-extra-card',
    })
    writeMemory({
      file: 'projects/digest-extra.md',
      text: 'Extra project memory',
    })
    writeMemory({
      file: 'owner.md',
      text: 'Owner prefers short replies',
    })
    writeMemory({
      file: `titans/${titan.id}.md`,
      text: 'Titan ships on Fridays\nTitan signing policy stays the same',
    })
    writeMemory({
      file: 'projects/digest-app.md',
      text: 'Project tests run with pnpm test',
    })
    writeMemory({
      file: `titans/${other.id}.md`,
      text: 'Another Titan memory',
    })

    const session = await titan.chat({ text: 'Read your memory for digest-app and digest-extra' })
    const first = digestOf({
      received: session.received,
      text: 'Read your memory for digest-app and digest-extra',
    })
    expect(first).toContain(memoryFile({ file: 'owner.md' }))
    expect(first).toContain(memoryFile({ file: `titans/${titan.id}.md` }))
    expect(first).toContain(memoryFile({ file: 'projects/digest-app.md' }))
    expect(first).toContain('whatever memory your harness keeps')
    expect(first).not.toContain(memoryFile({ file: `titans/${other.id}.md` }))
    expect(first).toContain('Owner prefers short replies')
    expect(first).toContain('Titan ships on Fridays')
    expect(first).toContain('Project tests run with pnpm test')
    expect(first).not.toContain('Another Titan memory')
    await until({
      what: 'the first turn to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    writeMemory({
      file: `titans/${titan.id}.md`,
      text: 'Titan ships on Mondays\nTitan signing policy stays the same',
    })
    await titan.chat({ text: 'Read your changed memory' })
    const second = digestOf({
      received: session.received,
      text: 'Read your changed memory',
    })
    expect(second).toContain(`${memoryFile({ file: `titans/${titan.id}.md` })} changed`)
    expect(second).toContain('Removed: Titan ships on Fridays')
    expect(second).toContain('Added: Titan ships on Mondays')
    expect(second).not.toContain('Titan signing policy stays the same')
    expect(second).not.toContain(memoryFile({ file: 'owner.md' }))
    expect(second).not.toContain(memoryFile({ file: 'projects/digest-extra.md' }))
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
    await titan.owner({
      args: [
        'project',
        'remove',
        extra,
      ],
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
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'projects/digest-extra.md' })} is no longer in your context.`)
    expect(wake).not.toContain('Another Titan memory')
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
    await titan.chat({ text: 'Read memory after checkpoint storage failed for digest-app' })
    const recovered = digestOf({
      received: session.received,
      text: 'Read memory after checkpoint storage failed for digest-app',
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
    const titanMemory = `titans/${titan.id}.md`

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
    }

    writeMemory({
      file: titanMemory,
      text: '# Titan\n\nTitan habit is closed-heron-37\n\n## For my workers\n\nTitan artifact name is silver-crane-62\n\n## Later\n\nTitan plan is closed-heron-37\n',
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
    expect(prompt).toContain('Titan artifact name is silver-crane-62')
    expect(prompt).not.toContain('closed-heron-37')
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
    expect(changed).not.toContain('Titan artifact name is silver-crane-62')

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
      expect(visible).not.toContain('Titan artifact name is silver-crane-62')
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
      expect(refreshed).toContain('Titan artifact name is silver-crane-62')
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
      expect(worker.contexts?.at(-1)).toContain('Titan artifact name is silver-crane-62')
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
    expect(recovered).not.toContain('Titan artifact name is silver-crane-62')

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
    expect(fresh).toContain('Titan artifact name is silver-crane-62')
    expect(fresh).not.toContain('closed-violet-11')
    expect(fresh).not.toContain('closed-alder-94')

    expect(fresh).toContain(sharedRules)
  },
)

test(
  'memory over a limit keeps the entries that fit whole and names the files with omitted ones',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'budget-app' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    await openCard({
      titan,
      project,
      key: 'budget-card',
    })
    writeMemory({
      file: 'owner.md',
      text: `# Owner\n\n- An oversized entry ${'🌲'.repeat(8000)}\n- Keep queries terse.\n`,
    })
    writeMemory({
      file: `titans/${titan.id}.md`,
      text: `# Titan\n\n- Titan entry ${'t'.repeat(16000)}\n`,
    })
    writeMemory({
      file: 'projects/budget-app.md',
      text: `# Project\n\n- Project entry ${'r'.repeat(15000)}\n`,
    })

    const session = await titan.chat({ text: 'Use the saved preference for budget-app' })
    const context = digestOf({
      received: session.received,
      text: 'Use the saved preference for budget-app',
    })
    expect(context).toContain('- Keep queries terse.')
    expect(context).toContain(`- Titan entry ${'t'.repeat(16000)}`)
    expect(context).not.toContain('An oversized entry')
    expect(context).toContain(`Additional memory is in ${memoryFile({ file: 'owner.md' })}`)
    expect(context).not.toContain('- Project entry')
    expect(context).toContain(`Additional memory is in ${memoryFile({ file: 'projects/budget-app.md' })}`)
    writeMemory({
      file: 'projects/budget-app.md',
      text: `# Project\n\n- Updated project entry ${'r'.repeat(15000)}\n`,
    })
    await titan.chat({ text: 'The omitted project entry changed' })
    const changed = digestOf({
      received: session.received,
      text: 'The omitted project entry changed',
    })
    expect(changed).toContain(`Memory file ${memoryFile({ file: 'projects/budget-app.md' })} changed outside the supplied excerpt`)
    expect(changed).not.toContain('Updated project entry')

    editSettings({
      change: ({ document }) => {
        document.projects['budget-app']!.memoryTokens = 6000
      },
    })
    await titan.chat({ text: 'The limit of the project was raised' })
    expect(digestOf({
      received: session.received,
      text: 'The limit of the project was raised',
    })).toContain('- Updated project entry')
  },
)

test(
  'worker memory keeps the whole project and its Titan’s section for workers before complete shared entries, within 12000 tokens',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'worker-budget' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    const projectText = `# Project\n\n- Project contract ${'p'.repeat(11000)}\n`
    const titanMemory = `titans/${titan.id}.md`
    const section = `## For my workers\n\n- Workers’ rule ${'t'.repeat(6000)}`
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
        file: titanMemory,
        text: section,
      },
      {
        file: 'workers.md',
        text: workersText,
      },
    ]

    for (const entry of memory) {
      writeMemory(entry)
    }

    writeMemory({
      file: titanMemory,
      text: `# Titan\n\n- Only for the Titan\n\n${section}\n\n## Later\n\n- Only for the Titan\n`,
    })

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
    expect(prompt).toContain(section)
    expect(prompt).not.toContain('Only for the Titan')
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

    expect(prompt.indexOf(projectText)).toBeLessThan(prompt.indexOf(section))
    expect(prompt.indexOf(section)).toBeLessThan(prompt.indexOf(entries[0]))
  },
)

test(
  'a worker hears nothing of its Titan’s memory, not even where it is, when no section is for workers',
  async () => {
    const titan = await othrys.titan()
    const titanMemory = `titans/${titan.id}.md`
    writeMemory({
      file: titanMemory,
      text: '# Titan\n\n- Titan badge is closed-otter-52.\n',
    })
    const { worker } = await titan.startTask({ key: 'no-section' })
    expect(worker.received[0]).toContain(memoryFile({ file: 'workers.md' }))
    expect(worker.received[0]).not.toContain('closed-otter-52')
    expect(worker.received[0]).not.toContain(memoryFile({ file: titanMemory }))
  },
)

test(
  'a Titan retains supplied project notes across card closure, each project within its own limit',
  async () => {
    const titan = await othrys.titan()
    writeMemory({
      file: 'owner.md',
      text: '# Owner\n\n- Owner badge is clear-elm-31.\n',
    })
    writeMemory({
      file: `titans/${titan.id}.md`,
      text: `# Titan\n\n- Titan badge ${'t'.repeat(20000)}\n`,
    })
    const names = [
      'notes-first',
      'notes-second',
      'notes-resting',
    ]
    const projectLimitBytes = 15_000
    const notes = ({ name }: { name: string }) => `- ${name} contract `.padEnd(
      projectLimitBytes - '\n'.length,
      'x',
    )
    const projects = new Map(names.map(name => [
      name,
      titan.folder({ name }),
    ]))

    for (const [
      name,
      project,
    ] of projects) {
      await titan.owner({
        args: [
          'project',
          'add',
          project,
        ],
      })
      writeMemory({
        file: `projects/${name}.md`,
        text: `${notes({ name })} <!--a:2026-12-01/3-->\n`,
      })
    }

    for (const name of [
      'notes-first',
      'notes-second',
    ]) {
      await openCard({
        titan,
        project: projects.get(name)!,
        key: `${name}-card`,
      })
    }

    const finishCard = ({ key }: { key: string }) => titan.owner({
      args: [
        'outcome',
        key,
        'done',
      ],
    })
    await openCard({
      titan,
      project: projects.get('notes-resting')!,
      key: 'notes-finished-card',
    })
    await finishCard({ key: 'notes-finished-card' })

    const session = await titan.chat({ text: 'Use memory for notes-first and notes-second' })
    const context = digestOf({
      received: session.received,
      text: 'Use memory for notes-first and notes-second',
    })
    expect(context).toContain('Owner badge is clear-elm-31.')
    expect(context).toContain(`- Titan badge ${'t'.repeat(20000)}`)
    expect(context).toContain(notes({ name: 'notes-first' }))
    expect(context).toContain(notes({ name: 'notes-second' }))
    expect(context).not.toContain('notes-resting contract')
    expect(context).not.toContain('<!--a:')
    await until({
      what: 'the turn before the resting project gets a card to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    writeMemory({
      file: 'projects/notes-first.md',
      text: `${notes({ name: 'notes-first' })} <!--a:2026-12-01/4-->\n`,
    })
    await openCard({
      titan,
      project: projects.get('notes-resting')!,
      key: 'notes-resting-card',
    })
    await titan.chat({ text: 'Start on notes-resting' })
    const next = digestOf({
      received: session.received,
      text: 'Start on notes-resting',
    })
    expect(next).toContain(notes({ name: 'notes-resting' }))
    expect(next).not.toContain('notes-first contract')

    const heard = session.received.length
    await finishCard({ key: 'notes-second-card' })
    await titan.chat({ text: 'The second project has no open card' })
    await openCard({
      titan,
      project: projects.get('notes-second')!,
      key: 'notes-second-again',
    })
    await titan.chat({ text: 'The second project has a card again' })
    const later = session.received.slice(heard).join('\n')
    expect(later).toContain('The second project has a card again')
    expect(later).not.toContain('notes-second contract')
    expect(later).not.toContain('is no longer in your context')
  },
)

test(
  'an entry that only leaves the supplied excerpt is named by its file and never reported as removed',
  async () => {
    const titan = await othrys.titan()
    const own = `titans/${titan.id}.md`
    writeMemory({
      file: 'owner.md',
      text: '- Owner badge is calm-birch-73.\n',
    })
    writeMemory({
      file: own,
      text: `# Titan\n\n- Displaced contract ${'x'.repeat(13000)}\n`,
    })

    const session = await titan.chat({ text: 'Read memory before the owner file grows' })
    const before = digestOf({
      received: session.received,
      text: 'Read memory before the owner file grows',
    })
    expect(before).toContain('- Displaced contract')
    await until({
      what: 'the turn before the owner file grows to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    writeMemory({
      file: 'owner.md',
      text: `- Owner badge is calm-birch-73.\n- Grown contract ${'y'.repeat(13000)}\n`,
    })
    await titan.chat({ text: 'Read memory after the owner file grew' })
    const after = digestOf({
      received: session.received,
      text: 'Read memory after the owner file grew',
    })
    expect(after).toContain('- Grown contract')
    expect(after).not.toContain('Displaced contract')
    expect(after).toContain(`Additional memory is in ${memoryFile({ file: own })}`)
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

test(
  'project notes arrive on a supplied card or a named project, once until compaction or a new session',
  async () => {
    const titan = await othrys.titan()
    const names = [
      'lazy-card',
      'lazy-message',
      'lazy-folder',
      'lazy-task',
    ]

    for (const name of names) {
      const project = titan.folder({ name })
      await titan.owner({
        args: [
          'project',
          'add',
          project,
        ],
      })
      await openCard({
        titan,
        project,
        key: `${name}-card`,
      })
      writeMemory({
        file: `projects/${name}.md`,
        text: `Notes for ${name}: use the blue fixture.`,
      })
    }

    editSettings({
      change: ({ document }) => {
        document.projects['notes-only'] = { titans: [titan.id] }
      },
    })
    writeMemory({
      file: 'projects/notes-only.md',
      text: 'A folderless project uses paper fixtures.',
    })
    const session = await titan.chat({ text: 'Read your owner notes' })
    const first = digestOf({
      received: session.received,
      text: 'Read your owner notes',
    })

    for (const name of names) {
      expect(first).not.toContain(`Notes for ${name}`)
    }

    expect(first).not.toContain('A folderless project uses paper fixtures.')
    await titan.chat({ text: 'notes-only needs attention' })
    expect(digestOf({
      received: session.received,
      text: 'notes-only needs attention',
    }))
      .toContain('A folderless project uses paper fixtures.')
    await titan.chat({ text: 'Check lazy-message-copy without loading another project' })
    expect(digestOf({
      received: session.received,
      text: 'Check lazy-message-copy without loading another project',
    }))
      .not.toContain('Notes for lazy-message')

    for (const [
      text,
      name,
    ] of [
        [
          'Work on LAZY-MESSAGE.',
          'lazy-message',
        ],
        [
          `Inspect ${titan.folder({ name: 'lazy-folder' })}`,
          'lazy-folder',
        ],
        [
          `Read ${(await titan.task({ key: 'lazy-task-card' })).id}`,
          'lazy-task',
        ],
      ]) {
      await titan.chat({ text })
      expect(digestOf({
        received: session.received,
        text,
      })).toContain(`Notes for ${name}`)
    }

    await workerLine({
      titan,
      key: 'lazy-card-card',
      line: 'blocked: The blue fixture needs a decision',
    })
    const report = await until({
      what: 'the card and its project notes reach Titan',
      check: () => session.received.find(text => text.includes('The blue fixture needs a decision')),
    })
    expect(report).toContain('Notes for lazy-card')

    await titan.chat({ text: 'Work again on lazy-message and lazy-card' })
    const repeated = digestOf({
      received: session.received,
      text: 'Work again on lazy-message and lazy-card',
    })
    expect(repeated).not.toContain('Notes for lazy-message')
    expect(repeated).not.toContain('Notes for lazy-card')
    await titan.owner({
      args: [
        'outcome',
        'lazy-message-card',
        'done',
      ],
    })
    writeMemory({
      file: 'projects/lazy-message.md',
      text: 'Notes for lazy-message: use the green fixture.',
    })
    await titan.chat({ text: 'Read the latest saved changes' })
    expect(digestOf({
      received: session.received,
      text: 'Read the latest saved changes',
    }))
      .toContain('Added: Notes for lazy-message: use the green fixture.')

    await until({
      what: 'Titan finishes before the restart',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    await othrys.restart({ restored: titan })
    const resumed = await titan.chat({ text: 'Resume lazy-message without repeating it' })
    expect(digestOf({
      received: resumed.received,
      text: 'Resume lazy-message without repeating it',
    }))
      .not.toContain('Notes for lazy-message')

    othrys.claude.plan({
      titan: titan.id,
      text: 'Compact this context',
      compactTo: 100,
    })
    const beforeCompaction = resumed.contexts?.length ?? 0
    await titan.chat({ text: 'Compact this context' })
    await until({
      what: 'the compaction finishes',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })
    expect(resumed.contexts?.at(-1))
      .not.toContain('Notes for lazy-message: use the green fixture.')
    expect(resumed.contexts?.length).toBeGreaterThan(beforeCompaction)
    await titan.chat({ text: 'Work on lazy-message after compaction' })
    expect(digestOf({
      received: resumed.received,
      text: 'Work on lazy-message after compaction',
    }))
      .toContain('Notes for lazy-message: use the green fixture.')
    await titan.owner({
      args: [
        'titan',
        'agent',
        '--harness',
        'codex',
      ],
    })
    const fresh = await titan.chat({ text: 'Work on lazy-message in the new session' })
    expect(digestOf({
      received: fresh.received,
      text: 'Work on lazy-message in the new session',
    }))
      .toContain('Notes for lazy-message: use the green fixture.')
  },
)

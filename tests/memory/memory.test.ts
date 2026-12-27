// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/oracle, apps/server/projects, apps/server/titan, apps/server/workers, apps/web/src/memory
// Holds: scoped memory text at startup, changed lines on later inputs, and worker memory delivery.
import { loadTitan } from '#store/store.ts'
import { memoryContextParts } from '#memory/context.ts'
import { createWorkerMemoryContext, workerMemoryContext } from '#memory/worker-context.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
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
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'digest-polis',
      ],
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
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'other-polis',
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
  {
    fileState: 'missing',
    sharedRules: '',
  },
  {
    fileState: 'present',
    sharedRules: 'Use a dedicated browser profile for worker tasks',
  },
])(
  'a worker gets project memory and a pointer to shared worker rules when the file is $fileState',
  async ({
    fileState,
    sharedRules,
  }) => {
    const titan = await othrys.titan()
    const projectName = `worker-app-${fileState}`
    const project = titan.folder({ name: projectName })
    const projectMemory = `projects/${projectName}.md`
    const taskKey = `memory-worker-${fileState}`

    rmSync(
      memoryFile({ file: 'workers.md' }),
      { force: true },
    )

    if (sharedRules) {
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
        'claude',
      ],
    })
    const worker = await titan.agent({ cwd: project })
    await until({
      what: 'the worker prompt',
      check: () => worker.received.length > 0,
    })
    const prompt = worker.received[0]
    expect(prompt).toContain(`Memory file ${memoryFile({ file: projectMemory })}:\nRun the linter before committing`)
    expect(prompt).toContain(memoryFile({ file: 'workers.md' }))

    if (sharedRules) {
      expect(prompt).not.toContain(sharedRules)
    }
  },
)

test(
  'startup memory keeps complete entries within its budget and names files with omitted entries',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'budget-app' })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--polis',
        'budget-polis',
      ],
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
  'a worker offers an abandoned memory delta again until its native transcript records delivery',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'memory-unanswered' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'memory-unanswered',
        '--title',
        'Memory delivery recovery',
        '--project',
        project,
        '--no-start',
      ],
    })
    const task = await titan.task({ key: 'memory-unanswered' })
    const file = 'projects/memory-unanswered.md'
    writeMemory({
      file,
      text: 'Project badge is dusk-crane-83.',
    })
    const full = workerMemoryContext({
      titanId: titan.id,
      task: task.id,
    })
    const transcript = join(
      project,
      'synthetic-session.jsonl',
    )
    const record = ({ text }: { text: string }) => JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text,
          },
        ],
      },
    }) + '\n'
    writeFileSync(
      transcript,
      record({ text: full }),
    )
    const context = createWorkerMemoryContext({
      titanId: titan.id,
      task: task.id,
      prompt: full,
      agent: {
        provider: 'codex',
        sessionId: 'synthetic',
        cwd: project,
        transcriptPath: transcript,
      },
    })
    writeMemory({
      file,
      text: 'Project badge is green-robin-42.',
    })
    const abandoned = await context({})
    expect(abandoned).toContain('Removed: Project badge is dusk-crane-83.')
    expect(abandoned).toContain('Added: Project badge is green-robin-42.')
    const replayed = await context({})
    expect(replayed).toBe(abandoned)
    writeFileSync(
      transcript,
      record({ text: full }) + record({ text: replayed }),
    )
    const unchanged = await context({})
    expect(unchanged).not.toContain('Project badge is')
  },
)

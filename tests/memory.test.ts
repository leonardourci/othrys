import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const memoryFile = ({ file }: { file: string }) => join(
  process.env.OTHRYS_HOME!,
  'memory',
  file,
)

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
  'a Titan turn carries the owner, polis, Titan and attached project memory files, and the next turn names only the file that changed',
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
      text: 'Polis ships on Fridays',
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
    expect(first).toContain(`Memory file ${memoryFile({ file: 'owner.md' })}:\nOwner prefers short replies`)
    expect(first).toContain(`Memory file ${memoryFile({ file: 'poleis/digest-polis.md' })}:\nPolis ships on Fridays`)
    expect(first).toContain(`Memory file ${memoryFile({ file: `titans/${titan.id}.md` })}:\nTitan left off at the release notes`)
    expect(first).toContain(`Memory file ${memoryFile({ file: 'projects/digest-app.md' })}:\nProject tests run with pnpm test`)
    expect(first).toContain('whatever memory your harness keeps')
    expect(first).not.toContain('Another polis memory')
    await until({
      what: 'the first turn to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    writeMemory({
      file: 'poleis/digest-polis.md',
      text: 'Polis ships on Mondays',
    })
    await titan.chat({ text: 'Read your changed memory' })
    const second = digestOf({
      received: session.received,
      text: 'Read your changed memory',
    })
    expect(second).toContain(`Memory file ${memoryFile({ file: 'poleis/digest-polis.md' })} changed; reread it before relying on memory.`)
    expect(second).not.toContain('Polis ships on Mondays')
    expect(second).not.toContain('Owner prefers short replies')
    expect(second).not.toContain('Polis ships on Fridays')
    expect(second).not.toContain('Titan left off at the release notes')
    expect(second).not.toContain('Project tests run with pnpm test')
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
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'projects/digest-app.md' })} changed; reread it before relying on memory.`)
    expect(wake).not.toContain('Project tests run with pnpm test:all')
    await until({
      what: 'the wake to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    const projectMemory = memoryFile({ file: 'projects/digest-app.md' })
    rmSync(projectMemory)
    await titan.chat({ text: 'Check which memory is still available' })
    const afterRemoval = digestOf({
      received: session.received,
      text: 'Check which memory is still available',
    })
    expect(afterRemoval).toContain(`Memory file ${projectMemory} is no longer included in your context.`)
    await until({
      what: 'the turn after the memory removal to finish',
      check: () => !othrys.home().scopes[titan.id]?.queue?.chat?.working,
    })

    const checkpoints = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'digest-checkpoints.json',
    )
    rmSync(checkpoints)
    mkdirSync(checkpoints)
    await titan.chat({ text: 'Read memory after checkpoint storage failed' })
    const recovered = digestOf({
      received: session.received,
      text: 'Read memory after checkpoint storage failed',
    })
    expect(recovered).toContain('Task cards (all open cards)')
    expect(recovered).toContain('Owner prefers short replies')
  },
)

test(
  'a worker started on a project gets that project\'s memory file in its start prompt',
  async () => {
    const titan = await othrys.titan()
    const project = titan.folder({ name: 'worker-app' })
    await titan.owner({
      args: [
        'project',
        'add',
        project,
      ],
    })
    writeMemory({
      file: 'projects/worker-app.md',
      text: 'Run the linter before committing',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'memory-worker',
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
        'memory-worker',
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
    expect(worker.received[0]).toContain(`Memory file ${memoryFile({ file: 'projects/worker-app.md' })}:\nRun the linter before committing`)
  },
)

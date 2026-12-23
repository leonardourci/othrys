import { loadTitan } from '#core/store.ts'
import { memoryFilePath } from './setup/memory-path.ts'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'
import { workerLine } from './setup/worker-log.ts'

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
  'a Titan turn names the owner, polis, Titan and attached project memory files without quoting them, and the next turn names only the file that changed',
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
    expect(first).toContain(`Memory file ${memoryFile({ file: 'owner.md' })} holds saved memory; read it before relying on memory.`)
    expect(first).toContain(`Memory file ${memoryFile({ file: 'poleis/digest-polis.md' })} holds saved memory; read it before relying on memory.`)
    expect(first).toContain(`Memory file ${memoryFile({ file: `titans/${titan.id}.md` })} holds saved memory; read it before relying on memory.`)
    expect(first).toContain(`Memory file ${memoryFile({ file: 'projects/digest-app.md' })} holds saved memory; read it before relying on memory.`)
    expect(first).toContain('whatever memory your harness keeps')
    expect(first).not.toContain(memoryFile({ file: 'poleis/other-polis.md' }))
    expect(first).not.toContain('Owner prefers short replies')
    expect(first).not.toContain('Polis ships on Fridays')
    expect(first).not.toContain('Titan left off at the release notes')
    expect(first).not.toContain('Project tests run with pnpm test')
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
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'projects/digest-app.md' })} changed; reread it before relying on memory.`)
    expect(wake).not.toContain('Project tests run with pnpm test:all')
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'poleis/digest-polis.md' })} is no longer in your context.`)
    expect(wake).toContain(`Memory file ${memoryFile({ file: 'poleis/other-polis.md' })} changed; reread it before relying on memory.`)
    expect(wake).not.toContain('Another polis memory')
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
    expect(recovered).toContain(`Memory file ${memoryFile({ file: 'owner.md' })} holds saved memory; read it before relying on memory.`)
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

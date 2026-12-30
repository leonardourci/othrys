// Runs for: apps/server/accounts, apps/server/agents, apps/server/chat, apps/server/memory, apps/server/messages, apps/server/task-sources, apps/server/titan, apps/server/workers, apps/web/src/chat, skills
// Holds: Titan's chat, the queue, the server's startup growth report, the routine helper's task lease, Stop, once-only delivery, resuming after a restart, and that Titan's folder holds the shipped skills.
import { taskFolder } from '../setup/task-folder.ts'
import * as eventLog from '#store/event-log.ts'
import { randomUUID } from 'node:crypto'
import { loadTitan } from '#store/store.ts'
import { agentsMidTurn } from '#workers/hosting/host.ts'
import { nativeHome } from '#store/native-home.ts'
import { titanDir } from '#store/home-migration.ts'
import { appendChat, chatDir } from '#chat/log.ts'
import * as chatCapture from '#chat/log-capture.ts'
import { createThreadReceiver } from '#chat/thread-receive.ts'
import { refreshLine } from '#titan/refresh-line.ts'
import { applyDecision } from '#store/decision.ts'
import { titanSend } from '#messages/send-cli.ts'
import { failTitanInput } from '#messages/received.ts'
import { createTitanOperations, operationEvent } from '#titan/operations.ts'
import { recordCompaction } from '#agents/compaction/record.ts'
import { titanConversation } from '#chat/conversation.ts'
import { workerLine } from '../setup/worker-log.ts'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withWriter } from '#store/writer.ts'
import { transcriptPath } from '#agents/claude.ts'
import { memoryPath } from '#memory/files.ts'
import { titanEvent } from '#titan/titan.ts'
import { createDigestContext } from '#titan/digest-context.ts'
import { taskStateLines, titanDigest } from '#titan/digest.ts'
import { commentReply } from '#web-chat/chat.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { TITAN_CARD } from '#titan/identity.ts'
import { applyHelper, coolingDown } from '#routine-helper/state.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { ServerMessage } from '#connection/server-transport.ts'
import { TITAN_SKILLS, MANAGE_WORKERS_SKILL, ORCHESTRATE_SKILL } from '#setup/skill-names.ts'
import { parse } from 'yaml'
import { titanMessages } from '#chat/chat-messages.ts'
import { splitEntry } from '#chat/transcripts-read.ts'
import { safeEnd } from '../../apps/web/src/shared/ui/reveal.ts'
import { openPage, startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'

const DOCS_MESSAGE = '3d6b8f20-5a4c-4e1b-9f72-6c8d0e1a2b34'
const CHANGELOG_MESSAGE = '4e7c9031-6b5d-4f2c-8a83-7d9e1f2b3c45'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

const queueBox = ({ titanId }: { titanId: string }) => othrys.home().scopes[titanId]?.queue

const queue = ({ titanId }: { titanId: string }) => queueBox({ titanId })?.chat

// Titan shows as idle until its answer starts, so a message it only received does not say that its turn ended.
const turnsEnded = ({
  titanId,
  session,
}: {
  titanId: string
  session: {
    received: string[]
    answered: number
  }
}) => session.answered === session.received.length && queue({ titanId })?.working === false

const heard = ({
  received,
  text,
}: {
  received: string[]
  text: string
}) => received.filter(message => message.endsWith(text)).length

test(
  'messages the owner sends while Titan works reach it once each, in order and under their own ids, and the queue shows Titan working until its turn ends',
  async () => {
    const titan = await othrys.titan()
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'plan the release',
      reply: 'Release plan ready.',
      partial: 'Release',
      hold: true,
    })
    const session = await titan.chat({ text: 'plan the release' })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'also check the docs',
        '--event-id',
        DOCS_MESSAGE,
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'and the changelog',
        '--event-id',
        CHANGELOG_MESSAGE,
      ],
    })

    await until({
      what: 'the queue to show Titan working',
      check: () => queue({ titanId: titan.id })?.working === true,
    })
    expect(session.answered).toBe(0)

    turn.release()
    await until({
      what: 'Titan to answer all three messages',
      check: () => session.answered === 3,
    })
    await until({
      what: 'the queue to show Titan idle',
      check: () => queue({ titanId: titan.id })?.working === false,
    })

    expect(session.received.map(message => message.split('\n').at(-1))).toEqual([
      'plan the release',
      'also check the docs',
      'and the changelog',
    ])
    expect(session.uuids.slice(1)).toEqual([
      DOCS_MESSAGE,
      CHANGELOG_MESSAGE,
    ])
    expect(othrys.claude.sessions.filter(s => s.env.OTHRYS_TITAN === titan.id)).toHaveLength(1)
    expect(Object.values(loadTitan({
      titanId: titan.id,
    }).state.cards).map(card => ({ key: card.key }))
      .sort((
        a,
        b,
      ) => a.key.localeCompare(b.key))).toEqual([{ key: '$titan' }])

    const { messages } = await titan.owner({
      args: [
        'titan',
        'messages',
      ],
    })
    expect(messages.map((message: { text: string }) => message.text)).toEqual([
      'plan the release',
      'also check the docs',
      'and the changelog',
    ])
  },
)

test(
  'an owner message sent during a wake turn that ends quiet reaches Titan once, in the next turn, and wakes it no further',
  async () => {
    const question = 'did the invoices go out?'
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'invoices' })
    const session = await titan.chat({ text: 'watch the invoices' })
    await until({
      what: 'Titan to answer the first message',
      check: () => session.answered === 1,
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Send invoices',
        '--key',
        'invoices',
        '--folder',
        folder,
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker\'s first turn',
      check: () => worker.answered === 1,
    })
    const wake = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Invoices sent'),
      reply: 'NO_REPLY',
      partial: 'NO_',
      hold: true,
    })
    await titan.as({ session: worker }).run({
      args: [
        'titan',
        'send',
        '--task',
        'invoices',
        '--text',
        'Invoices sent',
      ],
    })
    await until({
      what: 'Titan to take the report wake',
      check: () => session.received.length === 2,
    })
    othrys.claude.plan({
      titan: titan.id,
      text: question,
      reply: 'Yes, all invoices went out.',
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        question,
      ],
    })
    await until({
      what: 'the question to reach Titan while its wake turn runs',
      check: () => session.arrivedPrompts?.some(text => text.split('\n').at(-1) === question) === true,
    })
    wake.release()
    await until({
      what: 'Titan to answer the owner\'s question, take the report\'s one reminder and go idle',
      check: () => session.answered >= 4 && queue({ titanId: titan.id })?.working === false,
    })

    expect(session.received).toHaveLength(4)
    expect(session.received[2]?.split('\n')
      .at(-1)).toBe(question)
    expect(session.received.filter(text => text.split('\n').at(-1) === question)).toHaveLength(1)
    expect(session.received[3]).toContain('Invoices sent')
  },
)

test(
  'Stop ends Titan\'s running turn without its reply, Titan takes the next message in the same session, and Stop while idle stops nothing',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'write the long report',
      reply: 'The long report, finished.',
      partial: 'The long',
      hold: true,
    })
    const session = await titan.chat({ text: 'write the long report' })

    const stopped = await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    expect(stopped.stopped).toBe('titan')
    await until({
      what: 'the stopped turn to end',
      check: () => session.answered === 1,
    })
    await until({
      what: 'the queue to show Titan idle after Stop',
      check: () => queue({ titanId: titan.id })?.working === false,
    })

    othrys.claude.plan({
      titan: titan.id,
      text: 'just the summary',
      reply: 'Summary only.',
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'just the summary',
      ],
    })
    await until({
      what: 'Titan to answer after Stop',
      check: () => session.answered === 2,
    })

    expect(othrys.claude.sessions.filter(s => s.env.OTHRYS_TITAN === titan.id)).toEqual([session])
    expect(heard({
      received: session.received,
      text: 'write the long report',
    })).toBe(1)
    expect(heard({
      received: session.received,
      text: 'just the summary',
    })).toBe(1)

    const page = await titan.page()
    const { thread } = await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as {
      thread: {
        conversation: {
          entries: {
            role: string
            text: string
          }[]
        }
      }
    }
    const replies = thread.conversation.entries.filter(entry => entry.role === 'assistant').map(entry => entry.text)
    expect(replies).toContain('Summary only.')
    expect(replies).not.toContain('The long report, finished.')
    page.close()

    const idle = await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    expect(idle.stopped).toMatch(/^none:/)
    const configured = structuredClone(loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]!)
    await titan.owner({
      args: [
        'titan',
        'set',
        '--identity',
        'replacement-titan',
      ],
    })
    const replaced = await titan.chat({ text: 'Introduce yourself' })
    expect(replaced.id).not.toBe(session.id)
    const { settings } = loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]!
    expect(settings).toEqual(configured.settings)
  },
)

async function prepareRefreshFiles({ titanId }: { titanId: string }) {
  const chatLog = join(
    titanDir({ titanId }),
    'chat',
    'chat.log',
  )
  await appendChat({
    dir: chatDir({ titanId }),
    entries: [
      {
        id: randomUUID(),
        at: new Date().toISOString(),
        kind: 'owner',
        text: 'Older chat text that stays on disk.',
      },
    ],
  })
  const memory = memoryPath({ file: `titans/${titanId}.md` })
  mkdirSync(
    dirname(memory),
    { recursive: true },
  )
  writeFileSync(
    memory,
    'Saved Titan preference.\n',
  )

  return {
    chatLog,
    memory,
  }
}

function expectRefresh({
  context,
  memory,
  chatLog,
}: {
  context: string | undefined
  memory: string
  chatLog: string
}) {
  const lines = context?.split('\n').filter(line => line.startsWith('Refresh:'))
  expect(lines).toHaveLength(1)
  const refresh = lines?.[0]
  expect(refresh).toContain(memory)
  expect(refresh).toContain('othrys-use-cli')
  expect(refresh).toContain('othrys-orchestrate')
  expect(refresh).toContain(chatLog)
  expect(context).not.toContain('Older chat text that stays on disk.')
  expect(context).toContain('Saved Titan preference.')
}

test(
  'a Titan without a chat log still gets its memory path without a link to a missing log',
  () => {
    const titanId = randomUUID()
    const refresh = refreshLine({ titanId })
    expect(refresh).toContain(memoryPath({ file: `titans/${titanId}.md` }))
    expect(refresh).not.toContain('chat.log')
  },
)

test(
  'the first message to a Titan that saw a restart before it starts its session and makes no task',
  async () => {
    const titan = await othrys.titan()
    await othrys.restart()

    const session = await titan.chat({ text: 'good morning' })
    await until({
      what: 'the first answer',
      check: () => session.answered === 1,
    })

    expect(Object.keys(loadTitan({ titanId: titan.id }).state.cards)).toEqual([TITAN_CARD])
  },
)

test(
  'after a restart Titan resumes its own session with its conversation, and the next message reaches it once',
  async () => {
    const titan = await othrys.titan()
    const files = await prepareRefreshFiles({ titanId: titan.id })
    othrys.claude.plan({
      titan: titan.id,
      text: 'remember the codename',
      reply: 'Noted: Bluebird.',
    })
    const before = await titan.chat({ text: 'remember the codename' })
    await until({
      what: 'the first answer',
      check: () => before.answered === 1,
    })

    await othrys.restart()

    othrys.claude.plan({
      titan: titan.id,
      text: 'what was it?',
      reply: 'Bluebird.',
    })
    const after = await titan.chat({ text: 'what was it?' })
    await until({
      what: 'the answer after the restart',
      check: () => after.answered === 1,
    })

    expect(after.resumed).toBe(true)
    expect(after.id).toBe(before.id)
    expect(before.received[0]).toContain('Task cards (all open cards):')
    expect(before.received[0]).toMatch(/^<othrys-digest titan="[^"]+" id="[\w-]{12}" full="true">/)
    expectRefresh({
      context: before.received[0],
      ...files,
    })
    expect(after.received[0]).not.toContain('Refresh:')
    expect(after.received[0]).toContain('Changes since your previous digest')
    expect(after.received[0]).not.toContain('Task cards (all open cards):')
    expect(heard({
      received: [
        ...before.received,
        ...after.received,
      ],
      text: 'remember the codename',
    })).toBe(1)
    expect(heard({
      received: after.received,
      text: 'what was it?',
    })).toBe(1)

    const page = await titan.page()
    const { thread } = await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as {
      thread: {
        conversation: {
          entries: {
            role: string
            text: string
          }[]
        }
      }
    }
    expect(thread.conversation.entries.map(entry => [
      entry.role,
      entry.text,
    ])).toEqual([
      [
        'user',
        'Older chat text that stays on disk.',
      ],
      [
        'user',
        'remember the codename',
      ],
      [
        'assistant',
        'Noted: Bluebird.',
      ],
      [
        'user',
        'what was it?',
      ],
      [
        'assistant',
        'Bluebird.',
      ],
    ])
    page.close()
  },
)

test(
  'worker reports wait for one wake and survive an interrupted turn while note lines stay quiet',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'export' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export invoices',
        '--key',
        'export',
        '--folder',
        folder,
      ],
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'review the roadmap',
      reply: 'Roadmap reviewed.',
      partial: 'Roadmap',
      hold: true,
    })
    const session = await titan.chat({ text: 'review the roadmap' })
    await titan.owner({
      args: [
        'task',
        'start',
        'export',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker\'s first turn',
      check: () => worker.answered === 1,
    })

    expect((await titan.as({ session: worker }).refused({
      args: [
        'titan',
        'send',
        '--task',
        'export',
        '--kind',
        'progress',
        '--text',
        'Removed progress writer',
      ],
    })).code).toBe('VALIDATION_ERROR')

    await workerLine({
      titan,
      key: 'export',
      line: 'note: Upload started',
    })
    await titan.as({ session: worker }).run({
      args: [
        'titan',
        'send',
        '--task',
        'export',
        '--text',
        'Export works; ready for review',
      ],
    })
    await workerLine({
      titan,
      key: 'export',
      line: 'note: Quiet latest line',
    })
    await workerLine({
      titan,
      key: 'export',
      line: 'blocked: Need the SFTP password',
    })
    const taskHistory = await titan.owner({
      args: [
        'task',
        'history',
        'export',
        '--full',
      ],
    })
    const statusEvent = taskHistory.events.find((event: {
      type: string
      data?: { text?: string }
    }) =>
      event.type === 'task.worker-line' && event.data?.text === 'Need the SFTP password')
    const waiting = await until({
      what: 'the report and the status to wait for Titan',
      check: () => {
        const updates = queueBox({ titanId: titan.id })?.waiting

        const processed = updates?.some(update => update.seq === statusEvent.seq)

        return processed && updates.map(update => update.kind)
      },
    })
    expect(waiting.filter(kind => kind === 'declared')).toHaveLength(1)
    expect(waiting).toContain('report')
    expect(waiting).not.toContain('progress')
    expect(session.received).toHaveLength(1)

    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Export works; ready for review'),
      hold: true,
    })
    turn.release()
    await until({
      what: 'Titan to read the report wake',
      check: () => session.received.length === 2 && queue({ titanId: titan.id })?.working === true,
    })
    const wake = session.received[1]!
    expect(wake.split('Export works; ready for review')).toHaveLength(2)
    expect(wake).not.toContain('Upload started')
    expect(wake).not.toContain('Quiet latest line')
    expect(wake).toContain('Need the SFTP password')
    const blockedId = wake.match(/record ("[^"\n]+") \S+ \[unhandled\]: blocked: Need the SFTP password/)?.[1]
    expect(blockedId).toBeDefined()
    const task = await titan.task({ key: 'export' })
    const root = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
    )
    const facts = [
      join(
        root,
        'titan.log',
      ),
      join(
        taskFolder({ task: task.id }),
        'task.log',
      ),
    ]
      .flatMap(path => readFileSync(
        path,
        'utf8',
      ).trimEnd()
        .split('\n')
        .map(line => JSON.parse(line)))
    const blocked = facts.find(fact => fact.id === JSON.parse(blockedId!))
    expect(blocked?.event?.data).toMatchObject({
      code: 'blocked',
      text: 'Need the SFTP password',
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'the interrupted report turn to stop',
      check: () => queue({ titanId: titan.id })?.working === false,
    })
    await titan.chat({ text: 'Review the interrupted worker reports' })
    await until({
      what: 'the report to be delivered after interruption',
      check: () => session.received.length >= 3,
    })
    const retried = session.received.find(text => text.endsWith('Review the interrupted worker reports'))!
    expect(retried).toContain('Export works; ready for review')
    const reportId = retried.match(/record ("[^"\n]+") \S+ \[unhandled\]: Export works; ready for review/)?.[1]
    expect(reportId).toBeDefined()
    await until({
      what: 'the retried report turn to finish',
      check: () => queue({ titanId: titan.id })?.working === false,
    })
    await titan.owner({
      args:[
        'titan',
        'processed',
        JSON.parse(reportId!),
      ],
    })
    await titan.chat({ text: 'Continue after reading the worker reports' })
    const following = session.received.find(text => text.endsWith('Continue after reading the worker reports'))!
    expect(following).not.toContain('[unhandled]: Export works; ready for review')
  },
)

test(
  'a restart that cuts a wake turn points Titan at no owner message it already answered',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'audit' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Audit the vendors',
        '--key',
        'audit',
        '--folder',
        folder,
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'watch the audit',
      reply: 'Watching.',
    })
    const session = await titan.chat({ text: 'watch the audit' })
    await until({
      what: 'Titan to answer the owner',
      check: () => session.answered === 1 && queue({ titanId: titan.id })?.working === false,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'audit',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    await until({
      what: 'the worker\'s first turn',
      check: () => worker.answered === 1,
    })
    const audit = await titan.task({ key: 'audit' })
    await titan.owner({
      args: [
        'send',
        '--task',
        audit.id,
        '--to-owner',
        '--actor',
        'titan',
        '--text',
        'Which vendor list should I export?',
      ],
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Vendors audited'),
      reply: 'Audit noted.',
      hold: true,
    })
    await workerLine({
      titan,
      key: 'audit',
      line: 'done: Vendors audited',
    })
    await until({
      what: 'Titan to start the report wake',
      check: () => session.received.some(text => text.includes('Vendors audited'))
        && queue({ titanId: titan.id })?.working === true,
    })

    await othrys.restart()

    const resumed = await until({
      what: 'Titan to resume its session after the restart',
      check: () => othrys.claude.sessions.find(s => s.env.OTHRYS_TITAN === titan.id && s.resumed),
    })
    const cut = await until({
      what: 'the resumed Titan to hear of the cut turn',
      check: () => resumed.received.find(text => text.includes('restart cut your last turn')),
    })
    const answeredMessage=loadTitan({titanId:titan.id}).state.titanMessages?.find(message=>message.text==='watch the audit')
    expect(answeredMessage).toBeDefined()
    expect(cut).not.toContain(`Read owner message ${JSON.stringify(answeredMessage!.id)}`)
    expect(cut).toContain(`Waiting on the owner (1):\n- ${audit.id}: Which vendor list should I export?`)
    expect(loadTitan({titanId:titan.id}).state.cards[audit.id]?.needsYou?.text).toBe('Which vendor list should I export?')
    await titan.chat({text:'Show my pending vendor decision.'})
    expect(resumed.received.find(text=>text.includes('Show my pending vendor decision.'))).toContain('Which vendor list should I export?')
  },
)

test(
  'a report burst stays bounded, preserves a queued owner message and remains readable after interruption',
  async()=>{
    const titan=await othrys.titan()
    const initial=othrys.claude.plan({
      titan:titan.id,
      text:'Hold the report burst',
      hold:true,
    })
    const session=await titan.chat({text:'Hold the report burst'})
    const held=othrys.claude.plan({
      titan:titan.id,
      match:({text})=>text.includes('Report 0:')&&text.includes('[unhandled]'),
      hold:true,
    })
    onTestFinished(()=>{
      initial.release();held.release()
    })
    const page=await titan.page()
    onTestFinished(()=>page.close())
    const raw='Long synthetic report detail. '.repeat(100)

    for(let index=0;index<20;index++) {
      await page.send({
        name:'titan',
        args:[
          'send',
          '--actor',
          `worker:burst-${index}`,
          '--text',
          `Report ${index}: ${index===0?'<'.repeat(500):raw}`,
        ],
      })
    }

    await titan.owner({
      args:[
        'send',
        '--text',
        'Keep the owner message intact under the report cap',
      ],
    })
    initial.release()
    const first=await until({
      what:'the queued owner message to carry the bounded reports',
      check:()=>session.received.find(text=>text.includes('Report 0:')&&text.includes('[unhandled]')),
    })
    expect(session.received.some(text=>text.endsWith('Keep the owner message intact under the report cap'))).toBe(true)
    expect(first).toContain('&lt;')
    expect(first).not.toContain(raw)
    expect(first.replace(
      /<othrys-digest[\s\S]*?<\/othrys-digest>\s*/,
      '',
    ).length).toBeLessThan(12000)
    const path=join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'titan.log',
    )
    expect(readFileSync(
      path,
      'utf8',
    )).toContain(`Report 19: ${raw}`)
    await titan.owner({
      args:[
        'titan',
        'stop',
      ],
    })
    held.release()
    await until({
      what:'the report turn to stop',
      check:()=>!queue({titanId:titan.id})?.working,
    })
    await othrys.restart({restored:titan})
    await titan.chat({text:'Resume the interrupted report review.'})
    const pending=(loadTitan({titanId:titan.id}).state.contextNotes??[]).filter(note=>note.report&&note.text.startsWith('Report '))
    expect(pending).toHaveLength(20)

    for(let pass=0;pass<20;pass++) {
      const remaining=(loadTitan({titanId:titan.id}).state.contextNotes??[]).filter(note=>note.report&&note.text.startsWith('Report '))

      if(!remaining.length) {
        break
      }

      const ids=remaining.filter(note=>note.presented).map(note=>note.id)

      if(ids.length) {
        await titan.owner({
          args:[
            'titan',
            'processed',
            ...ids,
          ],
        })
      }

      const current=await titan.chat({text:`Read the remaining reports ${pass}`})
      await until({
        what:'the current report review to finish',
        check:()=>current.answered===current.received.length,
      })
    }

    expect((loadTitan({titanId:titan.id}).state.contextNotes??[]).filter(note=>note.report&&note.text.startsWith('Report '))).toHaveLength(0)
    expect(readFileSync(
      path,
      'utf8',
    )).toContain('Report 19:')
  },
)
test(
  'reports in an owner turn reserve their tasks while the helper takes other work',
  async () => {
    const titan = await othrys.titan()
    const first = othrys.claude.plan({
      titan: titan.id,
      text: 'Hold reservation setup',
      hold: true,
    })
    const main = await titan.chat({ text: 'Hold reservation setup' })
    const reserved = await titan.startTask({ key: 'reserved-report' })
    await titan.startTask({ key: 'available-report' })
    const reservedTask = await titan.task({ key: 'reserved-report' })
    const availableTask = await titan.task({ key: 'available-report' })
    await titan.as({ session: reserved.worker }).run({
      args: [
        'titan',
        'send',
        '--task',
        reservedTask.id,
        '--text',
        'Reserved owner-turn report',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    first.release()
    const ownerTurn = othrys.claude.plan({
      titan: titan.id,
      text: 'Review reserved owner report',
      hold: true,
    })
    const helperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      hold: true,
      reply: JSON.stringify({
        outcomes: [
          {
            task: availableTask.id,
            status: 'still_waiting',
            summary: 'No action needed.',
          },
        ],
      }),
    })

    try {
      await titan.chat({ text: 'Review reserved owner report' })
      await until({
        what: 'main to read the owner-turn report',
        check: () => main.received.some(text => text.includes('Reserved owner-turn report')),
      })
      await titan.owner({
        args: [
          'titan',
          'set',
          '--helper',
          'auto',
        ],
      })
      await workerLine({
        titan,
        key: 'available-report',
        line: 'blocked: Available helper report',
      })
      const granted = await until({
        what: 'helper to take available work',
        check: () => {
          const helper = loadTitan({ titanId: titan.id }).state.helper

          return Object.values(helper?.runs ?? {}).at(-1)?.tasks
        },
      })
      expect(granted).toEqual([availableTask.id])
      const helperSession = await until({
        what: 'the helper to receive its bounded file grant',
        check: () => othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
          && session.env.OTHRYS_ACTOR?.startsWith('helper:') && session.received.length > 0),
      })
      const helperInput=helperSession.received.at(-1)!
      expect(helperInput).toContain(`Granted tasks: ${availableTask.id}`)
      expect(helperInput).toContain('Available helper report')
      expect(helperInput).not.toContain('Reserved owner-turn report')
      const root = join(
        process.env.OTHRYS_HOME!,
        'titans',
        titan.id,
      )
      const availableDir = taskFolder({ task: availableTask.id })

      for (const path of [
        join(
          root,
          'titan.log',
        ),
        join(
          availableDir,
          'state.md',
        ),
        join(
          availableDir,
          'task.log',
        ),
        join(
          availableDir,
          'worker.log',
        ),
      ]) {
        const command = `cat -- '${path}'`
        expect(helperSession.received.at(-1)).toContain(command)
      }

      expect(helperSession.received.at(-1)).toContain("tail -n <N> -- '<path>'")
      expect(helperSession.received.at(-1)).toContain("grep -e '<pattern>' -- '<path>'")
    } finally {
      await titan.owner({
        args: [
          'titan',
          'set',
          '--helper',
          'off',
        ],
      })
      helperTurn.release()
      ownerTurn.release()
    }
  },
)

test.each([
  {
    code: 'done',
    format: 'legacy',
    outcome: { status: 'handled' },
    report: 'Found 41 sales and no errors in production.',
    result: 'The shop is used: 41 sales; no production errors.',
    link: 'https://example.com/reports/shop',
  },
  {
    code: 'done',
    format: 'owner',
    outcome: { audience: 'owner' },
    report: 'Finished the shop investigation.',
    result: 'The shop report is ready.',
    link: `https://example.com/reports/shop?filter=${'archived-sales-'.repeat(20)}`,
  },
])(
  'Titan relays a worker $code result ($format) from the helper into the owner\'s main chat',
  async ({
    code,
    outcome,
    report,
    result,
    link,
  }) => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const main = await titan.chat({ text: 'Check whether the shop is used and has production errors' })
    await until({
      what: 'Titan to accept the investigation',
      check: () => main.answered === 1,
    })
    const folder = titan.folder({ name: 'shop' })
    const asTitan = titan.as({ session: main })
    await asTitan.run({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'shop',
        '--title',
        'Check shop usage',
        '--folder',
        folder,
      ],
    })
    const { id } = await titan.task({ key: 'shop' })
    const workerReport = `${code}: ${report} ${link}`
    const summary = `${result} ${link}`
    const helperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes(`${code}:`),
      hold: true,
      reply: JSON.stringify({
        outcomes: [
          {
            task: id,
            ...outcome,
            summary,
          },
        ],
      }),
    })
    await asTitan.run({
      args: [
        'task',
        'start',
        'shop',
      ],
    })
    await titan.agent({ cwd: folder })
    await workerLine({
      titan,
      key: 'shop',
      line: workerReport,
    })
    await until({
      what: 'the helper to read the worker result',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR?.startsWith('helper:')
        && session.received.some(text => text.includes(workerReport))),
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(summary),
      reply: summary,
    })
    helperTurn.release()
    await until({
      what: 'Titan to relay the helper outcome',
      check: () => main.received.some(text => text.includes(summary))
        && turnsEnded({
          titanId: titan.id,
          session: main,
        }),
    })
    const finished = readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        titan.id,
        'titan.log',
      ),
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
      .filter(fact => fact.event?.type === 'titan.helper-finished')
    expect(finished.map(fact => fact.event.data)).toEqual([
      expect.objectContaining({
        outcomes: [expect.objectContaining({ summary })],
        usage: expect.objectContaining({
          cost: 0.0002508,
          conversationCost: 0.0002508,
        }),
      }),
    ])
    const relayed = main.received.find(text => text.includes(summary)) ?? ''
    expect(relayed).toContain('Helper outcomes to relay')
    expect(relayed).toContain(`${id} [helper checked]`)
    expect(relayed).toContain('All listed record IDs stay pending until you mark them processed')
    const page = await titan.page()

    try {
      const { thread } = await page.send({
        name: 'thread',
        args: ['$titan'],
      }) as {
        thread: {
          conversation: {
            entries: {
              role: string
              text: string
            }[]
          }
        }
      }
      const results = thread.conversation.entries.filter(entry => entry.text.includes(summary))
      expect(results).toEqual([
        expect.objectContaining({
          role: 'assistant',
          text: summary,
        }),
      ])
      const messages = await titan.owner({
        args: [
          'titan',
          'messages',
          '--limit',
          '100',
        ],
      })
      expect(messages.messages).not.toContainEqual(expect.objectContaining({
        actor: 'othrys',
        text: expect.stringContaining(summary),
      }))
    } finally {
      page.close()
    }
  },
)

test(
  'Titan stays busy until the outcome it read is durably recorded as delivered',
  async () => {
    await until({
      what: 'earlier agent turns to finish',
      check: () => !agentsMidTurn(),
    })
    const titan = await othrys.titan()
    const initial = othrys.claude.plan({
      titan: titan.id,
      text: 'Hold the delivery setup',
      hold: true,
    })
    const session = await titan.chat({ text: 'Hold the delivery setup' })
    const report = 'The delivery ordering result is ready'
    await titan.owner({
      args: [
        'titan',
        'send',
        '--actor',
        'worker:delivery',
        '--text',
        report,
      ],
    })
    let resultReady = false
    const outcome = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(report),
      hold: true,
      beforeStop: () => {
        resultReady = true
      },
    })
    onTestFinished(() => {
      initial.release()
      outcome.release()
    })
    initial.release()
    await until({
      what: 'Titan to read the worker result',
      check: () => session.received.some(text => text.includes(report)),
    })
    const held = Promise.withResolvers<void>()
    let saving = false
    const pending = nativeHome().run({
      fn: async () => {
        saving = true
        await held.promise
      },
    })
    onTestFinished(async () => {
      held.resolve()
      await pending
    })
    await until({
      what: 'the writer queue to be held',
      check: () => saving,
    })
    outcome.release()
    await until({
      what: 'the provider to finish its result',
      check: () => resultReady,
    })
    expect(agentsMidTurn()).toBe(true)
    held.resolve()
    await until({
      what: 'Titan to become idle after saving the delivery',
      check: () => !agentsMidTurn() && !queue({ titanId: titan.id })?.working,
    })
    const { contextNotes } = loadTitan({ titanId: titan.id }).state
    const delivered = contextNotes?.find(note => note.text === report)
    expect(delivered?.shown).toBe(true)
  },
)

test(
  'a helper owner outcome reaches Titan on every turn, across restarts, until Titan processes it',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const main = await titan.chat({ text: 'Build the invoice export' })
    await until({
      what: 'Titan to accept the export',
      check: () => main.answered === 1,
    })
    const folder = titan.folder({ name: 'invoices' })
    await titan.as({ session: main }).run({
      args: [
        'task',
        'create',
        '--key',
        'invoices',
        '--title',
        'Build the invoice export',
        '--folder',
        folder,
      ],
    })
    const { id } = await titan.task({ key: 'invoices' })
    const helperReply = ({
      report,
      summary,
    }: {
      report: string
      summary: string
    }) => othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes(report),
      reply: JSON.stringify({
        outcomes: [
          {
            task: id,
            audience: 'owner',
            summary,
          },
        ],
      }),
    })
    const shown = ({ text }: { text: string }) => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && !session.env.OTHRYS_ACTOR?.startsWith('helper:'))
      .flatMap(session => session.received)
      .filter(received => received.includes(text))
    const helperEntries = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR?.startsWith('helper:'))
      .flatMap(session => session.received)
      .filter(received => received.includes('Granted tasks:'))
      .map(received => {
        const [
          header = '',
          ...lines
        ] = received.slice(received.indexOf(`New entries on ${id} (`)).split('\n')
        const end = lines.findIndex(line => !line.startsWith('- '))

        return {
          header,
          lines: lines.slice(
            0,
            end === -1 ? lines.length : end,
          ),
        }
      })
    const ready = 'The invoice export is ready: https://example.com/pull/7'
    helperReply({
      report: 'done: Invoice export ready',
      summary: ready,
    })
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes(ready),
      claudeTurnError: 'API Error: 529 Overloaded',
    })
    await titan.agent({ cwd: folder })
    await workerLine({
      titan,
      key: 'invoices',
      line: 'done: Invoice export ready https://example.com/pull/7',
    })
    await until({
      what: 'a later turn to show the outcome the failed turn was given',
      check: () => shown({ text: ready }).length === 2
        && queue({ titanId: titan.id })?.working === false,
    })
    await othrys.restart()

    await until({
      what:'the replayed helper outcome and its finite reminder to settle',
      check:()=>(loadTitan({titanId:titan.id}).state.contextNotes??[])
        .some(note=>note.helper && note.text===ready && note.deliveries===2)
        && !queue({titanId:titan.id})?.working,
    })

    const ask = async ({ text }: { text: string }) => {
      const session = await titan.chat({ text })
      await until({
        what: 'Titan to answer',
        check: () => session.received.some(heard => heard.includes(text))
          && turnsEnded({
            titanId: titan.id,
            session,
          }),
      })

      return {
        session,
        heard: session.received.find(heard => heard.includes(text))!,
      }
    }

    const next = await ask({ text: 'Anything else?' })
    expect(next.heard).toContain(ready)
    const record = next.heard.split('\n').find(line => line.includes(ready))
      ?.match(/^- record ("[^"]+")/)?.[1]
    await titan.as({ session: next.session }).run({
      args: [
        'titan',
        'processed',
        JSON.parse(record!),
        ...(loadTitan({titanId:titan.id}).state.contextNotes??[])
          .filter(note=>note.report && note.task===id && note.presented).map(note=>note.id),
      ],
    })
    expect((await ask({ text: 'Still anything?' })).heard).not.toContain(ready)

    othrys.claude.plan({
      titan: titan.id,
      text: 'Hold on',
      hold: true,
    })
    await titan.chat({ text: 'Hold on' })
    const blocked = 'The invoice totals need the tax table'
    helperReply({
      report: 'blocked: Invoice totals need the tax table',
      summary: blocked,
    })
    await workerLine({
      titan,
      key: 'invoices',
      line: 'blocked: Invoice totals need the tax table',
    })
    await until({
      what: 'the helper to record its outcome',
      check: () => {
        const { helper } = loadTitan({ titanId: titan.id }).state

        return helper?.outcomes.some(outcome => outcome.summary === blocked)
      },
    })
    expect(shown({ text: blocked })).toEqual([])
    const [
      first,
      second,
    ] = helperEntries()
    expect(first?.header).toContain('latest')
    expect(first?.lines.some(line => line.includes('done: Invoice export ready'))).toBe(true)
    expect(second?.header).toContain('since your last outcome')
    expect(second?.lines.some(line => line.includes('blocked: Invoice totals need the tax table'))).toBe(true)
    expect(second?.lines.some(line => line.includes('Invoice export ready'))).toBe(false)
    const stateFile = join(
      taskFolder({ task: id }),
      'state.md',
    )
    const latestReport = 'Invoice totals need the tax table'
    expect(readFileSync(
      stateFile,
      'utf8',
    )).toContain(latestReport)
    unlinkSync(stateFile)
    await othrys.restart()
    expect(readFileSync(
      stateFile,
      'utf8',
    )).toContain(latestReport)
    await titan.chat({ text: 'What is waiting?' })
    await until({
      what: 'Titan to be shown the outcome after the restart',
      check: () => shown({ text: blocked }).length > 0,
    })
  },
)

test(
  'the helper cool-down doubles with each failed probe up to an hour, ignores Othrys-side errors and clears on a finished batch',
  () => {
    const state = { eventIds: {} } as unknown as TitanState
    let seq = 0

    const finish = ({
      at,
      error,
      agentFailed,
    }: {
      at: string
      error?: string
      agentFailed?: boolean
    }) => {
      const batch = `batch-${seq}`
      const meta = {
        v: 1 as const,
        at,
        actor: 'othrys',
        cardId: TITAN_CARD,
      }
      applyHelper({
        state,
        event: {
          ...meta,
          id: `helper-started:${batch}`,
          seq: ++seq,
          type: 'titan.helper-started',
          data: {
            id: batch,
            tasks: ['invoice-export'],
            prompt: 'Check the export',
            seqs: [],
          },
        } as TitanEvent,
      })
      applyHelper({
        state,
        event: {
          ...meta,
          id: `helper-finished:${batch}`,
          seq: ++seq,
          type: 'titan.helper-finished',
          data: {
            batch,
            outcomes: [],
            error,
            agentFailed,
          },
        } as TitanEvent,
      })

      return state.helper?.cooldown
    }

    const failed = ({ at }: { at: string }) => finish({
      at,
      error: 'Helper turn reached its time bound',
      agentFailed: true,
    })

    expect(failed({ at: '2026-12-03T00:00:00.000Z' })).toBeUndefined()
    expect(finish({
      at: '2026-12-03T00:00:30.000Z',
      error: 'Othrys restarted during its helper turn',
    })).toBeUndefined()
    expect(failed({ at: '2026-12-03T00:01:00.000Z' })).toEqual({
      ms: 300_000,
      until: '2026-12-03T00:06:00.000Z',
    })
    expect(coolingDown({
      state,
      now: Date.parse('2026-12-03T00:05:59.999Z'),
    })).toBe(true)
    expect(coolingDown({
      state,
      now: Date.parse('2026-12-03T00:06:00.000Z'),
    })).toBe(false)
    expect(finish({
      at: '2026-12-03T00:06:00.000Z',
      error: 'Othrys restarted during its helper turn',
    })?.ms).toBe(300_000)
    expect([
      '2026-12-03T00:10:00.000Z',
      '2026-12-03T00:30:00.000Z',
      '2026-12-03T01:00:00.000Z',
      '2026-12-03T02:00:00.000Z',
      '2026-12-03T03:00:00.000Z',
    ].map(at => failed({ at })?.ms)).toEqual([
      600_000,
      1_200_000,
      2_400_000,
      3_600_000,
      3_600_000,
    ])
    expect(finish({ at: '2026-12-03T04:00:00.000Z' })).toBeUndefined()
    expect(state.helper?.failures).toBeUndefined()
  },
)

test(
  'the routine helper gets only the owner conversation that is new to it, and all of the recent conversation when it starts over',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    const first = 'Ship the invoice export with the third-quarter totals'
    const second = 'Also include the credit notes in the export'
    const clipped = 'Earlier export details outside the recent dialog budget'
    const main = await titan.chat({ text: `${clipped}\n${'x'.repeat(12_000)}\n${first}` })
    await until({
      what: 'Titan to accept the export',
      check: () => main.answered === 1,
    })
    const folder = titan.folder({ name: 'dialog' })
    await titan.as({ session: main }).run({
      args: [
        'task',
        'create',
        '--key',
        'dialog',
        '--title',
        'Export invoices',
        '--folder',
        folder,
      ],
    })
    await titan.agent({ cwd: folder })
    const { id } = await titan.task({ key: 'dialog' })

    const helperTurn = async ({
      report,
      reply,
    }: {
      report: string
      reply: string
    }) => {
      othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('Granted tasks:') && text.includes(report),
        reply,
      })
      await titan.owner({
        args: [
          'titan',
          'send',
          '--task',
          'dialog',
          '--actor',
          `worker:${id}`,
          '--text',
          report,
        ],
      })

      return await until({
        what: `the helper to take "${report}"`,
        check: () => othrys.claude.sessions
          .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR?.startsWith('helper:'))
          .flatMap(session => session.received)
          .find(text => text.includes(report)),
      })
    }

    const routine = JSON.stringify({
      outcomes: [
        {
          task: id,
          audience: 'routine',
          summary: 'Nudged the worker.',
        },
      ],
    })
    const settled = async () => await until({
      what: 'Titan and the helper to be idle',
      check: () => queue({ titanId: titan.id })?.working === false
        && Object.keys(loadTitan({ titanId: titan.id }).state.helper?.runs ?? {}).length === 0,
    })

    const initial = await helperTurn({
      report: 'Invoice rows counted',
      reply: routine,
    })
    expect(initial).toContain(first)
    expect(initial).not.toContain(clipped)
    await settled()
    const next = await titan.chat({ text: second })
    await until({
      what: 'Titan to answer the second message',
      check: () => next.received.some(text => text.includes(second))
        && turnsEnded({
          titanId: titan.id,
          session: next,
        }),
    })
    const resumed = await helperTurn({
      report: 'Invoice totals checked',
      reply: routine,
    })
    expect(resumed).toContain(second)
    expect(resumed).not.toContain(first)
    await settled()

    const withoutNewDialog = await helperTurn({
      report: 'Invoice totals rechecked',
      reply: 'not JSON',
    })
    expect(withoutNewDialog).toContain('nothing new')
    // Titan gets an update the helper failed on, and once more when it leaves it unprocessed.
    await until({
      what: 'Titan to have seen the failed update both times',
      check: () => loadTitan({ titanId: titan.id }).state.contextNotes
        ?.some(note => note.task === id && note.deliveries === 2),
    })
    await settled()
    const restarted = await helperTurn({
      report: 'Invoice export retried',
      reply: routine,
    })
    expect(restarted).toContain(first)
    expect(restarted).toContain(second)
  },
)

test(
  'while the routine helper handles a worker\'s update, what the worker\'s transcript records still reaches its card',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'titan',
        'set',
        '--helper',
        'auto',
      ],
    })
    // Updates wake only a Titan that Othrys runs.
    const main = await titan.chat({ text: 'Watch the invoices' })
    await until({
      what: 'Titan\'s first turn',
      check: () => main.answered === 1,
    })
    const folder = titan.folder({ name: 'invoices' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Export invoices',
        '--key',
        'invoices',
        '--folder',
        folder,
      ],
    })
    const { id } = await titan.task({ key: 'invoices' })
    // Planned before the worker starts: when its first turn ends, the helper batch gets this held reply and keeps the task leased until release().
    const helperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:'),
      reply: JSON.stringify({
        outcomes: [
          {
            task: id,
            audience: 'routine',
            summary: 'Told the worker to retry.',
          },
        ],
      }),
      hold: true,
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'invoices',
      ],
    })
    await titan.agent({ cwd: folder })
    await workerLine({
      titan,
      key: 'invoices',
      line: 'blocked: Retry the export',
    })
    const helper = await until({
      what: 'the routine helper to take the worker\'s update',
      check: () => othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
        && session.env.OTHRYS_ACTOR?.startsWith('helper:') && session.received.length > 0),
    })

    // Othrys harvests the Claude Code version on a transcript record into the card's settings.
    const { sessions } = await titan.owner({
      args: [
        'task',
        'history',
        'invoices',
      ],
    })
    appendFileSync(
      sessions[0].transcript,
      `${JSON.stringify({
        type: 'assistant',
        timestamp: new Date().toISOString(),
        version: '9.9.9',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Retrying the export.',
            },
          ],
        },
      })}\n`,
    )
    await titan.owner({
      args: [
        'reply',
        'invoices',
        '--text',
        'Retry the export',
      ],
    })
    await until({
      what: 'the transcript\'s version to reach the card while the helper still works',
      check: async () => (await titan.owner({
        args: [
          'task',
          'show',
          'invoices',
          '--full',
        ],
      })).task.settings?.version === '9.9.9',
    })
    expect(helper.answered).toBe(0)
    const mainEdit = await titan.owner({
      args: [
        'task',
        'brief',
        'invoices',
        '--brief',
        'Retry the export without losing its rows',
      ],
    })
    expect(mainEdit.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('leased') }))
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'invoices',
        '--full',
      ],
    })).task.brief).toBe('Retry the export without losing its rows')
    const ungranted = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'outside-helper-grant',
        '--title',
        'Check the import log',
      ],
    })
    const helperEdit = await titan.as({ session: helper }).refused({
      args: [
        'task',
        'hold',
        ungranted.card.id,
      ],
    })
    expect(helperEdit.code).toBe('VALIDATION_ERROR')
    expect((await titan.task({ key: ungranted.card.id })).pause).toBeUndefined()

    const reportHelperTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes('Invoice checks rerun under existing instructions'),
      hold: true,
      reply: JSON.stringify({
        outcomes: [
          {
            task: id,
            audience: 'routine',
            summary: 'Reran invoice checks.',
          },
        ],
      }),
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        'invoices',
        '--actor',
        `worker:${id}`,
        '--text',
        `Invoice checks rerun under existing instructions\n${'Supporting invoice detail. '.repeat(100)}End of invoice evidence`,
      ],
    })
    helperTurn.release()
    await until({
      what: 'helper to hold the report',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_ACTOR?.startsWith('helper:')
        && session.received.some(text => text.includes('Invoice checks rerun under existing instructions'))),
    })
    expect(readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        titan.id,
        'titan.log',
      ),
      'utf8',
    )).toContain('End of invoice evidence')
    await workerLine({
      titan,
      key: 'invoices',
      line: 'note: New invoice progress during the helper lease',
    })
    await titan.chat({ text: 'Check the invoice report while the helper works' })
    await until({
      what: 'main to finish reading the leased report',
      check: () => main.received.some(text => text.includes('Check the invoice report while the helper works'))
        && turnsEnded({
          titanId: titan.id,
          session: main,
        }),
    })
    expect(main.received.find(text => text.includes('Check the invoice report while the helper works')))
      .not.toContain('New invoice progress during the helper lease')
    const { state: leased } = loadTitan({ titanId: titan.id })
    expect(taskStateLines({
      state: leased,
      card: leased.cards[id]!,
    })).toContain('latest: New invoice progress during the helper lease')
    reportHelperTurn.release()
    await until({
      what: 'helper to finish the worker report',
      check: () => (loadTitan({ titanId: titan.id }).state.helper?.usage?.batches ?? 0) >= 2,
    })
    const routineMessages = await titan.owner({
      args: [
        'titan',
        'messages',
        '--limit',
        '100',
      ],
    })
    expect(routineMessages.messages).not.toContainEqual(expect.objectContaining({
      actor: 'othrys',
      text: expect.stringContaining('Reran invoice checks.'),
    }))
    const pendingNotes = loadTitan({ titanId: titan.id }).state.contextNotes ?? []
    expect(pendingNotes).toContainEqual(expect.objectContaining({
      text: expect.stringContaining('Invoice checks rerun under existing instructions'),
      handled: false,
      helperAttempted:true,
    }))
    const presented=pendingNotes.filter(note=>note.report && note.task===id && note.presented)

    if (presented.length) {
      await titan.owner({
        args:[
          'titan',
          'processed',
          ...presented.map(note=>note.id),
        ],
      })
    }

    const scopeSummary = `  Invoice scope needs a decision: ${'the export also covers archived customers and their credit notes, '.repeat(8)}end of scope summary.  `
    const scopeTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Granted tasks:') && text.includes('Invoice scope needs a decision'),
      hold: true,
      reply: JSON.stringify({
        outcomes: [
          {
            task: id,
            status: 'needs_main',
            summary: scopeSummary,
          },
        ],
      }),
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        'invoices',
        '--actor',
        `worker:${id}`,
        '--text',
        'Invoice scope needs a decision',
      ],
    })
    await until({
      what: 'a later helper batch to hold the same task',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_ACTOR?.startsWith('helper:')
        && session.received.some(text => text.includes('Invoice scope needs a decision'))),
    })

    try {
      await titan.chat({ text: 'Summarize the invoice status' })
      await until({
        what: 'main to read the handled report',
        check: () => main.received.some(text => text.includes('Summarize the invoice status')),
      })
      const delivered = main.received.find(text => text.includes('Summarize the invoice status'))!
      expect(main.received.filter(text=>text.includes('Reran invoice checks.'))).toHaveLength(1)
      const context=delivered.slice(delivered.indexOf('<othrys-context>'))
      expect(context).not.toContain('Invoice checks rerun under existing instructions')
    } finally {
      scopeTurn.release()
    }

    await until({
      what: 'main to read the helper\'s whole scope summary',
      check: () => main.received.some(text => text.includes(scopeSummary)),
    })
    expect(main.received.find(text => text.includes(scopeSummary))).not.toContain('[unhandled]: Invoice scope needs a decision')
  },
)

test(
  'the streaming cut keeps unclosed Markdown out of view and shows all of a final reply',
  () => {
    const shown = ({
      text,
      final = false,
      fenced = false,
    }: {
      text: string
      final?: boolean
      fenced?: boolean
    }) => text.slice(
      0,
      safeEnd({
        text,
        end: text.length,
        final,
        fenced,
      }),
    )

    expect(shown({ text: 'Ship **on Fri' })).toBe('Ship ')
    expect(shown({ text: 'Ship **on Friday** after' })).toBe('Ship **on Friday** after')
    expect(shown({ text: 'Run `pnpm ver' })).toBe('Run ')
    expect(shown({ text: 'See [the docs](https://exa' })).toBe('See ')
    expect(shown({ text: '```s' })).toBe('')
    expect(shown({
      text: '```sh\npnpm build\n``',
      fenced: true,
    })).toBe('```sh\npnpm build\n')
    expect(shown({
      text: 'Ship **on Fri',
      final: true,
    })).toBe('Ship **on Fri')
  },
)

test(
  'owner messages sent while Titan works survive a restart that cuts its turn: Titan resumes once, is pointed at what it did not answer, and the messages stay in order',
  async () => {
    const titan = await othrys.titan()
    const answered = await titan.chat({ text: 'Check the completed inventory' })
    await until({
      what: 'the inventory reply to finish',
      check: () => answered.answered === 1 && queue({ titanId: titan.id })?.working === false,
    })
    const inventoryAgent = loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]!.agent
    await titan.owner({
      args: [
        'push',
        '--key',
        TITAN_CARD,
        '--actor',
        'othrys',
        '--file',
        '-',
      ],
      input: JSON.stringify({
        agent: inventoryAgent,
        activity: 'finished',
        title: 'Inventory checked',
      }),
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'plan the migration',
      reply: 'Migration planned.',
      partial: 'Migration',
      hold: true,
    })
    await titan.chat({ text: 'plan the migration' })

    for (const text of [
      'also check the indexes',
      'and the backups',
    ]) {
      await titan.owner({
        args: [
          'titan',
          'send',
          '--text',
          text,
        ],
      })
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--title',
        'Restart report',
        '--key',
        'restart-report',
      ],
    })
    const restartTask = await titan.task({ key: 'restart-report' })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--task',
        restartTask.id,
        '--actor',
        `worker:${restartTask.id}`,
        '--text',
        'Worker report awaiting restart',
      ],
    })

    await othrys.restart()
    const resumed = await until({
      what: 'Titan to resume its session after the restart',
      check: () => othrys.claude.sessions.find(s => s.env.OTHRYS_TITAN === titan.id && s.resumed),
    })
    await until({
      what: 'the resumed Titan to hear of the cut turn',
      check: () => resumed.received.some(text => text.includes('restart cut your last turn')),
    })
    expect(resumed.received.filter(text => text.includes('restart cut your last turn'))).toHaveLength(1)
    await until({
      what: 'the pending worker report to survive restart',
      check: () => resumed.received.some(text => text.includes('Worker report awaiting restart')),
    })

    const recoveredReport = resumed.received.find(text => text.includes('Worker report awaiting restart'))!
    expect(recoveredReport).toMatch(/record "[^"\n]+" \S+ \[unhandled\]: Worker report awaiting restart/)
    expect(recoveredReport).toContain('titan.log')
    const facts = readFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'titans',
        titan.id,
        'titan.log',
      ),
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
    const recoveredOwnerMessages = Array.from(
      recoveredReport.matchAll(/Read owner message "([^"]+)" in titan.log in full/g),
      match =>
        facts.find(fact => fact.id === match[1])?.event.data.text,
    )

    expect(recoveredOwnerMessages).toEqual(['plan the migration'])
    expect(recoveredReport).toContain('Owner message:\nalso check the indexes\nOwner message:\nand the backups\n')

    const { messages } = await titan.owner({
      args: [
        'titan',
        'messages',
      ],
    })
    expect(messages.map((message: { text: string }) => message.text)).toEqual([
      'Check the completed inventory',
      'plan the migration',
      'also check the indexes',
      'and the backups',
      'Worker report awaiting restart',
    ])
  },
)

test(
  'the line Claude Code writes itself when it resumes a cut turn is no answer and stays out of the chat',
  async () => {
    const titan = await othrys.titan()
    const text = 'Move the photos to the new album'
    const turn = othrys.claude.plan({
      titan: titan.id,
      text,
      hold: true,
    })
    onTestFinished(() => turn.release())
    await titan.chat({ text })
    const reply = 'The photos are in the new album.'
    othrys.claude.plan({
      titan: titan.id,
      match: ({ text: received }) => received.includes('restart cut your last turn'),
      reply,
    })
    const { cards } = loadTitan({ titanId: titan.id }).state
    const transcript = cards[TITAN_CARD]!.agent!.transcriptPath!
    const lastRecord = () => readFileSync(
      transcript,
      'utf8',
    ).trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
      .findLast(record => record.timestamp)
    await othrys.restart({
      whileStopped: () => appendFileSync(
        transcript,
        `${JSON.stringify({
          type: 'assistant',
          uuid: randomUUID(),
          timestamp: lastRecord().timestamp,
          message: {
            id: randomUUID(),
            role: 'assistant',
            model: '<synthetic>',
            stop_reason: 'stop_sequence',
            content: [
              {
                type: 'text',
                text: 'No response requested.',
              },
            ],
          },
        })}\n`,
      ),
    })
    const resumed = await until({
      what: 'Titan to resume its session after the restart',
      check: () => othrys.claude.sessions
        .find(session => session.env.OTHRYS_TITAN === titan.id && session.resumed),
    })
    const told = await until({
      what: 'the resumed Titan to hear of the cut turn',
      check: () => resumed.received.find(received => received.includes('restart cut your last turn')),
    })
    const { id } = loadTitan({ titanId: titan.id }).state.titanMessages!
      .find(message => message.text === text)!
    expect(told).toContain(`Read owner message ${JSON.stringify(id)}`)
    const page = await titan.page()
    onTestFinished(() => page.close())
    await page.send({
      name: 'thread',
      args: ['$titan'],
    })
    const shown = await until({
      what: 'the answer after the restart in the chat',
      check: async () => {
        const { lines = [] } = await titan.owner({
          args: [
            'titan',
            'chat',
          ],
        })
        const chat = lines.join('\n')

        return chat.includes(reply) && chat
      },
    })
    expect(shown).toContain(text)
    expect(shown).not.toContain('No response requested.')
  },
)

// The skill text under skills/ is what Othrys writes into Titan's folder, so a change to it reaches the agent as written.
test(
  'Titan\'s folder holds the shipped skills as written and every reference its contract links before its first turn, and loses a reference the skills dropped by its next',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'hello' })
    const shipped = join(
      import.meta.dirname,
      '..',
      '..',
      'skills',
    )

    for (const skill of TITAN_SKILLS) {
      const installed = readFileSync(
        join(
          session.cwd,
          '.agents',
          'skills',
          skill,
          'SKILL.md',
        ),
        'utf8',
      )

      expect(
        installed,
        skill,
      ).toBe(readFileSync(
        join(
          shipped,
          skill,
          'SKILL.md',
        ),
        'utf8',
      ))
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(installed)?.[1] ?? ''

      expect(
        parse(frontmatter),
        `${skill} frontmatter`,
      ).toMatchObject({
        name: skill,
        description: expect.any(String),
      })
    }

    const contract = readFileSync(
      join(
        session.cwd,
        'AGENTS.md',
      ),
      'utf8',
    )
    const links = [...contract.matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)].map(match => match[1])

    for (const link of links) {
      expect(
        existsSync(join(
          session.cwd,
          link,
        )),
        link,
      ).toBe(true)
    }

    const references = ({ skill }: { skill: string }) => join(
      session.cwd,
      '.agents',
      'skills',
      skill,
      'references',
    )
    const withReferences = references({ skill: ORCHESTRATE_SKILL })
    const withoutReferences = references({ skill: MANAGE_WORKERS_SKILL })
    mkdirSync(
      withReferences,
      { recursive: true },
    )
    mkdirSync(
      withoutReferences,
      { recursive: true },
    )

    for (const folder of [
      withReferences,
      withoutReferences,
    ]) {
      writeFileSync(
        join(
          folder,
          'dropped.md',
        ),
        'old guidance',
      )
    }

    const legacySettings = join(
      session.cwd,
      '.agents',
      'skills',
      'othrys-settings',
    )
    mkdirSync(
      legacySettings,
      { recursive: true },
    )
    writeFileSync(
      join(
        legacySettings,
        'SKILL.md',
      ),
      'old settings guidance',
    )

    await titan.chat({ text: 'hello again' })
    expect(existsSync(legacySettings)).toBe(false)

    for (const folder of [
      withReferences,
      withoutReferences,
    ]) {
      expect(
        existsSync(join(
          folder,
          'dropped.md',
        )),
        folder,
      ).toBe(false)
    }
  },
)

test(
  'cancelling compaction delivers held input once',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'compactable' })
    const { id } = await titan.task({ key: 'compactable' })
    othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    await titan.owner({
      args: [
        'reply',
        'compactable',
        '--text',
        '/compact',
      ],
    })
    const held = await titan.owner({
      args: [
        'reply',
        'compactable',
        '--text',
        'carry on with the plan',
      ],
    })
    const heard = () => worker.received.filter(text => text.includes('carry on with the plan')).length
    // The message waits behind the compaction.
    await until({
      what: 'the message to wait behind the running compaction',
      check: () => (loadTitan({
        titanId: titan.id,
      }).state.cards[id]).compaction?.inputs.some(input => input.id === held.reply.reply),
    })
    expect(heard()).toBe(0)

    const page = await titan.page()
    expect(await page.send({
      name: 'compact',
      args: [id],
    })).toMatchObject({ stopped: 'compaction' })
    page.close()

    await until({
      what: 'the held message to reach the worker',
      check: () => heard() === 1,
    })
    expect(heard()).toBe(1)
  },
)

// A message of the owner's as the page shows it in Titan's chat.
const chatEntry = async ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => {
  const page = await titan.page()
  const { thread } = await page.send({
    name: 'thread',
    args: ['$titan'],
  }) as {
    thread: {
      conversation: {
        entries: {
          role: string
          text: string
          receipt?: string
          waiting?: string
        }[]
      }
    }
  }
  page.close()

  return thread.conversation.entries.find(entry => entry.role === 'user' && entry.text === text)
}

test(
  'Stop cancels the message Titan had not taken as not delivered, and the same text sent again reaches Titan once',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'draft the notes',
      partial: 'Draft',
      hold: true,
    })
    const session = await titan.chat({ text: 'draft the notes' })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'also list the risks',
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'the stopped turn to end',
      check: () => session.answered === 1,
    })

    await until({
      what: 'the unread message to read as stopped',
      check: async () => (await chatEntry({
        titan,
        text: 'also list the risks',
      }))?.receipt === 'failed',
    })
    expect(await chatEntry({
      titan,
      text: 'also list the risks',
    })).toMatchObject({ waiting: 'stopped' })
    expect(heard({
      received: session.received,
      text: 'also list the risks',
    })).toBe(0)

    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'also list the risks',
      ],
    })
    await until({
      what: 'the message sent again to reach Titan',
      check: () => heard({
        received: session.received,
        text: 'also list the risks',
      }) === 1,
    })
  },
)

test(
  'Stop leaves the message Titan had already taken as received, even though its confirmation arrives after Stop',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'check the build',
      partial: 'Checking',
      hold: true,
      folds: true,
    })
    const session = await titan.chat({ text: 'check the build' })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'and the lint run',
      ],
    })
    await until({
      what: 'Titan to take the message into its turn',
      check: () => heard({
        received: session.received,
        text: 'and the lint run',
      }) === 1,
    })
    await titan.owner({
      args: [
        'titan',
        'stop',
      ],
    })
    await until({
      what: 'the stopped turn to end',
      check: () => session.answered === 2,
    })

    await until({
      what: 'the taken message to read as received',
      check: async () => (await chatEntry({
        titan,
        text: 'and the lint run',
      }))?.receipt === 'delivered',
    })
  },
)

// The texts Titan's own compaction holds as its inputs, as its card saves them.
const compactionInputs = ({ titanId }: { titanId: string }) => (loadTitan({
  titanId,
}).state.cards['$titan']).compaction?.inputs.map(input => input.text)

test(
  'a message removed from the queue never reaches Titan once its compaction ends, whether the compaction held it as its input or behind its stop, and the kept ones reach it once',
  async () => {
    const titan = await othrys.titan()
    const send = ({ text }: { text: string }) => titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        text,
      ],
    })
    const cancel = ({ id }: { id: string }) => titan.owner({
      args: [
        'titan',
        'cancel',
        id,
      ],
    })
    const queued = () => queue({ titanId: titan.id })?.compactInputs.map(input => input.text).join()
    const working = othrys.claude.plan({
      titan: titan.id,
      text: 'long task',
      reply: 'Done.',
      partial: 'Working',
      hold: true,
    })
    const session = await titan.chat({ text: 'long task' })
    const first = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    // Sent while Titan works, these reach its session before the compaction starts, which then holds them as its inputs.
    await send({ text: '/compact' })
    const removedInput = await send({ text: 'removed input' })
    await send({ text: 'kept input' })
    working.release()
    await until({
      what: 'the compaction to hold both messages as its inputs',
      check: () => compactionInputs({ titanId: titan.id })?.length === 2,
    })
    expect(await cancel({ id: removedInput.message })).toMatchObject({
      cancelled: removedInput.message,
    })
    await until({
      what: 'the queued messages to leave out the removed input',
      check: () => queued() === 'kept input',
    })
    first.release()
    await until({
      what: 'Titan to hear the kept input',
      check: () => heard({
        received: session.received,
        text: 'kept input',
      }) === 1,
    })

    const second = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    // Sent once the compaction runs, these wait behind its stop and reach Titan in its recap.
    await send({ text: '/compact' })
    await until({
      what: 'the second compaction to run',
      check: () => session.received.filter(message => message === '/compact').length === 2,
    })
    const removedHeld = await send({ text: 'removed while held' })
    await send({ text: 'kept while held' })
    await until({
      what: 'both messages to wait behind the compaction',
      check: () => queued() === 'removed while held,kept while held',
    })
    expect(await cancel({ id: removedHeld.message })).toMatchObject({
      cancelled: removedHeld.message,
    })
    second.release()
    const recap = await until({
      what: 'the recap after the compaction',
      check: () => session.received.find(message => message.includes('kept while held')),
    })

    expect(recap).not.toContain('removed while held')
    expect(session.received.filter(message => message.includes('removed'))).toEqual([])
  },
)

type Page = Awaited<ReturnType<Titan['page']>>

// The agent Titan last ran with, as the page's Last used mark reads it.
const lastRan = ({ titanId }: { titanId: string }) => (loadTitan({ titanId }).state.titanAgent)

// Claude's catalog runs "opus" at "high" effort when Titan names neither.
const chooseAgent = async ({
  page,
  agent,
}: {
  page: Page
  agent: Record<string, string>
}) => {
  expect((await page.send({
    name: 'titan-agent',
    args: [
      JSON.stringify({
        harness: 'claude',
        ...agent,
      }),
    ],
  })).type).toBe('receipt')
}

const sendToTitan = ({
  titan,
  text,
}: {
  titan: Titan
  text: string
}) => titan.owner({
  args: [
    'titan',
    'send',
    '--text',
    text,
  ],
})

for (const {
  harness,
  initialModel,
  nextModel,
  error,
} of [
    {
      harness: 'claude',
      initialModel: 'opus',
      nextModel: 'sonnet',
      error: 'Prompt is too long · automatic compaction failed: context window exceeded',
    },
    {
      harness: 'codex',
      initialModel: 'gpt-6.1-sol',
      nextModel: 'gpt-6-luna',
      error: 'Codex ran out of room in the model\'s context window.',
    },
  ] as const) {
  test(
    `${harness} Titan keeps its native session across model changes and recovers there after a context error`,
    async () => {
      const titan = await othrys.titan()
      const page = await titan.page()
      onTestFinished(() => page.close())

      const conversation = async () => {
        const { thread } = await page.send({
          name: 'thread',
          args: [TITAN_CARD],
        }) as {
          thread: { conversation: { entries: { text: string }[] } }
        }

        return thread.conversation.entries
      }

      await chooseAgent({
        page,
        agent: {
          harness,
          model: initialModel,
        },
      })
      const first = await titan.chat({ text: 'Remember the blue notebook' })
      await until({
        what: `${harness} Titan finishes the first turn`,
        check: () => first.answered > 0 && queue({ titanId: titan.id })?.working === false,
      })
      expect(first.model).toBe(initialModel)

      await chooseAgent({
        page,
        agent: {
          harness,
          model: nextModel,
        },
      })
      const changed = await titan.chat({ text: 'Continue with the new model' })
      await until({
        what: `${harness} Titan answers with its new model`,
        check: () => changed.answered > 0 && queue({ titanId: titan.id })?.working === false,
      })
      expect(changed).toMatchObject({
        id: first.id,
        model: nextModel,
      })
      expect(lastRan({ titanId: titan.id })).toMatchObject({
        harness,
        model: nextModel,
      })

      const failedPrompt = 'The saved conversation exceeds this model\'s window'

      if (harness === 'claude') {
        othrys.claude.plan({
          titan: titan.id,
          text: failedPrompt,
          claudeTurnError: error,
        })
      } else {
        othrys.codex.plan({
          titan: titan.id,
          text: failedPrompt,
          codexTurnError: error,
        })
      }

      await sendToTitan({
        titan,
        text: failedPrompt,
      })
      await until({
        what: `${harness} context failure is visible in Titan chat`,
        check: async () => (await conversation()).some(entry => entry.text.includes(error))
          && queue({ titanId: titan.id })?.working === false,
      })

      await chooseAgent({
        page,
        agent: {
          harness,
          model: initialModel,
        },
      })
      othrys[harness].plan({
        titan: titan.id,
        text: 'Continue with the larger model again',
        reply: 'Recovered using the larger model.',
      })
      const recovered = await titan.chat({ text: 'Continue with the larger model again' })
      await until({
        what: `${harness} Titan answers after switching back`,
        check: async () => recovered.answered > 0 && queue({ titanId: titan.id })?.working === false
          && (await conversation()).some(entry => entry.text === 'Recovered using the larger model.'),
      })
      expect(recovered).toMatchObject({
        id: first.id,
        model: initialModel,
      })
      expect(lastRan({ titanId: titan.id })).toMatchObject({
        harness,
        model: initialModel,
      })
      const entries = await conversation()
      expect(entries.filter(entry => entry.text.includes(error))).toHaveLength(1)
      expect(entries.some(entry => entry.text.includes('Remember the blue notebook'))).toBe(true)
      expect(entries.some(entry => entry.text === 'Recovered using the larger model.')).toBe(true)
      const sessions = harness === 'claude' ? othrys.claude.sessions : othrys.codex.sessions
      expect(new Set(sessions.filter(session => session.env.OTHRYS_TITAN === titan.id)
        .map(session => session.id))).toEqual(new Set([first.id]))
    },
  )
}

test(
  'choosing the model and effort Titan already runs with keeps its session, and a changed effort applies to the next messages in order',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const session = await titan.chat({ text: 'first message' })

    await chooseAgent({
      page,
      agent: { model: 'sonnet' },
    })
    await chooseAgent({
      page,
      agent: {
        model: 'sonnet',
        effort: 'low',
      },
    })
    await chooseAgent({
      page,
      agent: {
        model: 'opus',
        effort: 'low',
      },
    })
    await chooseAgent({
      page,
      agent: {
        model: 'opus',
        effort: 'high',
      },
    })
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'unchanged agent',
      ],
    })
    await until({
      what: 'Titan to hear the message sent with its agent chosen again',
      check: () => heard({
        received: session.received,
        text: 'unchanged agent',
      }) === 1,
    })
    await chooseAgent({
      page,
      agent: { effort: 'low' },
    })
    await sendToTitan({
      titan,
      text: 'first after the change',
    })
    await sendToTitan({
      titan,
      text: 'second after the change',
    })
    const received = () => othrys.claude.sessions.filter(s => s.env.OTHRYS_TITAN === titan.id)
      .flatMap(s => s.received.map(message => message.split('\n').at(-1)))
    await until({
      what: 'Titan to hear both messages sent after the effort change',
      check: () => received().includes('second after the change'),
    })
    expect(received()).toEqual([
      'first message',
      'unchanged agent',
      'first after the change',
      'second after the change',
    ])
    expect(lastRan({ titanId: titan.id })).toMatchObject({ effort: 'low' })
    page.close()
  },
)

test(
  'a Titan switched to another account of the same harness resumes the same session from a copy, with its effort, also after a restart',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const other = mkdtempSync(join(
      tmpdir(),
      'claude-moved-',
    ))
    onTestFinished(() => rmSync(
      other,
      {
        recursive: true,
        force: true,
      },
    ))
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:moved',
        '--provider',
        'claude',
        '--folder',
        other,
      ],
    })
    await chooseAgent({
      page,
      agent: {
        model: 'sonnet',
        effort: 'low',
      },
    })
    const first = await titan.chat({ text: 'before the switch' })
    await chooseAgent({
      page,
      agent: { account: 'claude:moved' },
    })
    const moved = await titan.chat({ text: 'after the switch' })
    page.close()
    expect(moved).toMatchObject({
      id: first.id,
      resumed: true,
      env: { CLAUDE_CONFIG_DIR: other },
    })
    expect(existsSync(transcriptPath({
      cwd: first.cwd,
      session: first.id,
      folder: first.env.CLAUDE_CONFIG_DIR,
    }))).toBe(true)
    expect(lastRan({ titanId: titan.id })).toMatchObject({
      account: 'claude:moved',
      model: 'sonnet',
      effort: 'low',
    })
    const copy = transcriptPath({
      cwd: moved.cwd,
      session: moved.id,
      folder: other,
    })
    await until({
      what: 'the turn after the switch to end',
      check: () => Object.values(loadTitan({ titanId: titan.id }).state.sessions ?? {})
        .some(session => session.agent.sessionId === moved.id
        && session.agent.account === 'claude:moved'
        && (session.sessionActivity ?? session.activity) !== 'working'),
    })
    appendFileSync(
      copy,
      `${JSON.stringify({
        type: 'summary',
        summary: 'Written after the switch',
        leafUuid: randomUUID(),
      })}\n`,
    )

    await othrys.restart()
    const resumed = await titan.chat({ text: 'after the restart' })

    expect(resumed).toMatchObject({
      id: moved.id,
      env: { CLAUDE_CONFIG_DIR: other },
    })
    const conversation = readFileSync(
      copy,
      'utf8',
    )
    expect(conversation).toContain('before the switch')
    expect(conversation).toContain('Written after the switch')
  },
)

test(
  'Titan copies the Codex rollout on an account switch and starts fresh if the latest rollout is missing',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const other = mkdtempSync(join(
      tmpdir(),
      'codex-other-',
    ))
    onTestFinished(() => rmSync(
      other,
      {
        recursive: true,
        force: true,
      },
    ))
    await titan.owner({
      args: [
        'account',
        'set',
        'codex:other',
        '--provider',
        'codex',
        '--folder',
        other,
      ],
    })
    await chooseAgent({
      page,
      agent: {
        harness: 'codex',
        account: 'codex:test',
      },
    })
    othrys.codex.plan({
      titan: titan.id,
      text: 'remember this',
      reply: 'the blue notebook',
    })
    const first = await titan.chat({ text: 'remember this' })
    await chooseAgent({
      page,
      agent: {
        harness: 'codex',
        account: 'codex:other',
      },
    })
    const moved = await titan.chat({ text: 'continue here' })
    expect(moved).toMatchObject({
      id: first.id,
      resumed: true,
      env: { CODEX_HOME: other },
    })
    await until({
      what: 'Titan to finish the resumed Codex turn',
      check: () => queue({ titanId: titan.id })?.working === false,
    })
    const rollout = join(
      other,
      'sessions',
      `${first.id}.jsonl`,
    )
    expect(readFileSync(
      rollout,
      'utf8',
    )).toContain('the blue notebook')
    unlinkSync(rollout)
    await chooseAgent({
      page,
      agent: {
        harness: 'codex',
        account: 'codex:test',
      },
    })
    const fresh = await titan.chat({ text: 'start again' })
    expect(fresh.env.CODEX_HOME).toBe(first.env.CODEX_HOME)
    expect(fresh.resumed).toBe(false)
    expect(fresh.id).not.toBe(first.id)
    page.close()
  },
)

test(
  'switching Titan from Codex to Claude resumes a Claude session that holds the Codex conversation and marks the change',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    othrys.codex.plan({
      titan: titan.id,
      text: 'remember the codename',
      reply: 'Noted: Bluebird.',
    })
    await sendToTitan({
      titan,
      text: 'remember the codename',
    })
    await until({
      what: 'Codex to answer',
      check: () => othrys.codex.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.answered === 1),
    })
    await chooseAgent({
      page,
      agent: {},
    })
    await sendToTitan({
      titan,
      text: 'what was it?',
    })
    await until({
      what: 'Claude to hear the next message',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.endsWith('what was it?'))),
    })
    const claude = othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id)!
    expect(claude.resumed).toBe(true)
    expect(claude.received[0]).toContain(`Refresh: your memory file is ${memoryPath({ file: `titans/${titan.id}.md` })}`)
    expect(claude.received[0]).not.toContain('Conversation context:')
    const written = readFileSync(
      transcriptPath({
        cwd: claude.cwd,
        session: claude.id,
        folder: claude.env.CLAUDE_CONFIG_DIR,
      }),
      'utf8',
    )
    expect(written).toContain('remember the codename')
    expect(written).toContain('Noted: Bluebird.')
    await until({
      what: 'the line that says Titan changed',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages?.some(message => message.kind === 'divider'
        && message.text.startsWith('Codex → Claude Code · codex:test → claude:test')) ?? false,
    })
    page.close()
  },
)

test.each([
  {
    reason: 'invalid transcript',
    record: undefined,
  },
  {
    reason: 'compaction summary is encrypted',
    record: {
      type: 'compacted',
      payload: {
        message: '',
        replacement_history: [
          {
            type: 'compaction',
            encrypted_content: 'gAAAA',
          },
        ],
      },
    },
  },
])(
  'switching Titan from Codex to Claude starts fresh and explains why when there is $reason',
  async ({
    reason,
    record,
  }) => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    othrys.codex.plan({
      titan: titan.id,
      text: 'before the encrypted summary',
      reply: 'Seen.',
    })
    await sendToTitan({
      titan,
      text: 'before the encrypted summary',
    })
    await until({
      what: 'Codex to answer',
      check: () => othrys.codex.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.answered === 1),
    })
    const codex = othrys.codex.sessions.find(session => session.env.OTHRYS_TITAN === titan.id)!
    const line = record ? JSON.stringify({
      ...record,
      timestamp: new Date().toISOString(),
    }) : '{"type":'
    appendFileSync(
      join(
        codex.env.CODEX_HOME!,
        'sessions',
        `${codex.id}.jsonl`,
      ),
      `${line}\n`,
    )
    await chooseAgent({
      page,
      agent: {},
    })
    await sendToTitan({
      titan,
      text: 'carry on',
    })
    await until({
      what: 'Claude to hear the message',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.endsWith('carry on'))),
    })
    const fresh = othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id)!
    expect(fresh.resumed).toBe(false)
    await until({
      what: 'the reason Claude started fresh',
      check: () => {
        const messages = loadTitan({ titanId: titan.id }).state.titanMessages

        return messages?.some(message => message.text?.includes(reason)) ?? false
      },
    })
    page.close()
  },
)

test(
  'switching Titan from Claude to Codex resumes a Codex thread that holds the Claude conversation and marks the change',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    const first = await titan.chat({ text: 'remember the codename' })
    await until({
      what: 'Claude to answer',
      check: () => first.answered === 1,
    })
    await chooseAgent({
      page,
      agent: { harness: 'codex' },
    })
    await sendToTitan({
      titan,
      text: 'what was it?',
    })
    await until({
      what: 'Codex to hear the next message',
      check: () => othrys.codex.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(text => text.endsWith('what was it?'))),
    })
    const codex = othrys.codex.sessions.find(session => session.env.OTHRYS_TITAN === titan.id)!
    expect(codex.resumed).toBe(true)
    const rollout = readdirSync(
      join(
        codex.env.CODEX_HOME!,
        'sessions',
      ),
      { recursive: true },
    ).map(String)
      .find(name => name.endsWith(`${codex.id}.jsonl`) && name.includes('rollout-'))
    expect(readFileSync(
      join(
        codex.env.CODEX_HOME!,
        'sessions',
        rollout!,
      ),
      'utf8',
    )).toContain('remember the codename')
    const messages = loadTitan({ titanId: titan.id }).state.titanMessages
    expect(messages?.filter(message => message.kind === 'divider').map(message => message.text)).toEqual([expect.stringMatching(/^Claude Code → Codex · claude:test → codex:test/)])
    page.close()
  },
)

test(
  'a queued operation recap waits for a later operation and keeps the first stop boundary',
  async () => {
    const titan = await othrys.titan()
    let now = Date.now()
    const firstSince = new Date(now).toISOString()
    const recaps: {
      id: string
      text: string
    }[] = []
    const operations = createTitanOperations({
      titanId: titan.id,
      queuedTitan: new Set(),
      at: () => new Date(now).toISOString(),
      note: ({ fn }) => withWriter({
        titanId: titan.id,
        fn,
      }),
      armWake: () => {},
      host: () => ({
        titan: async ({
          id,
          text,
        }) => {
          recaps.push({
            id,
            text,
          })

          return { state: 'queued' }
        },
      }),
    })
    await operations.startOperation({
      id: 'first-review-operation',
      kind: 'compaction',
    })
    operations.endOperation({
      id: 'first-review-operation',
      error: 'first operation failed',
    })
    await until({
      what: 'the first recap to enter the turn queue',
      check: () => recaps.length === 1,
    })
    now += 1
    await operations.startOperation({
      id: 'second-review-operation',
      kind: 'compaction',
    })
    expect(operations.stoppedFor({ id: recaps[0]!.id })).toBe(true)
    operations.endOperation({
      id: 'second-review-operation',
      error: 'second operation failed',
    })
    await until({
      what: 'the final recap to enter the turn queue',
      check: () => recaps.length === 2,
    })
    expect(recaps[1]!.text).toContain(`waited from ${firstSince}`)
    expect(operations.stoppedFor({ id: recaps[0]!.id })).toBe(true)
    expect(operations.stoppedFor({ id: recaps[1]!.id })).toBe(false)
  },
)

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
])(
  'each Titan turn receives changed task cards with worker links and skips unchanged cards ($harness)',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await chooseAgent({
      page,
      agent: { harness },
    })
    const { worker: reviewWorker } = await titan.startTask({ key: 'review-page' })
    await titan.startTask({ key: 'unchanged-card' })

    const session = await titan.chat({ text: 'Read the initial cards' })
    expect(session.received[0]).toContain('review-page')
    await until({
      what: 'the initial turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })
    await workerLine({
      titan,
      key: 'review-page',
      line: 'link: https://example.com/drawing Design review',
    })
    await workerLine({
      titan,
      key: 'review-page',
      line: 'link: https://example.com/preview App preview',
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'review-page',
        '--text',
        'Use the blue layout on the review page',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the owner message to reach the worker',
      check: () => reviewWorker.received.some(text => text.includes('Use the blue layout on the review page')) && reviewWorker.answered === 2,
    })
    await until({
      what: 'the worker to finish its reply',
      check: async () => (await titan.task({ key: 'review-page' })).status === 'idle',
    })
    await workerLine({
      titan,
      key: 'review-page',
      line: 'note: Review page is in progress',
    })
    await workerLine({
      titan,
      key: 'review-page',
      line: 'note: Review page is ready',
    })
    await titan.chat({ text: 'Read the changed cards' })
    const changed = session.received.find(text => text.endsWith('Read the changed cards'))!
    const digest = changed.slice(
      0,
      changed.indexOf('</othrys-digest>'),
    )
    expect(digest).toContain('Task cards (changed since your last turn):')
    expect(changed).not.toContain('Use the blue layout on the review page')
    expect(changed).not.toContain('Review page is ready')
    expect(digest).toContain('https://example.com/drawing')
    expect(digest).toContain('https://example.com/preview')
    expect(digest).not.toContain('unchanged-card')
    expect(digest).not.toContain('Open cards:')
    await until({
      what: 'the changed turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })
    await titan.chat({ text: 'Read the unchanged cards' })
    const unchanged = session.received.find(text => text.endsWith('Read the unchanged cards'))!
    const nextDigest = unchanged.slice(
      0,
      unchanged.indexOf('</othrys-digest>'),
    )
    expect(nextDigest).not.toContain('Use the blue layout on the review page')
    expect(nextDigest).not.toContain('https://example.com/drawing')
    expect(nextDigest).not.toContain('Open cards:')
    await until({
      what: 'the unchanged turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })

    await workerLine({
      titan,
      key: 'review-page',
      line: 'link: https://example.com/active-review Active review',
    })
    await titan.chat({ text: 'Read the first review update' })
    const firstUpdate = session.received.find(text => text.endsWith('Read the first review update'))!
    expect(firstUpdate).toContain('https://example.com/active-review')
    await until({
      what: 'the first review update turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })

    await workerLine({
      titan,
      key: 'review-page',
      line: 'link: https://example.com/second-review Second review',
    })
    await workerLine({
      titan,
      key: 'review-page',
      line: 'note: Decision: Review page was updated after the first turn',
    })
    await titan.chat({ text: 'Read the second review update' })
    const secondUpdate = session.received.find(text => text.endsWith('Read the second review update'))!
    expect(secondUpdate).toContain('https://example.com/second-review')
    expect(secondUpdate).toContain('Review page was updated after the first turn')
    await until({
      what: 'the second review update turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })

    const files = await prepareRefreshFiles({ titanId: titan.id })
    const provider = harness === 'claude' ? othrys.claude : othrys.codex
    provider.plan({
      titan: titan.id,
      text: 'Compact task context',
      compacting: true,
      compactTo: 500,
    })
    const answers = session.answered
    const savedCompactions = () =>
      loadTitan({ titanId: titan.id }).state.cards.$titan?.compaction?.operations ?? []
    const previousCompactions = new Set(savedCompactions().map(operation => operation.id))
    await titan.chat({ text: 'Compact task context' })
    await until({
      what: 'the compacted turn to finish',
      check: () => {
        const current = queue({ titanId: titan.id })
        const completed = savedCompactions().some(operation =>
          !previousCompactions.has(operation.id) && operation.state === 'done')

        return session.answered > answers && completed && !current?.working
          && current?.holding === false
      },
    })
    await titan.chat({ text: 'Read the full snapshot after compaction' })
    const afterCompact = session.received.find(text => text.endsWith('Read the full snapshot after compaction'))!
    expect(afterCompact).not.toContain('Task cards (all open cards):')
    const snapshot = session.contexts?.at(-1)
    expect(snapshot).toContain('Task cards (all open cards):')
    expect(snapshot).not.toContain('Conversation context:')
    expect(snapshot).toContain('https://example.com/drawing')
    expect(snapshot).toContain('https://example.com/active-review')
    expect(snapshot).toContain('titan.log')
    expectRefresh({
      context: snapshot,
      ...files,
    })
    await until({
      what: 'the post-compaction turn to finish',
      check: () => !queue({ titanId: titan.id })?.working,
    })

    page.close()

    const logPath = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
      'titan.log',
    )
    expect(readFileSync(
      logPath,
      'utf8',
    )).toContain('Read the full snapshot after compaction')
  },
)

test(
  'a Titan turn lists at most 40 task cards, and the next turn brings the changes the last one had no room for',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    onTestFinished(() => page.close())

    const each = async ({ args }: { args({ index }: { index: number }): string[] }) => {
      for (let index = 0; index < 41; index++) {
        expect((await page.send({
          name: 'task',
          args: args({ index }),
        })).type).toBe('receipt')
      }
    }

    const read = async ({ text }: { text: string }) => {
      const session = await titan.chat({ text })
      await until({
        what: 'the turn to finish',
        check: () => !queue({ titanId: titan.id })?.working,
      })

      return session.received.find(received => received.endsWith(text))!
    }

    await each({
      args: ({ index }) => [
        'create',
        '--key',
        `snapshot-${index}`,
        '--title',
        `Snapshot card ${index}`,
        '--no-start',
      ],
    })
    const initial = await read({ text: 'Read the initial cards' })
    expect(initial).not.toContain('Snapshot card 40')
    expect(initial).toMatch(/Open cards: .*41 not started/)

    await each({
      args: ({ index }) => [
        'rename',
        `snapshot-${index}`,
        '--title',
        `Changed snapshot card ${index}`,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'new-overflow-card',
        '--title',
        'New overflow card',
        '--no-start',
      ],
    })
    const overflowCard = await titan.task({ key: 'new-overflow-card' })
    const capped = await read({ text: 'Read the capped changes' })
    expect(capped).toContain('2 more changed cards')
    expect(capped).toContain('Changed snapshot card 39')
    expect(capped).toContain('New overflow card')
    expect(capped).toContain('Changed snapshot card 40')
    expect(capped).not.toMatch(/Changed snapshot card [01]\b/)

    await titan.owner({
      args: [
        'task',
        'hide',
        'new-overflow-card',
      ],
    })
    const remainder = await read({ text: 'Read the remaining change' })
    expect(remainder).toContain('Changed snapshot card 0')
    expect(remainder).toMatch(/Changed snapshot card 1\b/)
    expect(remainder).not.toContain('Changed snapshot card 40')
    expect(remainder).not.toContain('Changed snapshot card 39')
    expect(remainder).toContain(`${overflowCard.id} is no longer listed`)

    await each({
      args: ({ index }) => [
        'hide',
        `snapshot-${index}`,
      ],
    })
    const hidden = await read({ text: 'Read the hidden-card changes' })
    expect(hidden.match(/is no longer listed/g)).toHaveLength(40)
    expect(hidden).toContain('1 more changed cards')
    const lastHidden = await read({ text: 'Read the last hidden-card change' })
    expect(lastHidden.match(/is no longer listed/g)).toHaveLength(1)
  },
)

test(
  'digest recovery reads the latest checkpoint across read boundaries, partial records and a line far longer than a read',
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(
      tmpdir(),
      'othrys-digest-tail-',
    ))
    onTestFinished(() => rmSync(
      root,
      {
        recursive: true,
        force: true,
      },
    ))
    const path = join(
      root,
      'session.jsonl',
    )
    const digest = `<othrys-digest>${'é'.repeat(70_000)}</othrys-digest>`
    writeFileSync(
      path,
      [
        JSON.stringify({
          type: 'user',
          message: { content: '<othrys-digest>old</othrys-digest>' },
        }),
        JSON.stringify({
          type: 'system',
          subtype: 'compact_boundary',
        }),
        JSON.stringify({
          type: 'user',
          message: { content: digest },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { content: 'x'.repeat(3_000_000) },
        }),
        '{"partial":',
      ].join('\n'),
    )
    const context = createDigestContext({
      agent: {
        provider: 'claude-code',
        sessionId: 'synthetic',
        transcriptPath: path,
      },
      render: async ({
        previousDigest,
        compacted,
      }) => {
        expect(compacted).toBe(false)

        return previousDigest ?? ''
      },
    })
    expect(await context()).toBe(digest)
  },
)

test(
  'a worker seen again with nothing else new leaves its card out of the next digest',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'seen-again' })
    const card = await titan.task({ key: 'seen-again' })
    const state = structuredClone(loadTitan({ titanId: titan.id }).state)
    const sessionId = state.cards[card.id]?.sessionIds?.[0]
    const session = sessionId && state.sessions?.[sessionId]

    if (!session) {
      throw new Error('The started worker has no session')
    }

    const render = ({ previousDigest }: { previousDigest?: string }) => titanDigest({
      titanId: titan.id,
      records: 'Read the records.',
      state,
      memory: new Map(),
      previousDigest,
      checkpointed: true,
    })
    const first = render({})
    expect(first).toContain(card.id)
    session.lastSeen = session.lastSeen === '2000-01-01T00:00:00.000Z'
      ? '2000-01-02T00:00:00.000Z'
      : '2000-01-01T00:00:00.000Z'
    const next = render({ previousDigest: first })
    expect(next).toContain('Changes since your previous digest')
    expect(next).not.toContain(card.id)
  },
)

test(
  'a digest names open pull requests and those that just changed, and counts the settled ones that state.md lists',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'many-pulls' })
    const { id } = await titan.task({ key: 'many-pulls' })
    const state = structuredClone(loadTitan({ titanId: titan.id }).state)
    const card = state.cards[id]!
    const url = ({ number }: { number: number }) => `https://github.com/example/demo/pull/${number}`
    card.links = [
      1,
      2,
      3,
      4,
    ].map(number => ({
      kind: 'github_pr' as const,
      url: url({ number }),
      number,
      state: number === 4 ? 'open' as const : 'merged' as const,
    }))
    const render = ({ previousDigest }: { previousDigest?: string }) => titanDigest({
      titanId: titan.id,
      records: 'Read the records.',
      state,
      memory: new Map(),
      previousDigest,
      checkpointed: true,
    })
    const first = render({})
    expect(first).toContain(url({ number: 4 }))
    expect(first).toContain('3 merged')
    expect(first).not.toContain(url({ number: 1 }))

    card.links[3]!.state = 'merged'
    const merged = render({ previousDigest: first })
    expect(merged).toContain(`${url({ number: 4 })} (merged)`)
    expect(merged).toContain('3 merged')
    expect(merged).not.toContain(url({ number: 1 }))

    card.title = 'Renamed afterwards'
    const later = render({ previousDigest: merged })
    expect(later).toContain('Renamed afterwards')
    expect(later).toContain('4 merged')
    expect(later).not.toContain(url({ number: 4 }))

    const stateFile = taskStateLines({
      state,
      card,
    }).join('\n')

    for (const link of card.links) {
      expect(stateFile).toContain(link.url)
    }
  },
)

test(
  'a task\'s state file shows what the owner wrote to its worker whole, and a comment as its place and words',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'owner-words' })
    const { id } = await titan.task({ key: 'owner-words' })

    const stateAfter = async ({ text }: { text: string }) => {
      await titan.owner({
        args: [
          'task',
          'send',
          'owner-words',
          '--text',
          text,
          '--harness',
          'claude',
        ],
      })

      const { state } = loadTitan({ titanId: titan.id })

      return taskStateLines({
        state,
        card: state.cards[id]!,
      }).join('\n')
    }

    const long = `Keep the rows as they are${', and look at them on a phone too'.repeat(8)}. Take the blue one`
    expect(await stateAfter({ text: long })).toContain(`owner: ${long}`)

    const comment = {
      messageId: 'reply-1',
      reference: 'claude-code:session:reply-1',
      block: 0,
      offset: 0,
      at: '2026-12-25T07:08:45.000Z',
    }
    const commented = await stateAfter({
      text: commentReply({
        draft: 'Then build it.',
        card: 'owner-words',
        comments: [
          {
            ...comment,
            id: 'first',
            quote: 'B',
            paragraph: 'Which one: A, B or C?',
            text: 'This one,\n# with the reset time',
          },
          {
            ...comment,
            id: 'second',
            block: 1,
            offset: 40,
            quote: 'The bar is the time until the reset',
            text: 'Not this',
          },
        ],
      }),
    })
    expect(commented).toContain('owner: on "B": This one, # with the reset time; on "The bar is the time until the reset": Not this; Then build it.')
    expect(commented).not.toContain('Message reference')
  },
)

test(
  'a digest older than the latest twenty is answered with a full digest',
  async () => {
    const titan = await othrys.titan()
    const state = structuredClone(loadTitan({ titanId: titan.id }).state)
    const render = ({
      previousDigest,
      version = 0,
    }: {
      previousDigest?: string
      version?: number
    }) => titanDigest({
      titanId: titan.id,
      records: 'Read the records.',
      state,
      memory: new Map([
        [
          'memory:owner.md',
          `Owner memory ${version}`,
        ],
      ]),
      previousDigest,
      checkpointed: true,
    })
    const first = render({})

    for (let version = 1; version <= 20; version += 1) {
      render({ version })
    }

    expect(render({ previousDigest: first })).toContain('Task cards (all open cards):')
  },
)

test(
  'clearing task threads stops every task stream while Titan and another tab keep following',
  async () => {
    const titan = await othrys.titan()
    const first = await titan.startTask({ key: 'first-thread' })
    const second = await titan.startTask({ key: 'second-thread' })
    const ids = [
      (await titan.task({ key: 'first-thread' })).id,
      (await titan.task({ key: 'second-thread' })).id,
    ]
    const received = new Set<string>()
    const watched = new Set<string>()

    const observe = ({ cards }: { cards: Set<string> }) => {
      return ({ message }: { message: ServerMessage }) => {
        if (message.type === 'thread') {
          cards.add(message.thread.card)
        } else if (message.type === 'thread.delta') {
          cards.add(message.delta.page.card)
        }
      }
    }

    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: observe({ cards: received }),
    })
    const other = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: observe({ cards: watched }),
    })

    try {
      await page.send({
        name: 'thread',
        args: [TITAN_CARD],
      })

      for (const id of ids) {
        await page.send({
          name: 'thread',
          args: [id],
        })
        await other.send({
          name: 'thread',
          args: [id],
        })
      }

      const cleared = await page.send({
        name: 'thread',
        args: [],
      })
      expect(cleared.type).toBe('receipt')
      received.clear()
      watched.clear()

      for (const id of ids) {
        await titan.owner({
          args: [
            'reply',
            id,
            '--text',
            'Reply after this tab stopped following',
          ],
        })
      }

      await until({
        what: 'both workers answer and the other tab receives both live threads',
        check: () => first.worker.answered === 2 && second.worker.answered === 2
          && ids.every(id => watched.has(id)),
      })
      const session = await titan.chat({ text: 'The Titan conversation stays subscribed' })
      await until({
        what: 'the cleared tab still receives Titan live replies',
        check: () => session.answered > 0 && received.has(TITAN_CARD),
      })
      expect([...received]).toEqual([TITAN_CARD])
    } finally {
      page.close()
      other.close()
    }
  },
)

test(
  'a message the harness recorded under its own id is paired by that id and delivered by it, even when its words differ, a later message has the same words or its line is long enough to be split',
  () => {
    const first = {
      id: '6f1c2a4e-0b7d-4c55-9a3e-1d2b3c4d5e6f',
      action: 'send' as const,
      actor: 'web',
      titan: 'h',
      text: 'yes',
      at: '2026-11-20T10:00:00.000Z',
    }
    const second = {
      ...first,
      id: '7a2d3b5f-1c8e-4d66-8b4f-2e3c4d5e6f70',
      at: '2026-11-20T10:00:01.000Z',
    }
    const redacted = {
      ...first,
      id: '8b3e4c60-2d9f-4e77-9c50-3f4d5e6f7081',
      text: 'the key is hunter2',
      at: '2026-11-20T10:00:02.000Z',
    }
    const long = {
      ...first,
      id: '9c4f5d71-3ea0-4f88-8d61-405e6f708192',
      text: 'Ship the release notes. '.repeat(60),
      at: '2026-11-20T10:00:05.000Z',
    }
    const rows = titanMessages({
      messages: [
        first,
        second,
        redacted,
        long,
      ],
      transcript: [
        {
          id: '10:m0',
          kind: 'message',
          role: 'user',
          text: 'yes',
          at: '2026-11-20T10:00:03.000Z',
          inputUuid: first.id,
        },
        {
          id: '20:m0',
          kind: 'message',
          role: 'user',
          text: 'the key is [redacted]',
          at: '2026-11-20T10:00:04.000Z',
          inputUuid: redacted.id,
        },
        ...splitEntry({
          entry: {
            id: '30:m0',
            kind: 'message',
            role: 'user',
            text: long.text,
            at: '2026-11-20T10:00:06.000Z',
            inputUuid: long.id,
          },
        }),
      ],
    })

    expect(rows.toSorted((
      a,
      b,
    ) => a.id.localeCompare(b.id)).map(row => [
      row.id,
      row.reference,
      row.text,
      row.receipt,
    ])).toEqual([
      [
        '10:m0',
        first.id,
        'yes',
        'delivered',
      ],
      [
        '20:m0',
        redacted.id,
        'the key is hunter2',
        'delivered',
      ],
      [
        '30:m0.0',
        long.id,
        long.text,
        'delivered',
      ],
      [
        second.id,
        second.id,
        'yes',
        undefined,
      ],
    ])
  },
)

test(
  'a failed Titan input remains retryable while its host is down and concurrent retries deliver once',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const text = 'retry this saved input'
    const id = randomUUID()
    const args = [
      'titan',
      'send',
      '--text',
      text,
      '--event-id',
      id,
    ]
    othrys.codex.plan({
      titan: titan.id,
      text,
      refuse: true,
    })
    await titan.owner({ args })

    const message = () => {
      const state = loadTitan({ titanId: titan.id }).state

      return state.titanMessages!.find(input => input.id === id)!
    }

    await until({
      what: 'the refusal to be saved',
      check: () => message().failure,
    })
    const failure = message().failure
    let stoppedMessage: ReturnType<typeof message> | undefined
    await othrys.restart({
      whileStopped: async () => {
        await titanSend({
          titanId: titan.id,
          values: {
            text,
            'event-id': id,
          },
        })
        stoppedMessage = { ...message() }
      },
    })
    expect(stoppedMessage?.failure).toBe(failure)
    expect(stoppedMessage?.attempt).toBeUndefined()
    const turn = othrys.codex.plan({
      titan: titan.id,
      text,
      hold: true,
    })
    onTestFinished(() => turn.release())
    await Promise.all([
      titan.owner({ args }),
      titan.owner({ args }),
    ])
    await until({
      what: 'the retry to be taken',
      check: () => message().received,
    })
    expect(message().attempt).toBe(1)
    const attempts = othrys.codex.sessions.flatMap(session => session.received)
      .filter(input => input.endsWith(text))
    expect(attempts).toHaveLength(2)
  },
)

test(
  'a refused recovery recap fails every owner message it carries',
  async () => {
    const titan = await othrys.titan()
    const page = await titan.page()
    await page.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    page.close()
    const messages: string[] = []
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('first held request') && text.includes('second held request'),
      refuse: true,
    })
    await othrys.restart({
      whileStopped: async () => {
        await withWriter({
          titanId: titan.id,
          fn: ({ writer }) => applyDecision({
            writer,
            decision: operationEvent({
              state: writer.state,
              operation: {
                id: randomUUID(),
                kind: 'restart',
                state: 'started',
              },
              meta: {
                actor: 'othrys',
                at: new Date().toISOString(),
              },
            }),
          }),
        })

        for (const text of [
          'first held request',
          'second held request',
        ]) {
          const id = randomUUID()
          messages.push(id)
          await titanSend({
            titanId: titan.id,
            values: {
              text,
              'event-id': id,
            },
          })
        }
      },
    })
    await until({
      what: 'both carried messages to show the refusal',
      check: () => {
        const saved = loadTitan({ titanId: titan.id }).state.titanMessages!

        return messages.every(id => saved.find(message => message.id === id)?.failure?.includes('refused'))
      },
    })

    for (const text of [
      'first held request',
      'second held request',
    ]) {
      expect(await chatEntry({
        titan,
        text,
      })).toMatchObject({ receipt: 'failed' })
    }
  },
)

test(
  'recovery drains a retried compaction input and the input after it exactly once',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'prepare compaction recovery' })
    await until({
      what: 'the preparation to finish',
      check: () => session.answered === 1,
    })
    const texts = [
      'retried compaction request',
      'next compaction request',
    ]
    await othrys.restart({
      whileStopped: async () => {
        for (const text of texts) {
          const id = randomUUID()
          await titanSend({
            titanId: titan.id,
            values: {
              text,
              'event-id': id,
            },
          })
          await withWriter({
            titanId: titan.id,
            fn: ({ writer }) => {
              const at = new Date().toISOString()

              if (text === texts[0]) {
                failTitanInput({
                  writer,
                  input: id,
                  error: 'The agent refused this input',
                  at,
                })
                applyDecision({
                  writer,
                  decision: titanEvent({
                    state: writer.state,
                    cardId: TITAN_CARD,
                    meta: {
                      actor: 'web',
                      at,
                    },
                    change: {
                      type: 'titan.input',
                      data: {
                        message: id,
                        state: 'retrying',
                      },
                    },
                  }),
                })
              }

              recordCompaction({
                writer,
                card: TITAN_CARD,
                at,
                change: {
                  kind: 'held',
                  input: {
                    id,
                    text,
                    actor: 'web',
                    route: 'titan',
                    accepted: true,
                    at,
                  },
                },
              })
            },
          })
        }
      },
    })
    await until({
      what: 'both compaction inputs to drain',
      check: () => compactionInputs({ titanId: titan.id })?.length === 0,
    })

    for (const text of texts) {
      await until({
        what: 'the drained input to be confirmed',
        check: async () => (await chatEntry({
          titan,
          text,
        }))?.receipt === 'delivered',
      })
      const delivered = othrys.claude.sessions.flatMap(session => session.received)
        .filter(input => input.endsWith(text))
      expect(delivered).toHaveLength(1)
    }
  },
)

test(
  'held and refused owner messages stay visible without taking the active turn folds or timing',
  () => {
    const at = ({ second }: { second: number }) => `2026-01-01T00:00:0${second}.000Z`
    const messages = [
      {
        id: 'active',
        text: 'active request',
        at: at({ second: 1 }),
      },
      {
        id: 'held',
        text: 'held request',
        at: at({ second: 3 }),
      },
      {
        id: 'refused',
        text: 'refused request',
        at: at({ second: 4 }),
        failure: 'The agent refused the interrupt',
      },
    ].map(message => ({
      ...message,
      action: 'send' as const,
      actor: 'web',
      titan: 'titan',
    }))
    const before = {
      id: 'before',
      kind: 'tool' as const,
      role: 'assistant',
      text: 'earlier work',
      at: at({ second: 2 }),
    }
    const after = {
      id: 'after',
      kind: 'tool' as const,
      role: 'assistant',
      text: 'later work',
      at: at({ second: 4 }),
    }
    const reply = {
      id: 'reply',
      kind: 'message' as const,
      role: 'assistant',
      text: 'finished active request',
      final: true,
      at: at({ second: 5 }),
    }
    const conversation = titanConversation({
      messages,
      transcript: [
        before,
        after,
        reply,
      ],
      held: new Set(['held']),
      actions: [],
      working: false,
      tools: true,
      thinking: false,
    })
    expect(conversation.entries.map(entry => entry.id)).toEqual([
      'active',
      'held',
      'refused',
      'reply',
    ])
    expect(conversation.folds.get('reply')?.notes).toEqual([
      before,
      after,
    ])
    expect(conversation.timings.get('reply')?.start).toBe(at({ second: 1 }))
  },
)

test(
  'a new Titan session checks startup memory again the same day',
  async () => {
    const id = 'startup-session-check'
    const memory = memoryPath({ file: `titans/${id}.md` })
    mkdirSync(
      dirname(memory),
      { recursive: true },
    )
    writeFileSync(
      memory,
      'x'.repeat(22_501),
    )
    const titan = await othrys.titan({ id })
    const reports = () => eventLog.readEvents({
      titanId: id,
      types: ['titan.message'],
    }).filter(event => event.actor === 'othrys' && event.type === 'titan.message'
      && event.data.text.includes('over the 7500 token budget')).length
    await until({
      what: 'the daily startup growth report',
      check: () => reports() === 1,
    })

    await titan.chat({ text: 'Start a session' })
    await until({
      what: 'the session-start growth report',
      check: () => reports() === 2,
    })
  },
)

test(
  'the live reply reaches an open page at once even while the chat log capture is slow',
  async () => {
    const titan = await othrys.titan()
    const received = createThreadReceiver()

    const shown = () => received.read({ card: TITAN_CARD })?.conversation?.entries
      .filter(entry => entry.role === 'assistant').map(entry => entry.text) ?? []

    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        received.receive({ message })
      },
    })

    onTestFinished(() => page.close())
    await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    const slow = Promise.withResolvers<void>()
    const capture = vi.spyOn(
      chatCapture,
      'captureCurrentChat',
    ).mockImplementation(() => slow.promise)
    onTestFinished(() => {
      slow.resolve()
      capture.mockRestore()
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'say hello',
      reply: 'Hello there.',
      partial: 'Hello',
      hold: true,
    })
    await titan.chat({ text: 'say hello' })
    await until({
      what: 'the page to show the words Titan has streamed while the capture waits',
      check: () => shown().some(text => text.startsWith('Hello')),
    })
    turn.release()
    await until({
      what: 'the page to show the whole reply while the capture waits',
      check: () => shown().includes('Hello there.'),
    })
  },
)

test(
  'a last line that is only NO_REPLY never reaches the page, not even while it streams, and the words before it and the word elsewhere stay',
  async () => {
    const titan = await othrys.titan()
    const received = createThreadReceiver()
    const seen = new Set<string>()

    const shown = () => received.read({ card: TITAN_CARD })?.conversation?.entries
      .filter(entry => entry.role === 'assistant').map(entry => entry.text.trim()) ?? []

    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        received.receive({ message })
        shown().forEach(text => seen.add(text))
      },
    })
    onTestFinished(() => page.close())
    await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    })

    const words = 'The invoices went out.'
    const sentence = 'I answer NO_REPLY when nothing needs you.'
    const code = 'The marker:\n\n```\nNO_REPLY\n```'

    const ask = async ({
      text,
      reply,
      partial,
      streamed,
    }: {
      text: string
      reply: string
      partial?: string
      streamed?: string
    }) => {
      const turn = othrys.claude.plan({
        titan: titan.id,
        text,
        reply,
        partial,
        hold: streamed !== undefined,
      })
      onTestFinished(() => turn.release())
      const session = await titan.chat({ text })

      if (streamed !== undefined) {
        await until({
          what: `the page to show the words streamed for "${text}"`,
          check: () => shown().includes(streamed),
        })
        turn.release()
      }

      await until({
        what: `Titan to answer "${text}"`,
        check: () => turnsEnded({
          titanId: titan.id,
          session,
        }),
      })
    }

    await ask({
      text: 'Anything new?',
      reply: 'NO_REPLY',
      partial: 'NO_',
    })
    await ask({
      text: 'And the invoices?',
      reply: `${words}\n\nNO_REPLY`,
      partial: `${words}\n\nNO_`,
      streamed: words,
    })
    await ask({
      text: 'When are you quiet?',
      reply: sentence,
    })
    await ask({
      text: 'Show me the marker',
      reply: code,
    })
    await until({
      what: 'the page to show the last answer',
      check: () => shown().includes(code),
    })

    const answers = [
      words,
      sentence,
      code,
    ]
    expect(shown()).toEqual(answers)
    expect([...seen].filter(text => !answers.some(answer => answer.startsWith(text)))).toEqual([])

    const { thread } = await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    }) as {
      thread: {
        conversation: {
          entries: {
            role: string
            text: string
          }[]
        }
      }
    }
    expect(thread.conversation.entries.filter(entry => entry.role === 'assistant')
      .map(entry => entry.text.trim())).toEqual(answers)
  },
)

test(
  'a chat log capture that fails after the page stopped waiting for it tells the page',
  async () => {
    const titan = await othrys.titan()
    const received = createThreadReceiver()
    let refreshFailed = false

    const shown = () => received.read({ card: TITAN_CARD })?.conversation?.entries
      .filter(entry => entry.role === 'assistant').map(entry => entry.text) ?? []

    const page = await openPage({
      port: othrys.port(),
      titanId: titan.id,
      receive: ({ message }) => {
        received.receive({ message })

        if (message.type === 'error' && message.code === 'THREAD_UNAVAILABLE') {
          refreshFailed = true
        }
      },
    })

    onTestFinished(() => page.close())
    await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    })
    const failing = Promise.withResolvers<void>()
    const stuck = Promise.withResolvers<void>()
    const capture = vi.spyOn(
      chatCapture,
      'captureCurrentChat',
    ).mockImplementationOnce(() => failing.promise)
      .mockImplementation(() => stuck.promise)
    onTestFinished(() => {
      stuck.resolve()
      capture.mockRestore()
    })
    const turn = othrys.claude.plan({
      titan: titan.id,
      text: 'say hello',
      reply: 'Hello there.',
      partial: 'Hello',
      hold: true,
    })
    onTestFinished(() => turn.release())
    await titan.chat({ text: 'say hello' })
    await until({
      what: 'the page to show the words Titan has streamed while the capture waits',
      check: () => shown().some(text => text.startsWith('Hello')),
    })
    expect(refreshFailed).toBe(false)
    failing.reject(new Error('The chat log could not be written'))
    await until({
      what: 'the page to hear that its refresh failed',
      check: () => refreshFailed,
    })
  },
)

const titanSessions = ({ titan }: { titan: Titan }) => othrys.claude.sessions
  .filter(session => session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan')

test(
  'a Titan turn that restarts keep cutting is resumed three times, then waits for the owner',
  async () => {
    const titan = await othrys.titan()
    const endless = othrys.claude.plan({
      titan: titan.id,
      text: 'Count without end',
      hold: true,
    })
    onTestFinished(() => endless.release())
    await titan.chat({ text: 'Count without end' })
    const resumes = () => titanSessions({ titan }).flatMap(session => session.received)
      .filter(text => text.includes('restart cut your last turn')).length

    for (const resumed of [
      1,
      2,
      3,
    ]) {
      const held = othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('restart cut your last turn'),
        hold: true,
      })
      onTestFinished(() => held.release())
      await othrys.restart({ restored: titan })
      await until({
        what: `resume ${resumed} to run`,
        check: () => resumes() === resumed
          && loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.sessionActivity === 'working',
      })
    }

    await othrys.restart({ restored: titan })
    const after = await titan.chat({ text: 'Stop counting' })
    await until({
      what: 'Titan to answer the owner',
      check: () => after.answered === after.received.length,
    })
    expect(resumes()).toBe(3)
  },
)

test(
  'a message to a Titan that cannot start shows as not sent, and once it starts again Titan and the owner hear of the outage',
  async () => {
    const titan = await othrys.titan()
    const blockedAgentFolder = join(
      titanDir({ titanId: titan.id }),
      'agent',
    )
    const removeFolder = () => rmSync(
      blockedAgentFolder,
      {
        recursive: true,
        force: true,
      },
    )
    removeFolder()
    writeFileSync(
      blockedAgentFolder,
      '',
    )
    const status = () => loadTitan({ titanId: titan.id }).state.titanStatus
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Write the release notes',
      ],
    })
    await until({
      what: 'the owner\'s message to show as not sent',
      check: () => loadTitan({ titanId: titan.id }).state.titanMessages
        ?.find(message => message.text === 'Write the release notes')?.failure,
    })
    expect(status()?.state).toBe('down')
    expect(titanSessions({ titan })).toEqual([])

    removeFolder()
    const session = await titan.chat({ text: 'Are you there' })
    await until({
      what: 'Titan to be up again',
      check: () => status()?.state === 'up',
    })
    const recap = await until({
      what: 'Titan to be told of the outage',
      check: () => session.received.find(text => text.includes('back after outage')),
    })
    expect(recap).toMatch(/did not arrive.*not sent[^]*Write the release notes/)
    expect(recap).not.toContain('The owner sent you nothing')
    const { messages } = await titan.owner({
      args: [
        'titan',
        'messages',
      ],
    })
    expect(messages.filter((message: { text: string }) => /^Titan is back after \d+ min\.$/.test(message.text))).toHaveLength(1)
  },
)

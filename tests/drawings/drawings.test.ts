// Runs for: apps/server/tasks, apps/server/cli/commands, apps/server/drawings, apps/server/chat, apps/web/src/drawings, apps/web/src/chat
// Holds: a page shown again becomes the next version of a drawing and every version keeps its address, an address opens one version and never holds the token, one press on a task in Titan's message opens it with its drawing on a computer and a phone while the drawing is news, notes on a drawing go with one Send and wake its worker, a drawing cannot reach Othrys, comments name the steps to each state of the page once, a choice tag from before choices were comments stays readable, pages are stored compressed and legacy pages still open, finished-card cleanup keeps only the newest verified version and refuses when it is missing or corrupt, and the project's drawings are listed by title, description and card.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { flushLogs } from '#diagnostics/diagnostics.ts'
import { logFiles } from '#diagnostics/log-files.ts'
import { gunzipSync } from 'node:zlib'
import { drawingFile } from '#drawings/files.ts'
import { createProject } from '../setup/projects.ts'
import { editSettings } from '../setup/settings-file.ts'
import { readSettings } from '#settings/store.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { drawingPageFiles } from '../setup/drawing-page.ts'
import { localToken } from '#app/server-state.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { nativeHome } from '#store/native-home.ts'
import type { NativeFact } from '#store/native-state.ts'
import { EventIndex } from '#store/event-index.ts'
import type { TitanState } from '#store/model.ts'
import { savedNotes } from '#chat/saved-notes.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { taskFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/storage.ts'
import { sentComments } from '#chat/comment-message.ts'
import { taskStateLines } from '#titan/digest.ts'
import { commentReply } from '#web-chat/chat.ts'
import { draftView } from '#web-chat/draft.ts'
import { draftComment } from '#chat/drafts/model.ts'
import { MOST_STEPS, type Step } from '#drawings/steps.ts'
import { useFakeClock } from '../setup/clock.ts'
import { forgetQuota } from '../setup/quota.ts'
import { appendRecords, appendToolCalls } from '../setup/transcripts.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { CLI, startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const pageIn = ({ folder }: { folder: string }) => {
  const path = join(
    mkdtempSync(join(
      tmpdir(),
      'pages-',
    )),
    folder,
  )
  mkdirSync(path)
  const page = join(
    path,
    'index.html',
  )

  return {
    page,
    draw: ({ body }: { body: string }) => writeFileSync(
      page,
      `<!doctype html><title>Limits of an account</title>${body}`,
    ),
  }
}

test(
  'a page shown again becomes the next version of the drawing, and every version keeps opening at its own address',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'limits' })
    const { id } = await titan.task({ key: 'limits' })
    const {
      page,
      draw,
    } = pageIn({ folder: 'limits' })
    const show = () => titan.as({ session: worker }).run({
      args: [
        'drawing',
        '--page',
        page,
      ],
    })

    draw({ body: '<h1>A or B</h1>' })
    const first = await show()
    expect(first).toMatchObject({
      task: id,
      drawing: 'Limits of an account',
      version: 1,
    })
    expect(first.notices ?? []).toEqual([])
    expect((await show()).version).toBe(1)

    draw({ body: '<h1>B</h1>' })
    const second = await show()
    expect(second.version).toBe(2)
    expect(await (await fetch(first.address)).text()).toContain('A or B')
    expect(await (await fetch(second.address)).text()).toContain('<h1>B</h1>')

    const stateFile = join(
      taskFiles({
        home: othrysHome(),
        titan: titan.id,
        task: id,
      }),
      'state.md',
    )
    await until({
      what: 'state.md to name the drawing',
      check: () => readFileSync(
        stateFile,
        'utf8',
      ).includes('drawing: Limits of an account, version 2'),
    })
  },
)

test(
  'the Oracle still finds a task after its page was shown again',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'shown-twice' })
    const { id } = await titan.task({ key: 'shown-twice' })
    const {
      page: file,
      draw,
    } = pageIn({ folder: 'shown-twice' })

    for (const body of [
      '<h1>A or B</h1>',
      '<h1>B</h1>',
    ]) {
      draw({ body })
      await titan.as({ session: worker }).run({
        args: [
          'drawing',
          '--page',
          file,
        ],
      })
    }

    const page = await titan.page()
    onTestFinished(() => page.close())
    expect(await page.send({
      name: 'oracle',
      args: ['shown-twice'],
    })).toMatchObject({
      type: 'receipt',
      hits: [{ card: id }],
    })
  },
)

test(
  'an address opens one version, locked in, and tells the page nothing that opens Othrys',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'locked' })
    const {
      page,
      draw,
    } = pageIn({ folder: 'locked' })
    const show = () => titan.owner({
      args: [
        'drawing',
        '--task',
        'locked',
        '--page',
        page,
      ],
    })
    draw({ body: 'one' })
    const first = new URL((await show()).address)
    draw({ body: 'two' })
    const second = new URL((await show()).address)

    const opened = await fetch(first)
    const policy = opened.headers.get('content-security-policy')
    expect(opened.status).toBe(200)
    expect(policy).toMatch(/^sandbox [^;]*allow-scripts/)
    expect(policy).not.toContain('allow-same-origin')
    expect(policy).not.toContain('allow-top-navigation')
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toContain('connect-src')
    expect(policy).toContain("form-action 'none'")
    expect(first.href).not.toContain(localToken())

    const borrowed = new URL(second)
    borrowed.search = first.search
    expect((await fetch(borrowed)).status).toBe(401)
    expect((await fetch(new URL(
      second.pathname,
      second,
    ))).status).toBe(401)
  },
)

test(
  'a worker hears what the page would load from outside, and why a page cannot be shown',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'gaps' })
    const {
      page,
      draw,
    } = pageIn({ folder: 'gaps' })
    const show = ({ file }: { file: string }) => [
      'drawing',
      '--task',
      'gaps',
      '--page',
      file,
    ]
    draw({
      body: `<style>body { background: url(https://cdn.example.com/paper.png) }</style>
      <script src="https://cdn.example.com/chart.js"></script>
      <script>const row = '<img src="https://cdn.example.com/only-text.png">', drawn = 'panda.png'</script>
      <img src="missing.png"><img src="odd%00name.png"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
      <a href="https://example.com/read">Read more</a>`,
    })
    writeFileSync(
      join(
        dirname(page),
        'panda.png',
      ),
      '',
    )
    const shown = await titan.owner({ args: show({ file: page }) })
    expect(shown.version).toBe(1)
    expect([...shown.missing].sort()).toEqual([
      'https://cdn.example.com/chart.js',
      'https://cdn.example.com/paper.png',
      'missing.png',
      'odd%00name.png',
      'panda.png',
    ])

    const nowhere = `${page}.gone`
    expect((await titan.ownerRefused({ args: show({ file: nowhere }) })).error).toContain(`File not found: ${nowhere}`)
  },
)

const AWKWARD_TITLE = 'Limits "of"\nan account, version 9'
const AWKWARD_SELECTOR = '#b`c > [title="x\\\\y"]'

async function drawnTask({
  key,
  title = 'Limits of an account',
  selector = '#b',
}: {
  key: string
  title?: string
  selector?: string
}) {
  const titan = await othrys.titan()
  const { worker } = await titan.startTask({ key })
  const {
    page,
    draw,
  } = pageIn({ folder: key })
  draw({ body: 'A or B' })
  await titan.owner({
    args: [
      'drawing',
      '--task',
      key,
      '--page',
      page,
    ],
  })
  const text = commentReply({
    draft: '',
    comments: [
      {
        id: 'first',
        messageId: `drawing:${key}:1`,
        block: 0,
        offset: 0,
        quote: 'B',
        text: 'This one',
        drawing: {
          name: key,
          title,
          version: 1,
          selector,
        },
      },
    ],
  })
  const comment = () => titan.owner({
    args: [
      'task',
      'send',
      key,
      '--text',
      text,
      '--harness',
      'claude',
    ],
  })
  const laterSessionHearsIt = () => until({
    what: 'a new session of the task to receive the comment',
    check: () => othrys.claude.sessions.some(session => session.cwd === worker.cwd
      && session !== worker
      && session.received.some(received => received.includes('This one') && received.includes(JSON.stringify(selector)))),
  })

  return {
    text,
    titan,
    worker,
    comment,
    laterSessionHearsIt,
  }
}

test(
  'comments on a drawing wake the task’s worker, also after Othrys was started again and its session is closed',
  async () => {
    const {
      comment,
      laterSessionHearsIt,
    } = await drawnTask({ key: 'asleep' })
    await othrys.restart()
    await comment()
    await laterSessionHearsIt()
  },
)

test(
  'comments on a drawing wait on the card while the worker’s account is out, and reach the worker once it has room again',
  async () => {
    const clock = useFakeClock({
      now: '2026-12-24T01:00:00Z',
      dateOnly: true,
    })
    const {
      titan,
      worker,
      comment,
      laterSessionHearsIt,
    } = await drawnTask({ key: 'empty' })
    onTestFinished(forgetQuota)
    const refused = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Comments on your drawing'),
      hold: true,
      quota: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-24T01:00:05Z') / 1000,
      },
    })
    onTestFinished(() => refused.stop())
    await comment()
    const { id } = await titan.task({ key: 'empty' })
    await until({
      what: 'the refused comment to wait on the card',
      check: () => {
        const reply = loadTitan({ titanId: titan.id }).state.cards[id]?.replies?.at(-1)

        return worker.closed && reply?.state === 'queued' && reply.text?.includes('This one')
      },
    })
    clock.set({ at: '2026-12-24T01:01:00Z' })
    await laterSessionHearsIt()
  },
)

test(
  'a title and a place with quotes, backticks and line breaks reach the worker and Titan as they are',
  async () => {
    const {
      text,
      titan,
      comment,
      laterSessionHearsIt,
    } = await drawnTask({
      key: 'awkward',
      title: AWKWARD_TITLE,
      selector: AWKWARD_SELECTOR,
    })
    expect(sentComments({ text })?.comments).toEqual([
      expect.objectContaining({
        words: 'This one',
        drawing: expect.objectContaining({
          title: AWKWARD_TITLE,
          version: 1,
          selector: AWKWARD_SELECTOR,
        }),
      }),
    ])
    await othrys.restart()
    await comment()
    await laterSessionHearsIt()
    const { state } = loadTitan({ titanId: titan.id })
    const { id } = await titan.task({ key: 'awkward' })
    expect(taskStateLines({
      state,
      card: state.cards[id]!,
    })).toContain('owner: on "B" in the drawing Limits "of" an account, version 9, version 1: This one')
  },
)

test(
  'a worker learns at its start that it can show a drawing, and the command it reads works as written',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'told' })
    const [
      , hint,
    ] = /`othrys (drawing --page) <file\.html>`/.exec(worker.received[0] ?? '') ?? []
    expect(hint).toBeDefined()
    const {
      page,
      draw,
    } = pageIn({ folder: 'told' })
    draw({ body: 'Seen' })
    const shown = await titan.as({ session: worker }).run({
      args: [
        ...hint!.split(' '),
        page,
      ],
    })
    expect(shown.version).toBe(1)
  },
)

test(
  'packing needs no outside tool and confines every asset, including symlinks, to the page folder',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'packed-assets' })
    const { page } = drawingPageFiles()
    const shown = await titan.owner({
      args: [
        'drawing',
        '--task',
        'packed-assets',
        '--page',
        page,
      ],
    })
    expect([...shown.missing].sort()).toEqual([
      '../private.css',
      './absent.mjs',
      'https://example.test/remote.mjs',
      'https://example.test/style.css?a=1&b=2',
      'missing.png',
      'outside.css',
      'root-only.png',
    ])
    const html = await (await fetch(shown.address)).text()
    expect(html).not.toContain('PRIVATE_FILE_MUST_NOT_BE_READ')
    expect(html).toMatch(/data:font\/ttf;name=[a-f0-9]+;base64,/)
    expect(html).toMatch(/data:audio\/wav;name=[a-f0-9]+;base64,/)
  },
)

test(
  'sent notes keep their IDs and source names and ask for no link in the answer',
  () => {
    const notes = Array.from(
      { length: 5 },
      (
        _,
        index,
      ) => ({
        id: `ad8e18f6-4210-4f78-b472-ff62a401a00${index}`,
        messageId: `source-${index}`,
        reference: `session:source-${index}`,
        at: index === 4 ? '2026-12-28T00:00:00Z' : undefined,
        block: 0,
        offset: 0,
        quote: `Price ${index}`,
        text: `Owner note ${index}`,
        ...(index < 3 ? {
          drawing: {
            name: index === 0 ? 'first-prices' : 'second-prices',
            title: 'Prices',
            version: 2,
            selector: `#price-${index}`,
          },
        } : {}),
      }),
    )
    const text = commentReply({
      draft: '',
      comments: notes,
    })

    for (const note of notes) {
      const metadata = text.split('\n').filter(line => line.startsWith('Note reference: '))
        .map(line => JSON.parse(line.slice('Note reference: '.length)))
      expect(metadata).toContainEqual({
        id: note.id,
        ...(note.drawing ? { name: note.drawing.name } : {}),
        block: note.block,
        offset: note.offset,
      })
      expect(sentComments({ text })?.comments).toContainEqual(expect.objectContaining({
        id: note.id,
        quote: note.quote,
        words: note.text,
        ...(note.drawing ? { drawing: expect.objectContaining({ name: note.drawing.name }) } : {
          source: {
            messageId: note.at ?? note.messageId,
            reference: note.reference,
            at: note.at,
            block: note.block,
            offset: note.offset,
          },
        }),
      }))
    }

    const first = notes[0]!
    const legacy = text.replace(
      JSON.stringify({
        id: first.id,
        name: first.drawing?.name,
        block: first.block,
        offset: first.offset,
      }),
      JSON.stringify({
        id: first.id,
        name: first.drawing?.name,
        source: {
          messageId: first.messageId,
          reference: first.reference,
          block: first.block,
          offset: first.offset,
        },
      }),
    )
    const legacyComments = sentComments({ text: legacy })?.comments ?? []
    const legacyNote = legacyComments.find(comment => comment.id === first.id)
    expect(legacyNote?.source).toEqual({
      messageId: first.messageId,
      reference: first.reference,
      block: first.block,
      offset: first.offset,
    })

    expect(text).not.toContain('othrys-note:')
    expect(text).not.toContain('below its note link')
  },
)

test(
  'a related version keeps valid note references through restart and still publishes when an ID is wrong',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'note-context' })
    const { id } = await titan.task({ key: 'note-context' })
    const {
      page: file,
      draw,
    } = pageIn({ folder: 'note-context' })
    const show = ({ after }: { after?: string } = {}) => titan.as({ session: worker }).run({
      args: [
        'drawing',
        '--page',
        file,
        ...(after ? [
          '--after-notes',
          after,
        ] : []),
      ],
    })
    draw({ body: '<button id="monthly">$12</button>' })
    await show()
    const noteId = '6fe3e726-56cc-4617-a601-120bff9cefed'
    const unknown = '356cd85b-e6ee-4e09-8912-6db9fabab568'
    const wrongDrawing = '2110c65c-3bf0-4920-98ad-41c98e29af12'
    const wrongChat = '460ac2b3-e8af-4008-ae92-6e62979a4306'
    const words = 'Private owner note: show the monthly price beside its plan.'
    const text = commentReply({
      draft: '',
      comments: [
        {
          id: noteId,
          messageId: 'drawing:note-context:1',
          block: 0,
          offset: 0,
          quote: '$12',
          text: words,
          drawing: {
            name: 'note-context',
            title: 'Limits of an account',
            version: 1,
            selector: '#monthly',
          },
        },
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--text',
        text,
      ],
    })
    const elsewhere = commentReply({
      draft: '',
      comments: [
        {
          id: wrongDrawing,
          messageId: 'drawing:elsewhere:1',
          block: 0,
          offset: 0,
          quote: '$12',
          text: 'A different page with the same title.',
          drawing: {
            name: 'elsewhere',
            title: 'Limits of an account',
            version: 1,
            selector: '#other-price',
          },
        },
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--text',
        elsewhere,
      ],
    })
    await titan.owner({
      args: [
        'send',
        '--text',
        text.replaceAll(
          noteId,
          wrongChat,
        ),
      ],
    })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => busy.release())
    await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--text',
        'Keep preparing the price view',
        '--harness',
        'claude',
      ],
    })
    await until({
      what: 'the worker to hold its next turn',
      check: () => worker.received.some(input => input.includes('Keep preparing the price view')),
    })
    const queued = await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--queue',
        '--text',
        'Discard this draft',
        '--harness',
        'claude',
      ],
    })
    await titan.owner({
      args: [
        'task',
        'queued',
        id,
        queued.reply,
        '--remove',
      ],
    })
    busy.release()
    draw({ body: '<h1>Monthly price beside the plan</h1>' })
    const shown = await show({ after: `${noteId},${unknown},${wrongDrawing},${wrongChat}` })
    expect(shown.version).toBe(2)
    expect(shown.ignoredNotes).toEqual([
      unknown,
      wrongDrawing,
      wrongChat,
    ])
    expect(shown.afterNotes).toEqual([noteId])
    const html = await (await fetch(shown.address)).text()
    expect(html).toContain(noteId)
    expect(html).not.toContain(words)
    await othrys.restart()
    const page = await titan.page()
    onTestFinished(() => page.close())
    const context = await page.send({
      name: 'drawings',
      args: [
        'context',
        id,
        'note-context',
        '2',
      ],
    })
    expect(context).toMatchObject({
      notes: [
        {
          id: noteId,
          quote: '$12',
          words,
          drawing: {
            name: 'note-context',
            version: 1,
          },
        },
      ],
    })
  },
)

test(
  'Titan notes resolve across message chunks and folded progress without borrowing another chat’s notes',
  async () => {
    const titan = await othrys.titan()
    const note = '63db8c5d-c160-4beb-9215-bce1faee8195'
    const quote = 'The price and renewal conditions for this plan. '.repeat(30).trim()
    const skill = `[@price-layout](othrys-skill:${encodeURIComponent(JSON.stringify({ name: 'price-layout' }))})`
    const words = `Keep these conditions visible. ${skill}`
    const envelope = commentReply({
      draft: '',
      comments: [
        {
          id: note,
          messageId: 'saved-chat-answer',
          block: 0,
          offset: 0,
          quote,
          text: words,
        },
      ],
    })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => busy.release())
    const session = await titan.chat({ text: 'Prepare the plan conditions' })
    const queued = await titan.owner({
      args: [
        'send',
        '--queue',
        '--text',
        envelope.replace(
          'Keep these conditions visible.',
          'Superseded condition words.',
        ),
      ],
    })
    await titan.owner({
      args: [
        'titan',
        'queue',
        queued.message,
        '--text',
        envelope,
      ],
    })
    busy.release()
    await until({
      what: 'Titan to receive the revised queued note',
      check: () => session.received.some(input => input.includes('Keep these conditions visible.')),
    })
    const reference = `[Fallback words](othrys-note:${note})`
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: `${'A'.repeat(980)}\n\n${reference}\nThe conditions now stay visible.`,
        },
      ],
    })
    await appendToolCalls({
      session,
      tools: 1,
    })
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: 'The change is ready.',
        },
      ],
    })
    const page = await titan.page()
    onTestFinished(() => page.close())
    const read = await page.send({
      name: 'thread',
      args: ['$titan'],
    }) as unknown as { thread: ThreadPage }
    expect(read.thread.notes).toEqual({
      [note]: expect.objectContaining({
        id: note,
        quote,
        words,
      }),
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Other conversation',
        '--key',
        'other-conversation',
        '--brief',
        'Another conversation',
      ],
    })
    const { id } = await titan.task({ key: 'other-conversation' })
    await titan.owner({
      args: [
        'send',
        '--task',
        id,
        '--to-owner',
        '--text',
        reference,
      ],
    })
    const other = await page.send({
      name: 'thread',
      args: [id],
    }) as unknown as { thread: ThreadPage }
    expect(other.thread.notes).toEqual({})
  },
)

test.for([
  { change: 'edit' },
  { change: 'remove and resend' },
])(
  '$change: a queued drawing note resolves its current owner words and does not resurrect a removed draft',
  async ({ change }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'queued-notes' })
    const { id } = await titan.task({ key: 'queued-notes' })
    const {
      page: file,
      draw,
    } = pageIn({ folder: 'queued-notes' })
    draw({ body: '<button id="monthly">$12</button>' })
    const note = '77a685a0-ae9f-4e58-9465-94c4c8ea02b8'
    const show = () => titan.as({ session: worker }).run({
      args: [
        'drawing',
        '--page',
        file,
        '--after-notes',
        note,
      ],
    })
    await titan.as({ session: worker }).run({
      args: [
        'drawing',
        '--page',
        file,
      ],
    })
    const envelope = ({ words }: { words: string }) => commentReply({
      draft: '',
      comments: [
        {
          id: note,
          messageId: 'drawing:queued-notes:1',
          block: 0,
          offset: 0,
          quote: '$12',
          text: words,
          drawing: {
            name: 'queued-notes',
            title: 'Limits of an account',
            version: 1,
            selector: '#monthly',
          },
        },
      ],
    })
    const busy = othrys.claude.plan({
      titan: titan.id,
      hold: true,
    })
    onTestFinished(() => busy.release())
    await titan.owner({
      args: [
        'task',
        'send',
        id,
        '--harness',
        'claude',
        '--text',
        'Prepare the price view',
      ],
    })
    await until({
      what: 'worker to hold its turn',
      check: () => worker.received.some(input => input.includes('Prepare the price view')),
    })
    const queue = ({ words }: { words: string }) => titan.owner({
      args: [
        'task',
        'send',
        id,
        '--harness',
        'claude',
        '--queue',
        '--text',
        envelope({ words }),
      ],
    })
    const original = await queue({ words: 'Superseded owner draft.' })
    const revised = 'Put the monthly price beside its plan.'

    if (change === 'edit') {
      await titan.owner({
        args: [
          'task',
          'queued',
          id,
          original.reply,
          '--text',
          envelope({ words: revised }),
        ],
      })
    } else {
      await titan.owner({
        args: [
          'task',
          'queued',
          id,
          original.reply,
          '--remove',
        ],
      })
      const omitted = await show()
      expect(omitted.ignoredNotes).toEqual([note])
      expect(omitted.afterNotes).toEqual([])
      await queue({ words: revised })
    }

    busy.release()
    await until({
      what: 'worker to receive revised note',
      check: () => worker.received.some(input => input.includes(revised)),
    })
    const shown = await show()
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: `[Fallback](othrys-note:${note})\nThe price is beside its plan now.`,
        },
      ],
    })
    await othrys.restart()
    const page = await titan.page()
    onTestFinished(() => page.close())
    const context = await page.send({
      name: 'drawings',
      args: [
        'context',
        id,
        'queued-notes',
        String(shown.version),
      ],
    })
    expect(context).toMatchObject({
      notes: [
        expect.objectContaining({
          id: note,
          quote: '$12',
          words: revised,
        }),
      ],
    })
    const read = await page.send({
      name: 'thread',
      args: [id],
    }) as unknown as { thread: ThreadPage }
    expect(read.thread.notes?.[note]).toMatchObject({
      quote: '$12',
      words: revised,
    })
  },
)

test(
  'a large note history reads only new events across refreshed states and resolves current source words',
  async () => {
    const titan = await othrys.titan()
    const home = nativeHome()
    const count = 12_000
    const idAt = ({ index }: { index: number }) => `00000000-0000-4000-8000-${String(index).padStart(
      12,
      '0',
    )}`
    const facts = Array.from(
      { length: count },
      (
        _,
        index,
      ): NativeFact => {
        const id = `owner-note-${index}`
        const text = commentReply({
          draft: '',
          comments: [
            {
              id: idAt({ index }),
              messageId: `answer-${index}`,
              block: 0,
              offset: 0,
              quote: `Plan ${index}`,
              text: `Keep condition ${index} visible.`,
            },
          ],
        })
        home.position({
          titan: titan.id,
          scope: TITAN_CARD,
          id,
        })

        return {
          id,
          at: new Date(Date.parse('2099-01-01T00:00:00Z') + index * 1000).toISOString(),
          by: 'owner',
          t: 'say',
          event: {
            v: 1,
            titanId: titan.id,
            actor: 'cli',
            cardId: TITAN_CARD,
            type: 'titan.message',
            data: {
              text,
              action: 'send',
              titan: titan.id,
              received: '2099-01-01T00:00:00Z',
            },
          },
        }
      },
    )
    const messages = facts.map(fact => {
      if (fact.event?.type !== 'titan.message') {
        throw new Error('The note history needs owner messages')
      }

      return {
        ...fact.event.data,
        id: fact.id,
        at: fact.at,
        actor: fact.event.actor,
      }
    })
    facts.at(-1)!.change = [
      {
        path: [
          'fields',
          'titanMessages',
        ],
        value: messages,
      },
    ]
    await home.files.changeTitan({
      titan: titan.id,
      decide: () => facts,
    })
    home.reload({ titan: titan.id })
    const state = loadTitan({ titanId: titan.id }).state
    expect(state.titanMessages).toHaveLength(count)
    const note = idAt({ index: count - 1 })
    const read = ({
      current = state,
      ids = [note],
    }: {
      current?: TitanState
      ids?: string[]
    } = {}) => savedNotes({
      titanId: titan.id,
      card: TITAN_CARD,
      state: current,
      ids,
    })
    const measurementNow = performance.now.bind(performance)
    const coldStart = measurementNow()
    expect(read()).toHaveLength(1)
    const coldMs = measurementNow() - coldStart
    const selected = vi.spyOn(
      EventIndex.prototype,
      'select',
    )
    onTestFinished(() => selected.mockRestore())
    const refreshMs: number[] = []

    for (let refresh = 0; refresh < 20; refresh++) {
      const started = measurementNow()
      expect(read({ current: { ...state } })[0]?.words).toBe(`Keep condition ${count - 1} visible.`)
      refreshMs.push(measurementNow() - started)
    }

    const rowsRead = () => selected.mock.results.flatMap(result => result.type === 'return' ? result.value : []).length
    console.log(JSON.stringify({
      measurement: 'saved-note-history',
      messages: count,
      coldMs,
      refreshMedianMs: [...refreshMs].sort((
        a,
        b,
      ) => a - b)[Math.floor(refreshMs.length / 2)],
      refreshRows: rowsRead(),
    }))
    expect(rowsRead()).toBe(0)
    selected.mockClear()
    const edited = {
      ...state,
      titanMessages: state.titanMessages!.map(message => message.id === `owner-note-${count - 1}`
        ? {
          ...message,
          text: message.text.replace(
            `Keep condition ${count - 1} visible.`,
            'Revised owner words.',
          ),
        }
        : message),
    }
    expect(read({ current: edited })[0]?.words).toBe('Revised owner words.')
    const removed = {
      ...edited,
      titanMessages: edited.titanMessages.map(message => message.id === `owner-note-${count - 1}`
        ? {
          ...message,
          removed: true,
        }
        : message),
    }
    expect(read({ current: removed })).toEqual([])
    expect(rowsRead()).toBe(0)
    const next = {
      ...facts[0]!,
      id: 'next-owner-note',
      at: '2099-01-02T00:00:00Z',
      event: {
        ...facts[0]!.event!,
        data: {
          text: commentReply({
            draft: '',
            comments: [
              {
                id: idAt({ index: count }),
                messageId: 'new-answer',
                block: 0,
                offset: 0,
                quote: 'New plan',
                text: 'New owner note.',
              },
            ],
          }),
          action: 'send',
          titan: titan.id,
          received: '2099-01-02T00:00:00Z',
        },
      },
    } as NativeFact

    if (next.event?.type !== 'titan.message') {
      throw new Error('The next note needs an owner message')
    }

    next.change = [
      {
        path: [
          'fields',
          'titanMessages',
        ],
        value: [
          ...messages,
          {
            ...next.event.data,
            id: next.id,
            at: next.at,
            actor: next.event.actor,
          },
        ],
      },
    ]
    home.position({
      titan: titan.id,
      scope: TITAN_CARD,
      id: next.id,
    })
    await home.files.changeTitan({
      titan: titan.id,
      decide: () => [next],
    })
    home.reload({ titan: titan.id })
    selected.mockClear()
    expect(read({
      current: loadTitan({ titanId: titan.id }).state,
      ids: [idAt({ index: count })],
    })[0]?.words).toBe('New owner note.')
    expect(rowsRead()).toBe(1)
  },
)

test(
  'drawing choices are atomic text references with readable, separately encoded provenance',
  () => {
    const text = 'Before [@Monthly plan · Price card · v2](othrys-choice:task-known/price-card/2/billing%2Fperiod) after'
    const view = draftView({ text })
    expect(view.chips).toMatchObject([
      {
        kind: 'choice',
        name: 'Monthly plan · Price card · v2',
        value: 'task-known/price-card/2/billing%2Fperiod',
      },
    ])
    expect(view.display).toBe('Before \uFFFC after')

    for (const source of [
      'task/name/0/key',
      'task/name/1.5/key',
      'task/name/2/%broken',
      'task/name/2',
      'task//2/key',
    ]) {
      expect(draftView({ text: `[@Plain label](othrys-choice:${source})` }).chips).toEqual([])
    }
  },
)

test(
  'comments on one state of a page name its steps once, and each reads back with the steps to its own place',
  () => {
    const sheet: Step[] = [
      '#new',
      [
        '#name',
        'Daily "report"\n- 9: "forged"',
      ],
    ]
    const places = [
      {
        selector: '#title',
        steps: [],
      },
      {
        selector: '#save',
        steps: sheet,
        inside: 'dialog “New\u2028schedule” › button',
      },
      {
        selector: '#cancel',
        steps: sheet,
      },
      { selector: '#footer' },
    ]
    const text = commentReply({
      draft: '',
      comments: places.map((
        place,
        index,
      ) => ({
        id: `note-${index}`,
        messageId: 'drawing:schedules:1',
        block: 0,
        offset: index,
        quote: place.selector,
        text: 'Words',
        drawing: {
          name: 'schedules',
          title: 'Schedules',
          version: 1,
          ...place,
        },
      })),
    })
    expect(text.split('After pressing or filling in')).toHaveLength(3)
    expect(sentComments({ text })?.comments.map(({ drawing }) => [
      drawing?.selector,
      drawing?.steps,
    ])).toEqual([
      [
        '#title',
        [],
      ],
      [
        '#save',
        sheet,
      ],
      [
        '#cancel',
        sheet,
      ],
      [
        '#footer',
        [],
      ],
    ])

    const damaged = text.replace(
      '["#new",',
      '["#new"',
    )
    expect(sentComments({ text: damaged })?.comments[1]?.drawing?.selector).toBe('#save')
  },
)

test(
  'a saved comment is refused when the steps to its place are not steps',
  () => {
    const saved = ({ steps }: { steps: unknown }) => draftComment({
      value: {
        id: 'note',
        messageId: 'drawing:schedules:1',
        block: 0,
        offset: 0,
        quote: 'Save',
        text: 'Bigger',
        drawing: {
          name: 'schedules',
          title: 'Schedules',
          version: 1,
          selector: '#save',
          steps,
        },
      },
    })
    expect(saved({
      steps: [
        '#new',
        [
          '#name',
          'Daily',
        ],
      ],
    })).toBeDefined()

    for (const steps of [
      '#new',
      [7],
      [['#name']],
      Array(MOST_STEPS + 1).fill('#new'),
    ]) {
      expect(saved({ steps })).toBeUndefined()
    }
  },
)

test(
  'finished cards keep only their newest compressed drawing, and the project catalog needs no HTML',
  async () => {
    const titan = await othrys.titan()
    const project = await createProject({
      titan,
      landing: 'branch',
    })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'catalog',
        '--title',
        'Catalog card',
        '--project',
        project,
      ],
    })
    const { id } = await titan.task({ key: 'catalog' })
    const {
      page,
      draw,
    } = pageIn({ folder: 'catalog' })
    const show = () => titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        page,
        '--description',
        'Comparison of account limits',
      ],
    })
    draw({ body: '<h1>First</h1>' })
    const first = await show()
    draw({ body: '<h1>Latest</h1>' })
    await show()
    draw({ body: '<h1>First</h1>' })
    await show()
    draw({ body: '<h1>Latest</h1>' })
    const second = await show()
    const card = loadTitan({ titanId: titan.id }).state.cards[id]!
    const latest = card.drawings![0]!.versions.at(-1)!
    const place = {
      titan: titan.id,
      task: id,
      name: 'catalog',
      digest: latest.digest,
    }
    const file = drawingFile({
      home: othrysHome(),
      place,
    })
    expect(existsSync(file)).toBe(false)
    expect(gunzipSync(readFileSync(`${file}.gz`)).toString()).toContain('<h1>Latest</h1>')
    expect((await fetch(first.address)).status).toBe(200)
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    await until({
      what: 'zero cleanup delay',
      check: () => readSettings().settings.doneAfterHours === 0,
    })
    await titan.owner({
      args: [
        'outcome',
        id,
        'done',
      ],
    })
    await until({
      what: 'only the newest drawing version',
      check: () => {
        const drawings = loadTitan({ titanId: titan.id }).state.cards[id]?.drawings

        return drawings?.[0]?.versions.length === 1
      },
    })
    expect(readdirSync(dirname(file))).toEqual([`${latest.digest}.html.gz`])
    expect((await fetch(first.address)).status).toBe(404)
    expect(await (await fetch(second.address)).text()).toContain('<h1>Latest</h1>')
    const catalog = await titan.owner({
      args: [
        'drawings',
        '--project',
        project,
      ],
    })
    expect(catalog.drawings).toEqual([
      expect.objectContaining({
        title: 'Limits of an account',
        description: 'Comparison of account limits',
        card: id,
      }),
    ])
    expect((await titan.owner({
      args: [
        'drawings',
        '--actor',
        `worker:${id}`,
      ],
    })).drawings).toEqual(catalog.drawings)
    const terminal = ({ cwd }: { cwd: string }) => promisify(execFile)(
      process.execPath,
      [
        CLI,
        'drawings',
        '--titan',
        titan.id,
        '--json',
      ],
      {
        cwd,
        env: process.env,
      },
    )
    expect(JSON.parse((await terminal({ cwd: project })).stdout).drawings).toEqual(catalog.drawings)
    await expect(terminal({ cwd: tmpdir() })).rejects.toMatchObject({ stderr: expect.stringContaining('no matching project') })
    expect((await titan.ownerRefused({
      args: [
        'drawings',
        '--project',
        'unknown',
      ],
    })).error).toContain('no matching project')
    const otherProject = await createProject({
      titan,
      landing: 'branch',
      name: 'other',
    })
    expect((await titan.owner({
      args: [
        'drawings',
        '--project',
        otherProject,
      ],
    })).drawings).toEqual([])
    unlinkSync(`${file}.gz`)
    expect((await titan.owner({
      args: [
        'drawings',
        '--project',
        project,
      ],
    })).drawings).toEqual(catalog.drawings)
  },
)

test(
  'cleanup refuses to lose older pages when the last version is missing or corrupt, and reads legacy HTML',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'safe-drawing',
        '--title',
        'Safe drawing',
      ],
    })
    const { id } = await titan.task({ key: 'safe-drawing' })
    const healthy = pageIn({ folder: 'healthy-drawing' })
    healthy.draw({ body: 'Healthy old' })
    const healthyFirst = await titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        healthy.page,
      ],
    })
    healthy.draw({ body: 'Healthy newest' })
    await titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        healthy.page,
      ],
    })
    const {
      page,
      draw,
    } = pageIn({ folder: 'safe-drawing' })
    const show = () => titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        page,
      ],
    })
    draw({ body: 'Old page' })
    const first = await show()
    draw({ body: 'Newest page' })
    await show()
    const card = loadTitan({ titanId: titan.id }).state.cards[id]!
    const latest = card.drawings![1]!.versions.at(-1)!
    const place = {
      titan: titan.id,
      task: id,
      name: 'safe-drawing',
      digest: latest.digest,
    }
    const file = drawingFile({
      home: othrysHome(),
      place,
    })
    unlinkSync(`${file}.gz`)
    editSettings({
      change: ({ document }) => {
        document.global.doneAfterHours = 0
      },
    })
    await until({
      what: 'cleanup enabled',
      check: () => readSettings().settings.doneAfterHours === 0,
    })
    await titan.owner({
      args: [
        'outcome',
        id,
        'done',
      ],
    })

    const refused = async () => {
      await flushLogs()

      return logFiles().flatMap(({ path }) => readFileSync(
        path,
        'utf8',
      ).split('\n'))
        .filter(Boolean)
        .map(line => JSON.parse(line))
        .filter(line => line.operation === 'task.cleanup' && line.taskId === id && line.status.startsWith('skipped:'))
    }

    await until({
      what: 'cleanup refuses the missing latest page',
      check: async () => (await refused()).length >= 1,
    })
    expect((await fetch(first.address)).status).toBe(200)
    expect((await fetch(healthyFirst.address)).status).toBe(200)
    writeFileSync(
      `${file}.gz`,
      'broken gzip',
    )
    await othrys.restart()
    await until({
      what: 'cleanup refuses the corrupt latest page',
      check: async () => (await refused()).length >= 2,
    })
    expect((await fetch(first.address)).status).toBe(200)
    expect((await fetch(healthyFirst.address)).status).toBe(200)
    unlinkSync(`${file}.gz`)
    writeFileSync(
      file,
      '<!doctype html>Legacy latest',
    )
    await othrys.restart()
    await until({
      what: 'legacy latest retained and compressed',
      check: () => {
        const drawings = loadTitan({ titanId: titan.id }).state.cards[id]?.drawings

        return drawings?.every(drawing => drawing.versions.length === 1)
      },
    })
    expect(existsSync(file)).toBe(false)
    expect(gunzipSync(readFileSync(`${file}.gz`)).toString()).toContain('Legacy latest')
    expect((await fetch(first.address)).status).toBe(404)
  },
)

test(
  'showing an unchanged page again without a description keeps its description and adds no version',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'described',
        '--title',
        'Described card',
      ],
    })
    const { id } = await titan.task({ key: 'described' })
    const {
      page,
      draw,
    } = pageIn({ folder: 'described' })
    draw({ body: '<h1>Same</h1>' })
    await titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        page,
        '--description',
        'What it shows',
      ],
    })
    await titan.owner({
      args: [
        'drawing',
        '--task',
        id,
        '--page',
        page,
      ],
    })
    const drawing = loadTitan({ titanId: titan.id }).state.cards[id]!.drawings![0]!
    expect(drawing.description).toBe('What it shows')
    expect(drawing.versions).toHaveLength(1)
  },
)

test(
  'showing an unchanged page again for a drawing saved before descriptions existed adds no version',
  async () => {
    const titan = await othrys.titan()

    const create = async ({ key }: { key: string }) => {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          key,
        ],
      })

      return (await titan.task({ key })).id
    }

    const {
      page,
      draw,
    } = pageIn({ folder: 'legacy-described' })
    draw({ body: '<h1>Legacy</h1>' })
    const measured = await create({ key: 'legacy-measure' })
    await titan.owner({
      args: [
        'drawing',
        '--task',
        measured,
        '--page',
        page,
      ],
    })
    const measuredDrawing = loadTitan({ titanId: titan.id }).state.cards[measured]!.drawings![0]!
    const { digest } = measuredDrawing.versions[0]!
    const legacy = await create({ key: 'legacy-card' })
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => writer.append({
        event: {
          v: 1,
          id: crypto.randomUUID(),
          seq: writer.state.seq + 1,
          at: '2026-01-05T10:00:00Z',
          actor: 'owner',
          cardId: legacy,
          type: 'task.drawing',
          data: {
            name: 'legacy-described',
            title: 'Limits of an account',
            version: {
              number: 1,
              digest,
            },
          },
        },
      }),
    })
    const seeded = loadTitan({ titanId: titan.id }).state.cards[legacy]!.drawings![0]!
    expect(seeded.description).toBeUndefined()
    await titan.owner({
      args: [
        'drawing',
        '--task',
        legacy,
        '--page',
        page,
      ],
    })
    const drawing = loadTitan({ titanId: titan.id }).state.cards[legacy]!.drawings![0]!
    expect(drawing.versions).toHaveLength(1)
    expect(drawing.description).toBeUndefined()
  },
)

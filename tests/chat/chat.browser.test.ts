// Runs for: apps/server/chat, apps/server/messages, apps/server/workers, apps/web/src/chat, apps/web/src/connection, apps/web/src/pauses, apps/web/src/shared, apps/web/src/tasks
// Holds: Mod+L places the caret in the composer, and a CSSOM check guards against the compound focus selectors that made WebKit walk the full chat before focusing. Both chats interrupt and deliver sends through either provider, retain sent bubbles through held operations and refused deliveries, retry the same message, render task references as live chips, and keep Stop silent. They open on their latest row and retain the visible rows through older-page loading and Retry. Titan's chat stays at the end after tapping a reply on a phone or clicking one on desktop. Focus mode shows only the running tool title in the working line, and a card's status never names one. The composer's working line stays on one row, in both themes and at wide, focused and phone widths, and the tool title uses the room it has. A copy button reports a failed copy when the browser has no clipboard, and a closed tool row copies its command. An open card, with or without a colored label, shares one ground with its chat, fades and touch actions.
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import type { TitanEvent } from '#store/model.ts'
import type { SavedLabelColor } from '#tasks/model.ts'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { othrys as runCli, startOthrys, until, type Titan, type Othrys } from '../setup/othrys.ts'
import { appendRecords, appendToolCalls } from '../setup/transcripts.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { commentReply } from '#web-chat/chat.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { focusFromPill, nextFrames, openTitan } from '../setup/browser/page.ts'
import { chatLog, jumps, lastSampledFrame, offEnd, recordChatFrames } from '../setup/browser/chat-frames.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})
// KEEP: The page draws every Titan of the server, so those of earlier tests must be gone.
beforeEach(() => othrys.restart())

test(
  'named local agents send to Titan and worker chats with their sender preserved',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'agent-recipient' })
    const env = {
      ...process.env,
      OTHRYS_ACTOR: 'agent:claude-cli',
    }

    const titanSend = await runCli({
      args: [
        'send',
        '--titan',
        titan.id,
        '--text',
        'Local agent to Titan',
      ],
      env,
    })
    expect(
      titanSend.status,
      titanSend.stderr,
    ).toBe(0)
    await until({
      what: 'Titan to receive the named local agent message',
      check: () => othrys.claude.sessions.some(session => session.env.OTHRYS_TITAN === titan.id
        && session.received.some(message => message.includes('From agent:claude-cli:') && message.endsWith('Local agent to Titan'))),
    })
    const workerSend = await runCli({
      args: [
        'send',
        '--titan',
        titan.id,
        '--task',
        'agent-recipient',
        '--text',
        'Local agent to worker',
      ],
      env,
    })
    expect(
      workerSend.status,
      workerSend.stderr,
    ).toBe(0)
    await until({
      what: 'worker to receive the named local agent message',
      check: () => worker.received.some(message => message.includes('Local agent to worker')),
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'agent-recipient',
        '--actor',
        'titan',
        '--about',
        'update',
        '--text',
        'Titan to worker',
      ],
    })
    const card = await titan.task({ key: 'agent-recipient' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      engine: 'chromium',
      reducedMotion: true,
    })
    const titanMessage = page.getByText(
      'Local agent to Titan',
      { exact: true },
    )
    await page.locator('.titan-chat .message-row').filter({ has: titanMessage })
      .getByText(
        'via claude-cli',
        { exact: true },
      )
      .waitFor()
    await page.locator(`[data-task="${card.id}"]`).getByText(
      'Task agent-recipient',
      { exact: true },
    )
      .click()
    const workerMessage = page.getByText(
      'Local agent to worker',
      { exact: true },
    )
    await page.locator(`[data-task="${card.id}"] .message-row`).filter({ has: workerMessage })
      .getByText(
        'via claude-cli',
        { exact: true },
      )
      .waitFor()
    const fromTitan = page.locator(`[data-task="${card.id}"] [data-entry-id]`).filter({ hasText: 'Titan to worker' })
    await fromTitan.waitFor()
    expect(await fromTitan.getAttribute('aria-label')).toBe('Titan')
    expect(await fromTitan.evaluate(message => getComputedStyle(
      message,
      '::before',
    ).content)).toContain('Titan')
    expect(await fromTitan.evaluate(message => message.classList.contains('mine'))).toBe(false)
    const titanFolder = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
    )
    expect(readFileSync(
      join(
        titanFolder,
        'titan.log',
      ),
      'utf8',
    ).split('\n')
      .filter(line => line.includes('Local agent to Titan')))
      .toContainEqual(expect.stringContaining('agent:claude-cli'))
    expect(readFileSync(
      join(
        taskFolder({ task: card.id }),
        'task.log',
      ),
      'utf8',
    ).split('\n')
      .filter(line => line.includes('Local agent to worker')))
      .toContainEqual(expect.stringContaining('agent:claude-cli'))

    for (const actor of [
      'agent:',
      'agent:has space',
      'agent:bad/name',
      `agent:${'a'.repeat(65)}`,
    ]) {
      const refused = await runCli({
        args: [
          'send',
          '--titan',
          titan.id,
          '--text',
          'Invalid sender',
        ],
        env: {
          ...env,
          OTHRYS_ACTOR: actor,
        },
      })
      expect(refused.status).not.toBe(0)
      expect(refused.stdout + refused.stderr).toContain('VALIDATION_ERROR')
    }
  },
)

const EXCHANGES = 12
const WORKER_MESSAGES = 40
const SETTLING_FRAMES = 10
const ARRIVAL_FRAMES = 2
const SHORT_VIEWPORT_HEIGHT = 600
const PHONE = {
  width: 390,
  height: 844,
}
const tallParagraph = ({
  label,
  lines = 6,
}: {
  label: string
  lines?: number
}) => `${label}\n\n${'A line of the release notes that fills the width. '.repeat(lines)}`
const PAGED_REPLY_LINES = 500
const PAGED_NOTE_LINES = 100

const framesOf = async ({
  page,
  label,
}: {
  page: Page
  label: string
}) => (await chatLog({
  page,
  label,
})).frames

const latestFrame = async ({
  page,
  label,
}: {
  page: Page
  label: string
}) => {
  const latest = (await framesOf({
    page,
    label,
  })).at(-1)

  if (!latest) {
    throw new Error(`${label} painted no frame`)
  }

  return latest
}

test(
  'plain task ids, exact titles and card links open live task chips in both chats',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'mentions' })
    const task = await titan.task({ key: 'mentions' })
    const prose = `Check ${task.id}, Task mentions and [the card](othrys-task:${task.id}).`
    const text = `${prose}\n\n\`Task mentions\`\n\n\`\`\`\n${task.id}\n\`\`\``
    othrys.claude.plan({
      titan: titan.id,
      text: 'Show the references',
      reply: text,
    })
    await titan.chat({ text: 'Show the references' })
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: text,
        },
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.setViewportSize({
          ...page.viewportSize()!,
          height: SHORT_VIEWPORT_HEIGHT,
        })
      },
    })
    const titanChat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    await titanChat.getByText(
      'Check',
      { exact: false },
    ).waitFor()
    // WebKit otherwise promotes later chat rows into the scrolling code blocks' overlap layers.
    expect(await titanChat.locator('.message-row').first()
      .evaluate(row => getComputedStyle(row).isolation)).toBe('isolate')
    expect(await titanChat.locator(`[data-task-ref="${task.id}"]`).count()).toBe(3)
    const unmatched = 'Send this @zzzznomatchingtaskzzzz'
    othrys.claude.plan({
      titan: titan.id,
      text: unmatched,
      reply: 'Received the unmatched reference.',
    })
    const composer = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    const draft = 'Keep this draft when Enter repeats'
    await composer.fill(draft)
    await composer.dispatchEvent(
      'keydown',
      {
        key: 'Enter',
        repeat: true,
      },
    )
    expect(await composer.textContent()).toBe(draft)
    await composer.dispatchEvent(
      'keydown',
      {
        key: 'Enter',
        keyCode: 229,
      },
    )
    expect(await composer.textContent()).toBe(draft)
    await composer.fill(unmatched)
    await page.getByText(
      'Nothing in this Titan matches.',
      { exact: true },
    ).waitFor()
    await page.keyboard.press('Enter')
    await titanChat.getByText(
      unmatched,
      { exact: true },
    ).waitFor()
    expect(await composer.textContent()).toBe('')
    const copied = await titanChat.evaluate(chat => {
      const paragraph = [...chat.querySelectorAll('p')].find(p => p.textContent?.startsWith('Check'))!
      const range = document.createRange()
      range.selectNodeContents(paragraph)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      const clipboard = new DataTransfer()
      paragraph.dispatchEvent(new ClipboardEvent(
        'copy',
        {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        },
      ))
      selection.removeAllRanges()

      return clipboard.getData('text/plain')
    })
    expect(copied).toBe(prose)
    await titanChat.getByText(
      'Received the unmatched reference.',
      { exact: true },
    ).waitFor()
    expect(await titanChat.locator('article.message[title]').count()).toBe(0)
    await titanChat.evaluate(async chat => {
      const messages = chat.querySelector<HTMLElement>('.messages')!
      const chip = messages.querySelector<HTMLElement>('[data-task-ref]')!
      messages.focus({ preventScroll: true })
      const fromEnd = chip.getBoundingClientRect().height
      const end = chat.scrollHeight - chat.clientHeight

      if (end <= fromEnd) {
        throw new Error('The conversation must scroll to exercise focus transfer')
      }

      const readingPosition = end - fromEnd

      if (chat.scrollTop === readingPosition) {
        return
      }

      await new Promise<void>(resolve => {
        chat.addEventListener(
          'scroll',
          () => resolve(),
          { once: true },
        )
        chat.scrollTop = readingPosition
      })
    })
    await titanChat.locator(`[data-task-ref="${task.id}"]`).first()
      .click()
    const taskChat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Task mentions conversation' },
    )
    await taskChat.getByText(
      'Check',
      { exact: false },
    ).waitFor()
    expect(await taskChat.locator(`[data-task-ref="${task.id}"]`).count()).toBe(3)
    expect(await taskChat.locator(`[data-task-ref="${task.id}"]`).first()
      .getAttribute('aria-label')).toContain('Task mentions;')
    await titan.owner({
      args: [
        'task',
        'rename',
        task.id,
        '--title',
        'Renamed task',
      ],
    })
    await titanChat.locator(`[data-task-ref="${task.id}"][aria-label^="Open task Renamed task;"]`)
      .first()
      .waitFor()
  },
)

const shownText = ({
  page,
  chat,
  text,
}: {
  page: Page
  chat: string
  text: string
}) => page.locator('[data-titan-workspace][data-active=true]').getByRole(
  'region',
  { name: chat },
)
  .getByText(text)
  .filter({ visible: true })
  .waitFor()

const exchange = async ({
  titan,
  number,
  lines,
}: {
  titan: Titan
  number: number
  lines?: number
}) => {
  othrys.claude.plan({
    titan: titan.id,
    text: `question ${number}`,
    reply: tallParagraph({
      label: `answer ${number}`,
      lines,
    }),
  })
  const session = await titan.chat({ text: `question ${number}` })
  const turn = session.received.findLastIndex(text => text.includes(`question ${number}`))
  await until({
    what: `answer ${number}`,
    check: () => session.answered > turn,
  })
}

async function titanWithLongConversation({
  exchanges = EXCHANGES,
  tieLast = false,
  lines,
}: {
  exchanges?: number
  tieLast?: boolean
  lines?: number
} = {}) {
  const titan = await othrys.titan()

  for (let number = 1; number <= exchanges; number++) {
    if (tieLast && number === exchanges) {
      vi.useFakeTimers({ toFake: ['Date'] })
    }

    await exchange({
      titan,
      number,
      lines,
    })
  }

  return titan
}

const workerNotes = ({
  from,
  count,
  lines,
}: {
  from: number
  count: number
  lines?: number
}) => Array.from(
  { length: count },
  (
    _,
    index,
  ) => ({
    type: 'assistant' as const,
    content: tallParagraph({
      label: `worker note ${from + index}`,
      lines,
    }),
    message: { stop_reason: 'end_turn' },
  }),
)

const setFocusMode = ({
  titan,
  on,
}: {
  titan: Titan
  on: boolean
}) => titan.owner({
  args: [
    'settings',
    'set',
    '--json',
    JSON.stringify({ focusMode: on }),
  ],
})

test(
  'Titan\'s chat and a task\'s chat open on their latest row, hold still and keep the end in view as rows arrive, in a floating card as tall as its place beside the rows',
  async () => {
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const titan = await titanWithLongConversation({ tieLast: true })
    const { worker } = await titan.startTask({ key: 'notes' })
    await appendRecords({
      session: worker,
      records: workerNotes({
        from: 1,
        count: WORKER_MESSAGES,
      }),
    })

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(recordChatFrames)
      },
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: `answer ${EXCHANGES}`,
    })
    vi.useRealTimers()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const opened = await framesOf({
      page,
      label: 'Titan conversation',
    })
    expect(opened.at(-1)?.scrolls).toBe(true)
    expect(offEnd({ frames: opened })).toEqual([])
    expect(jumps({
      frames: opened,
      direction: 'still',
      edge: 'fromBottom',
    })).toEqual([])

    await exchange({
      titan,
      number: EXCHANGES + 1,
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: `answer ${EXCHANGES + 1}`,
    })
    await nextFrames({
      page,
      count: ARRIVAL_FRAMES,
    })
    expect(offEnd({
      frames: await framesOf({
        page,
        label: 'Titan conversation',
      }),
    })).toEqual([])

    const card = page.locator('[data-titan-workspace][data-active=true] [data-task]').filter({ hasText: 'Task notes' })
    await card.getByText(
      'Task notes',
      { exact: true },
    ).click()
    await shownText({
      page,
      chat: 'Task notes conversation',
      text: `worker note ${WORKER_MESSAGES}`,
    })
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const taskOpened = await framesOf({
      page,
      label: 'Task notes conversation',
    })
    expect(taskOpened.at(-1)?.scrolls).toBe(true)
    expect(offEnd({ frames: taskOpened })).toEqual([])
    expect(jumps({
      frames: taskOpened,
      direction: 'still',
      edge: 'fromBottom',
    })).toEqual([])
    await appendRecords({
      session: worker,
      records: workerNotes({
        from: WORKER_MESSAGES + 1,
        count: 1,
      }),
    })
    await shownText({
      page,
      chat: 'Task notes conversation',
      text: `worker note ${WORKER_MESSAGES + 1}`,
    })
    await nextFrames({
      page,
      count: ARRIVAL_FRAMES,
    })
    expect(offEnd({
      frames: await framesOf({
        page,
        label: 'Task notes conversation',
      }),
    })).toEqual([])
  },
)

test.each([
  {
    device: 'phone',
    touch: true,
    viewport: PHONE,
  },
  {
    device: 'desktop',
    touch: false,
    viewport: undefined,
  },
])(
  'on $device, pressing a reply at the end of Titan\'s chat keeps the chat at the end as new replies arrive',
  async ({
    touch,
    viewport,
  }) => {
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const titan = await titanWithLongConversation({ tieLast: true })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      viewport,
      touch,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(recordChatFrames)
      },
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: `answer ${EXCHANGES}`,
    })
    vi.useRealTimers()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const reply = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Titan conversation' },
    )
      .getByText(
        `answer ${EXCHANGES}`,
        { exact: true },
      )

    if (touch) {
      await reply.tap()
    } else {
      await reply.click()
    }

    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    const tapped = (await framesOf({
      page,
      label: 'Titan conversation',
    })).length

    await exchange({
      titan,
      number: EXCHANGES + 1,
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: `answer ${EXCHANGES + 1}`,
    })
    await nextFrames({
      page,
      count: ARRIVAL_FRAMES,
    })
    const arrivalFrames = (await framesOf({
      page,
      label: 'Titan conversation',
    })).slice(tapped)
    expect(arrivalFrames.length).toBeGreaterThan(0)
    expect(offEnd({ frames: arrivalFrames })).toEqual([])
  },
)

test(
  'tools with lowercase names, as Pi has them, read as the work they do',
  async () => {
    const titan = await othrys.titan()
    await setFocusMode({
      titan,
      on: false,
    })

    try {
      const session = await titan.chat({ text: 'Check the export' })
      await until({
        what: 'Titan to finish its first reply',
        check: () => session.answered === session.received.length,
      })
      const calls = [
        {
          name: 'bash',
          input: { command: 'git status --short' },
        },
        {
          name: 'read',
          input: { path: '/shop/export.md' },
        },
        {
          name: 'edit',
          input: { path: '/shop/export.ts' },
        },
      ]
      await appendRecords({
        session,
        records: calls.flatMap((
          call,
          index,
        ) => [
          {
            type: 'assistant' as const,
            content: [
              {
                type: 'tool_use',
                id: `toolu_lowercase_${index}`,
                ...call,
              },
            ],
          },
          {
            type: 'user' as const,
            content: [
              {
                type: 'tool_result',
                tool_use_id: `toolu_lowercase_${index}`,
                content: 'ok',
              },
            ],
          },
        ]),
      })
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      const conversation = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
        'region',
        { name: 'Titan conversation' },
      )
      await expect.poll(() => conversation.locator('.trace-label').allTextContents()).toEqual([
        'Checking changes',
        'Reading export.md',
        'Editing export.ts',
      ])
    } finally {
      await setFocusMode({
        titan,
        on: true,
      })
    }
  },
)

test(
  'a provider\'s refusal shows as one row that counts repeats and opens to the whole answer',
  async () => {
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Check the export' })
    await until({
      what: 'Titan to finish its first reply',
      check: () => session.answered === session.received.length,
    })
    const answer = ({ request }: { request: string }) => `API Error: 400 ${JSON.stringify({
      type: 'error',
      error: { message: 'The credit balance is too low. Buy credits first.' },
      request_id: request,
    })}`
    await appendRecords({
      session,
      records: [
        'req_first',
        'req_second',
      ].map(request => ({
        type: 'assistant' as const,
        content: [
          {
            type: 'text',
            text: answer({ request }),
          },
        ],
        message: {
          model: '<synthetic>',
          stop_reason: 'stop_sequence',
        },
        fields: { isApiErrorMessage: true },
      })),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const conversation = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    const refusal = conversation.locator('details').filter({ hasText: 'credit balance' })
    const row = refusal.locator('summary')
    await expect.poll(() => row.allTextContents()).toEqual([expect.stringMatching(/^The credit balance is too low · 2 times · \d/)])
    const whole = refusal.getByText(answer({ request: 'req_second' }))
    expect(await whole.isVisible()).toBe(false)
    await row.click()
    await whole.waitFor()
  },
)

test(
  'send and legacy reply traces link to the task',
  async () => {
    const titan = await othrys.titan()
    await titan.startTask({ key: 'labels' })
    const task = await titan.task({ key: 'labels' })
    await setFocusMode({
      titan,
      on: false,
    })

    try {
      const session = await titan.chat({ text: 'Review the work' })
      await until({
        what: 'Titan to finish its first reply',
        check: () => session.answered === session.received.length,
      })
      const calls = [
        `othrys send --task ${task.id} --text "Check it"`,
        `othrys-axi reply ${task.id} --text "Earlier call"`,
        `othrys send --task ${task.id} --file message.txt`,
      ]
      await appendRecords({
        session,
        records: calls.flatMap((
          command,
          index,
        ) => [
          {
            type: 'assistant' as const,
            content: [
              {
                type: 'tool_use',
                id: `toolu_labels_${index}`,
                name: 'Bash',
                input: { command },
              },
            ],
          },
          {
            type: 'user' as const,
            content: [
              {
                type: 'tool_result',
                tool_use_id: `toolu_labels_${index}`,
                content: 'ok',
              },
            ],
          },
        ]),
      })

      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      const conversation = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
        'region',
        { name: 'Titan conversation' },
      )
      const taskLink = /^Open task Task labels;/
      const progress = conversation.locator('.turn-actions > .disclosure').filter({
        has: page.locator('.trace-label').getByRole(
          'button',
          {
            name: taskLink,
            includeHidden: true,
          },
        ),
      })
      await progress.locator(':scope > summary').click()
      const traces = progress.locator('[data-progress-kind="tool"]')
      const labels = traces.locator('.trace-label')
      await expect.poll(() => labels.getByRole(
        'button',
        { name: taskLink },
      ).count()).toBe(calls.length)

      await expect.poll(() => labels.filter({ hasText: /^Sending/ }).count()).toBe(3)
      await expect.poll(() => traces.nth(calls.length - 1).locator('.trace-label')
        .textContent()).toMatch(/’s worker$/)
      const fileCall = traces.nth(calls.length - 1)
      await expect.poll(() => fileCall.textContent()).not.toContain('message.txt')
      await fileCall.locator(':scope > summary').click({
        position: {
          x: 4,
          y: 8,
        },
      })
      await expect.poll(() => fileCall.getByRole(
        'group',
        { name: 'Input' },
      ).textContent()).toContain(calls.at(-1))
      await expect.poll(() => fileCall.getByRole(
        'group',
        { name: 'Output' },
      ).textContent()).toContain('ok')
      await labels.first().getByRole(
        'button',
        { name: taskLink },
      )
        .click()
      await page.locator(`[data-floating-card="${task.id}"]`).waitFor()
    } finally {
      await setFocusMode({
        titan,
        on: true,
      })
    }
  },
)

const recordNativeToolMetadata = ({
  session,
  tool,
}: {
  session: Parameters<typeof appendRecords>[0]['session']
  tool: {
    id: string
    name: string
    input: unknown
  }
}) => appendRecords({
  session,
  records: [
    {
      type: 'assistant' as const,
      content: [
        {
          type: 'tool_use',
          ...tool,
        },
      ],
    },
  ],
})

test(
  'composer status badges stay on one row and use available title space at desktop, focused and phone widths',
  async () => {
    const titan = await othrys.titan()
    await othrys.titan()
    await setFocusMode({
      titan,
      on: true,
    })
    await titan.owner({
      args: [
        'view',
        'set',
        '--json',
        JSON.stringify({ titanWidth: 900 }),
      ],
    })
    const title = 'Review the composer status line'
    const { worker } = await titan.startTask({ key: 'composer-row' })
    const task = await titan.task({ key: 'composer-row' })
    await withWriter({
      titanId: titan.id,
      fn: ({ writer }) => writer.append({
        event: {
          v: 1,
          id: crypto.randomUUID(),
          seq: writer.state.seq + 1,
          at: '2026-12-31T01:00:00Z',
          actor: 'owner',
          cardId: task.id,
          type: 'task.edited',
          data: {
            key: task.key,
            title,
            tags: ['Trial'],
          },
          labelColors: [
            {
              label: 'Trial',
              color: 'blue',
            },
          ],
        },
      }),
    })
    const original = savedSettings().global
    editSettings({
      change: ({ document }) => {
        document.global.chatFontSize = 22
        document.global.fontSize = 18
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.global.chatFontSize = original.chatFontSize
        document.global.fontSize = original.fontSize
      },
    }))
    const tool = {
      id: 'toolu_composer_row',
      name: 'Bash',
      input: { command: `othrys send --task ${task.id} --text "Check layout"` },
    }
    const titanTurn = othrys.claude.plan({
      titan: titan.id,
      text: 'Check composer row',
      tool,
      hold: true,
    })
    const workerTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Check worker row'),
      tool,
      hold: true,
    })
    onTestFinished(() => {
      titanTurn.release()
      workerTurn.release()
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const session = await titan.chat({ text: 'Check composer row' })
    await titan.owner({
      args: [
        'reply',
        'composer-row',
        '--text',
        'Check worker row',
      ],
    })

    for (const target of [
      session,
      worker,
    ]) {
      await recordNativeToolMetadata({
        session: target,
        tool,
      })
    }

    const card = page.locator(`[data-task="${task.id}"]`)
    await card.getByText(
      title,
      { exact: true },
    ).first()
      .click()
    const lines = [
      page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat .chat-running`),
      card.locator('.chat-running'),
    ]
    const pictures = join(
      othrysHome(),
      'screenshots',
    )
    mkdirSync(
      pictures,
      { recursive: true },
    )

    for (const shape of [
      {
        name: 'desktop',
        width: 3200,
        recipients: [
          0,
          1,
        ],
      },
      {
        name: 'focused',
        width: 1440,
        recipients: [1],
      },
      {
        name: 'phone',
        width: 390,
        recipients: [
          1,
          0,
        ],
      },
    ]) {
      if (shape.name === 'phone') {
        await card.getByRole(
          'button',
          {
            name: 'Close',
            exact: true,
          },
        ).click()
        await page.locator(`[data-floating-card="${task.id}"]:not(:modal)`).waitFor()
      }

      await page.setViewportSize({
        width: shape.width,
        height: 1000,
      })

      if (shape.name === 'focused') {
        await focusFromPill({
          page,
          card,
        })
        await page.locator(`[data-floating-card="${task.id}"]`).getByRole(
          'separator',
          {
            name: 'Resize focused task card',
            exact: true,
          },
        )
          .press('Home')
        await expect.poll(async () => (await card.boundingBox())!.width).toBe(640)
      }

      if (shape.name === 'phone') {
        await card.getByRole(
          'tab',
          {
            name: 'Chat',
            exact: true,
          },
        ).click()
      }

      for (const theme of [
        'light',
        'dark',
      ]) {
        await page.evaluate(
          theme => document.documentElement.setAttribute(
            'data-theme',
            theme,
          ),
          theme,
        )

        if (shape.name === 'phone' && !await lines[1]!.isVisible()) {
          await card.getByText(
            title,
            { exact: true },
          ).first()
            .click()
          await card.getByRole(
            'tab',
            {
              name: 'Chat',
              exact: true,
            },
          ).click()
        }

        for (const index of shape.recipients) {
          if (shape.name === 'phone' && index === 0) {
            await card.getByRole(
              'button',
              {
                name: 'Close',
                exact: true,
              },
            ).click()
          }

          const line = lines[index]!
          await line.waitFor({ state: 'visible' })

          await expect.poll(() => line.innerText()).toContain(title)
          expect.soft(await line.locator('.working-dots i').count()).toBe(3)
          expect(await line.locator('.working-time').evaluate(element => {
            const style = getComputedStyle(element)

            return style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)'
          })).toBe(true)
          const visibleTitle = line.locator('.action-bubble .live-label-item:not([data-leaving]) .action-words').last()
          await expect.poll(
            () => visibleTitle.evaluate(element => element.getBoundingClientRect().width),
          ).toBeGreaterThan(0)
          await line.scrollIntoViewIfNeeded()
          await page.screenshot({
            path: join(
              pictures,
              `composer-row-${shape.name}-${theme}-${index}.png`,
            ),
            animations: 'disabled',
          })
          const geometry = await line.evaluate(
            (
              element,
              title,
            ) => {
              const row = element.getBoundingClientRect()
              const style = getComputedStyle(element)
              const children = [...element.querySelector('.chat-running-status')!.children]
              const boxes = children.map(child => child.getBoundingClientRect())
              const words = [...element.querySelectorAll('.action-words')]
                .find(word => word.textContent === title)!

              const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
              const status = element.querySelector<HTMLElement>('.chat-status-label')!
              const statusWords = status.querySelector('span') ?? status

              return {
                height: row.height,
                singleHeight: Math.max(...boxes.map(box => box.height)) + padding,
                centers: boxes.map(box => box.y + box.height / 2),
                inside: boxes.every(box => box.x >= row.x - 1 && box.right <= row.right + 1),
                statusFits: statusWords.scrollWidth <= statusWords.clientWidth + 1,
                titleFits: words.scrollWidth <= words.clientWidth + 1,
                titleWidth: words.clientWidth,
                titleNaturalWidth: words.scrollWidth,
                width: row.width,
              }
            },
            title,
          )
          expect.soft(geometry.height).toBeLessThanOrEqual(geometry.singleHeight + 1)
          const centerSpread = Math.max(...geometry.centers) - Math.min(...geometry.centers)
          expect.soft(centerSpread).toBeLessThanOrEqual(1)
          expect.soft(geometry.inside).toBe(true)
          expect.soft(geometry.statusFits).toBe(true)

          if (shape.name === 'desktop' && index === 0) {
            expect.soft(
              geometry.titleFits,
              JSON.stringify(geometry),
            ).toBe(true)
          }

          await line.locator('.chat-running-status').evaluate(element => {
            const future = document.createElement('span')
            future.dataset.futureStatus = ''
            future.textContent = 'An additional status with a long explanation '.repeat(5)
            element.append(future)
          })
          const future = line.locator('[data-future-status]')
          const futureLines = await future.evaluate(element => {
            const range = document.createRange()
            range.selectNodeContents(element)

            return new Set([...range.getClientRects()].map(rect => Math.round(rect.y))).size
          })
          expect.soft(futureLines).toBe(1)
          const expanded = await line.boundingBox()
          expect.soft(expanded!.height).toBeLessThanOrEqual(geometry.height + 1)
          await future.evaluate(element => element.remove())
        }
      }
    }
  },
)

test(
  'Focus mode shows the current tool title in Titan and worker chats without tool history, and clears it when the call finishes',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'build' })
    const task = await titan.task({ key: 'build' })
    await setFocusMode({
      titan,
      on: false,
    })
    const build = ({ id }: { id: string }) => ({
      id,
      name: 'Bash',
      input: { command: 'pnpm build' },
    })
    const titanTurn = othrys.claude.plan({
      titan: titan.id,
      text: 'Check the build',
      reply: 'The build passes.',
      tool: build({ id: 'toolu_titan_build' }),
      hold: true,
    })
    const workerTurn = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Run the build'),
      reply: 'Built.',
      tool: build({ id: 'toolu_worker_build' }),
      hold: true,
    })

    try {
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      const session = await titan.chat({ text: 'Check the build' })
      await titan.owner({
        args: [
          'reply',
          'build',
          '--text',
          'Run the build',
        ],
      })
      await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
        'Task build',
        { exact: true },
      )
        .click()
      const working = [
        page.locator('[data-titan-workspace][data-active=true] .titan-chat .chat-running-status'),
        page.locator('[data-titan-workspace][data-active=true] [data-task] .chat-running-status'),
      ]

      for (const line of working) {
        await line.getByText('Running a command').waitFor()
      }

      const activeTask = page.locator('[data-titan-workspace][data-active=true] [data-task]')
      const status = activeTask.locator('.agent-activity')
      const toolDetails = /Running a command|Bash|pnpm build/
      expect(await status.textContent() ?? '').not.toMatch(toolDetails)
      expect(await status.getAttribute('aria-label') ?? '').not.toMatch(toolDetails)

      await setFocusMode({
        titan,
        on: true,
      })
      await until({
        what: 'both working lines to keep naming the current tool',
        check: async () => {
          const labelsOnly = await Promise.all(working.map(async line => {
            const text = await line.textContent()
            const labelVisible = await line.getByText(
              'Working',
              { exact: true },
            ).isVisible()

            return labelVisible && text !== null && text.includes('Running a command')
          }))

          return labelsOnly.every(Boolean)
        },
      })
      expect(await status.textContent() ?? '').not.toMatch(toolDetails)
      expect(await status.getAttribute('aria-label') ?? '').not.toMatch(toolDetails)

      for (const line of working) {
        expect(await line.locator('.action-bubble button, .action-bubble [role=button], .action-bubble a').count()).toBe(0)
      }

      expect(await page.locator('[data-progress-kind=tool]').count()).toBe(0)

      titanTurn.release()
      workerTurn.release()
      await until({
        what: 'finished tool titles to leave both chats',
        check: async () => (await page.locator('.chat-running .action-text').count()) === 0,
      })
      expect(await page.locator('[data-progress-kind=tool]').count()).toBe(0)

      const nextTool = {
        id: 'toolu_next_read',
        name: 'Bash',
        input: { command: `othrys send --task ${task.id} --text "Check it"` },
      }
      const nextTitan = othrys.claude.plan({
        titan: titan.id,
        text: 'Check the task',
        tool: nextTool,
        hold: true,
      })
      const nextWorker = othrys.claude.plan({
        titan: titan.id,
        match: ({ text }) => text.includes('Check the task worker'),
        tool: nextTool,
        hold: true,
      })
      onTestFinished(() => {
        nextTitan.release()
        nextWorker.release()
      })
      await until({
        what: 'both first turns to finish',
        check: () => {
          const titanFinished = session.answered === session.received.length
          const workerFinished = worker.answered === worker.received.length

          return titanFinished && workerFinished
        },
      })
      await titan.chat({ text: 'Check the task' })
      await titan.owner({
        args: [
          'reply',
          'build',
          '--text',
          'Check the task worker',
        ],
      })

      for (const target of [
        session,
        worker,
      ]) {
        await recordNativeToolMetadata({
          session: target,
          tool: nextTool,
        })
      }

      for (const line of working) {
        await line.getByText(
          'Sending',
          { exact: true },
        ).waitFor()
        await expect.poll(() => line.innerText()).toContain('Task build')
        expect(await line.locator('.action-bubble button, .action-bubble [role=button], .action-bubble a').count()).toBe(0)
        expect(await line.getByText(
          'Running a command',
          { exact: true },
        ).count()).toBe(0)
      }

      await setFocusMode({
        titan,
        on: false,
      })

      for (const line of working) {
        await line.locator('.action-bubble').getByRole('button')
          .waitFor()
      }

      await setFocusMode({
        titan,
        on: true,
      })
      await until({
        what: 'focus mode to remove task links from both live titles',
        check: async () => await page.locator('.chat-running .action-bubble').getByRole('button')
          .count() === 0,
      })

      for (const line of working) {
        expect(await line.textContent()).not.toMatch(/othrys send|Check it|pnpm build/)
      }

      const pictures = join(
        othrysHome(),
        'screenshots',
      )
      mkdirSync(
        pictures,
        { recursive: true },
      )

      const capture = async ({
        recipient,
        line,
      }: {
        recipient: string
        line: Locator
      }) => {
        for (const theme of [
          'light',
          'dark',
        ]) {
          await page.evaluate(
            theme => document.documentElement.setAttribute(
              'data-theme',
              theme,
            ),
            theme,
          )

          for (const width of [
            390,
            1440,
          ]) {
            await page.setViewportSize({
              width,
              height: 900,
            })

            if (recipient === 'worker' && width === 390) {
              await activeTask.getByRole(
                'tab',
                {
                  name: 'Chat',
                  exact: true,
                },
              ).click()
            }

            await expect.poll(() => line.innerText()).toContain('Task build')
            const box = await line.locator('.action-bubble').boundingBox()
            expect(box).not.toBeNull()
            expect(box!.x).toBeGreaterThanOrEqual(0)
            expect(box!.x + box!.width).toBeLessThanOrEqual(width)
            expect(await line.locator('.action-bubble button, .action-bubble [role=button], .action-bubble a').count()).toBe(0)
            expect(await page.locator('[data-progress-kind=tool]').count()).toBe(0)
            await page.screenshot({
              animations: 'disabled',
              path: join(
                pictures,
                `focus-${recipient}-${width}-${theme}.png`,
              ),
            })
          }
        }
      }

      await capture({
        recipient: 'worker',
        line: working[1]!,
      })
      await activeTask.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
      await capture({
        recipient: 'titan',
        line: working[0]!,
      })
    } finally {
      titanTurn.release()
      workerTurn.release()
      await setFocusMode({
        titan,
        on: true,
      })
    }
  },
)

test(
  'reading back, older messages load above the ones on screen without moving them, a failed load says why and Retry reads it again, and Jump returns to the latest',
  async () => {
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const titan = await titanWithLongConversation({
      tieLast: true,
      exchanges: 80,
      lines: PAGED_REPLY_LINES,
    })
    const titanSession = othrys.claude.sessions.findLast(session =>
      session.env.OTHRYS_TITAN === titan.id)!
    const { worker } = await titan.startTask({ key: 'older-notes' })
    const card = await titan.task({ key: 'older-notes' })
    await appendRecords({
      session: worker,
      records: workerNotes({
        from: 1,
        count: 190,
        lines: PAGED_NOTE_LINES,
      }),
    })
    let refusedFirstOlderRead = false
    let dropCard: string | undefined
    let dropped = false
    let resyncs = 0
    const epochs = new Map<string, string>()
    const olderReads = new Set<string>()
    const heldOlderAnswers: (() => void)[] = []
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(recordChatFrames)
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message)) as {
                type?: string
                scope?: string
                id: string
                name?: string
                args?: string[]
              }

              if (sent.type === 'resync') {
                resyncs++
              }

              const cursor = sent.args?.length === 2 ? sent.args[1] : undefined
              const olderRead = sent.name === 'thread' && cursor !== undefined && !cursor.startsWith('--')

              if (olderRead && !refusedFirstOlderRead) {
                refusedFirstOlderRead = true
                socket.send(JSON.stringify({
                  type: 'error',
                  scope: sent.scope,
                  id: sent.id,
                  code: 'THREAD_UNAVAILABLE',
                  error: 'The transcript is unavailable',
                }))

                return
              }

              if (olderRead) {
                olderReads.add(sent.id)
              }

              server.send(message)
            })
            server.onMessage(message => {
              const answer = JSON.parse(String(message)) as {
                id?: string
                type?: string
                thread?: {
                  card: string
                  epoch?: string
                }
                delta?: {
                  page: {
                    card: string
                    epoch?: string
                  }
                }
              }
              const frame = answer.thread ?? answer.delta?.page

              if (frame?.epoch) {
                epochs.set(
                  frame.card,
                  frame.epoch,
                )
              }

              if (answer.type === 'thread.delta' && answer.delta?.page.card === dropCard) {
                dropCard = undefined
                dropped = true

                return
              }

              if (answer.id !== undefined && olderReads.has(answer.id)) {
                heldOlderAnswers.push(() => socket.send(message))
              } else {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: 'answer 80',
    })
    vi.useRealTimers()

    for (const label of [
      'Titan conversation',
      'Task older-notes conversation',
    ]) {
      if (label === 'Task older-notes conversation') {
        await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
          'Task older-notes',
          { exact: true },
        )
          .click()
        await shownText({
          page,
          chat: label,
          text: 'worker note 190',
        })
      }

      const conversation = page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'region',
        { name: label },
      )

      let totalMovement = 0

      for (let olderPage = 0; olderPage < 3; olderPage++) {
        const loadedBefore = await conversation.locator('[data-entry-id]').count()
        await conversation.hover()
        const pastTheTop = await conversation.evaluate(chat => chat.scrollTop + chat.clientHeight)
        await page.mouse.wheel(
          0,
          -pastTheTop,
        )

        if (label === 'Titan conversation' && olderPage === 0) {
          await conversation.getByRole('alert').filter({ hasText: 'Earlier messages did not load: The transcript is unavailable' })
            .getByRole(
              'button',
              { name: 'Retry' },
            )
            .click()
        }

        await until({
          what: 'the older page response',
          check: () => heldOlderAnswers.length > 0,
        })

        if (olderPage === 0) {
          await conversation.locator('..').getByRole(
            'button',
            { name: 'Jump to latest' },
          )
            .click()
          await conversation.evaluate(chat => {
            chat.scrollTop = 0
            const row = chat.querySelector('[data-entry-id]')

            if (!row) {
              throw new Error('No message to select')
            }

            const range = document.createRange()
            range.selectNodeContents(row)
            window.getSelection()?.removeAllRanges()
            window.getSelection()?.addRange(range)
            document.dispatchEvent(new Event('selectionchange'))
          })
        }

        await nextFrames({
          page,
          count: ARRIVAL_FRAMES,
        })
        const anchorId = await conversation.evaluate(chat => {
          const top = chat.getBoundingClientRect().top
          const firstVisible = [...chat.querySelectorAll<HTMLElement>('[data-entry-id]')]
            .find(row => row.getBoundingClientRect().bottom > top)

          return firstVisible?.dataset.entryId
        })

        if (!anchorId) {
          throw new Error('No visible message before loading older history')
        }

        const anchor = conversation.locator(`[data-entry-id="${anchorId}"]`)
        const anchorBefore = await anchor.evaluate(row => row.getBoundingClientRect().top)
        const lastFrameAtAnchor = await lastSampledFrame({ page })
        await until({
          what: 'a frame painted after choosing the reading anchor',
          check: async () => (await latestFrame({
            page,
            label,
          })).index > lastFrameAtAnchor,
        })
        heldOlderAnswers.splice(0).forEach(release => release())
        await until({
          what: 'older messages above the reading position',
          check: async () => (await latestFrame({
            page,
            label,
          })).loaded > loadedBefore,
        })
        await nextFrames({
          page,
          count: SETTLING_FRAMES,
        })
        const { frames } = await chatLog({
          page,
          label,
          since: lastFrameAtAnchor + 1,
        })
        expect(
          jumps({
            frames,
            direction: 'still',
            edge: 'fromBottom',
          }),
          JSON.stringify(frames),
        ).toEqual([])
        expect(frames.length).toBeGreaterThan(0)
        expect(frames.every(frame => frame.rows.some(row => row.id === anchorId))).toBe(true)
        const anchorAfter = await anchor.evaluate(row => row.getBoundingClientRect().top)
        const movement = anchorAfter - anchorBefore
        totalMovement += movement
        // scrollTop rounds fractional geometry; total drift stays within one pixel across prepends.
        expect(Math.abs(totalMovement)).toBeLessThanOrEqual(1)

        if (olderPage === 0) {
          await page.evaluate(() => {
            window.getSelection()?.removeAllRanges()

            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur()
            }
          })
        }
      }

      const readingAnchor = await conversation.evaluateHandle(({ firstElementChild }) => {
        const chat = firstElementChild?.parentElement

        if (!chat) {
          throw new Error('Conversation has no rows')
        }

        const top = chat.getBoundingClientRect().top

        const row = [...chat.querySelectorAll<HTMLElement>('[data-entry-id]')]
          .find(row => row.getBoundingClientRect().bottom > top)

        if (!row) {
          throw new Error('Conversation has no visible reading anchor')
        }

        return row
      })
      const anchorBeforeRecovery = await readingAnchor.evaluate(row => {
        const chat = row.closest('.chat-messages')!

        return row.getBoundingClientRect().top - chat.getBoundingClientRect().top
      })
      const loadedRows = await conversation.locator('[data-entry-id]').count()
      const session = label === 'Titan conversation' ? titanSession : worker
      const priorResyncs = resyncs
      dropped = false
      dropCard = label === 'Titan conversation' ? TITAN_CARD : card.id
      await appendRecords({
        session,
        records: [
          {
            type: 'assistant',
            content: 'Reply in a dropped patch',
          },
        ],
      })
      await until({
        what: 'the deliberately dropped chat delta',
        check: () => dropped,
      })
      await appendRecords({
        session,
        records: [
          {
            type: 'assistant',
            content: 'Reply after the dropped patch',
          },
        ],
      })
      await until({
        what: 'the complete native reply recovered across the gap',
        check: async () => resyncs > priorResyncs
          && await conversation.getByText(
            'Reply in a dropped patch',
            { exact: true },
          ).count() === 1
          && await conversation.getByText(
            'Reply after the dropped patch',
            { exact: true },
          ).count() === 1,
      })
      expect(await readingAnchor.evaluate(row => row.isConnected)).toBe(true)
      expect(await conversation.locator('[data-entry-id]').count()).toBeGreaterThanOrEqual(loadedRows)
      expect(Math.abs(
        await readingAnchor.evaluate(row => {
          const chat = row.closest('.chat-messages')!

          return row.getBoundingClientRect().top - chat.getBoundingClientRect().top
        }) - anchorBeforeRecovery,
      ))
        .toBeLessThanOrEqual(1)
      const recoveringCard = label === 'Titan conversation' ? TITAN_CARD : card.id
      const beforeEpoch = epochs.get(recoveringCard)
      expect(beforeEpoch).toBeDefined()
      await othrys.restart()
      await appendRecords({
        session,
        records: [
          {
            type: 'assistant',
            content: 'Reply written after daemon restart',
          },
        ],
      })
      await until({
        what: 'the retained chat range after a new daemon epoch',
        check: async () => {
          const epoch = epochs.get(recoveringCard)

          if (epoch === undefined || epoch === beforeEpoch) {
            return false
          }

          return await conversation.getByText(
            'Reply written after daemon restart',
            { exact: true },
          ).count() === 1 && await conversation.getByText(
            'Reply in a dropped patch',
            { exact: true },
          ).count() === 1 && await conversation.getByText(
            'Reply after the dropped patch',
            { exact: true },
          ).count() === 1 && await conversation.locator('[data-entry-id]').count() >= loadedRows
        },
      })
      expect(await readingAnchor.evaluate(row => row.isConnected)).toBe(true)
      expect(Math.abs(
        await readingAnchor.evaluate(row => {
          const chat = row.closest('.chat-messages')!

          return row.getBoundingClientRect().top - chat.getBoundingClientRect().top
        }) - anchorBeforeRecovery,
      ))
        .toBeLessThanOrEqual(1)

      expect(await conversation.getByText('The transcript is unavailable').count()).toBe(0)
      await conversation.locator('..').getByRole(
        'button',
        { name: 'Jump to latest' },
      )
        .click()
      await nextFrames({
        page,
        count: ARRIVAL_FRAMES,
      })
      expect((await latestFrame({
        page,
        label,
      })).fromBottom).toBeLessThanOrEqual(1)
    }
  },
)

test.each([
  { target: 'Titan' },
  { target: 'worker' },
] as const)(
  'a $target sent message stays as one owner row while held and through its answer',
  async ({ target }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'lakes' })
    const compact = othrys.claude.plan({
      titan: titan.id,
      text: '/compact',
      compacting: true,
      hold: true,
    })
    onTestFinished(() => compact.release())
    let session = worker

    if (target === 'Titan') {
      session = await titan.chat({ text: '/compact' })
    } else {
      await titan.owner({
        args: [
          'reply',
          'lakes',
          '--text',
          '/compact',
        ],
      })
      await until({
        what: 'the worker to begin compaction',
        check: () => worker.received.some(text => text.endsWith('/compact')),
      })
    }

    const label = target === 'Titan' ? 'Titan conversation' : 'Task lakes conversation'
    const field = target === 'Titan' ? 'Reply to Titan' : 'Message worker'
    const answer = othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('List three lakes'),
      reply: 'Titicaca, Baikal and Victoria.',
      hold: true,
    })
    onTestFinished(() => answer.release())
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })

    if (target === 'worker') {
      await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
        'Task lakes',
        { exact: true },
      )
        .click()
    }

    const chat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: label },
    )
    await chat.waitFor()
    await page.evaluate(
      ({ label }) => {
        const counts: number[] = []
        Object.assign(
          window,
          { ownerRows: counts },
        )

        const frame = () => {
          const chat = document.querySelector(`[data-titan-workspace][data-active=true] [aria-label="${label}"]`)
          const rows = [...chat?.querySelectorAll('[data-entry-id][aria-label="You"]') ?? []]
          counts.push(rows.filter(row => row.textContent?.includes('List three lakes')).length)
          requestAnimationFrame(frame)
        }

        requestAnimationFrame(frame)
      },
      { label },
    )
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      { name: field },
    )
      .fill('List three lakes')
    await page.keyboard.press('Enter')
    await chat.getByText(
      'List three lakes',
      { exact: true },
    ).waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(session.received.some(text => text.includes('List three lakes'))).toBe(false)
    compact.release()
    await until({
      what: 'the agent to take the message',
      check: () => session.received.some(text => text.includes('List three lakes')),
    })
    expect(await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: label },
    )
      .locator('[data-entry-id][aria-label="You"]')
      .filter({ hasText: 'List three lakes' })
      .count()).toBe(1)
    answer.release()
    await chat.getByText('Titicaca, Baikal and Victoria.').filter({ visible: true })
      .waitFor()
    await nextFrames({
      page,
      count: ARRIVAL_FRAMES,
    })
    const counts = await page.evaluate(() => (window as unknown as { ownerRows: number[] })
      .ownerRows)
    const sent = counts.findIndex(count => count > 0)
    expect(sent).toBeGreaterThanOrEqual(0)
    expect(new Set(counts.slice(sent))).toEqual(new Set([1]))
  },
)

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
] as const)(
  '$harness sends join running turns, Stop Titan leaves the worker running, Stop adds no text and Stop everything records its pause',
  async ({ harness }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({
      key: 'interrupt',
      harness,
    })
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness })],
    })
    socket.close()
    const turn = othrys[harness].plan({
      titan: titan.id,
      text: 'Keep working',
      partial: 'Working on it',
      hold: true,
      folds: true,
    })
    const titanSession = await titan.chat({ text: 'Keep working' })
    const workerTurn = othrys[harness].plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep working too'),
      partial: 'Working too',
      hold: true,
      folds: true,
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'interrupt',
        '--harness',
        harness,
        '--text',
        'Keep working too',
      ],
    })
    onTestFinished(() => {
      turn.release()
      workerTurn.release()
    })
    await until({
      what: 'the worker to take its first held input',
      check: () => worker.received.some(input => input.includes('Keep working too')),
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
      'Task interrupt',
      { exact: true },
    )
      .click()

    for (const [
      field,
      chat,
      session,
      text,
      stop,
    ] of [
        [
          'Reply to Titan',
          'Titan conversation',
          titanSession,
          'Answer this instead',
          'Stop Titan',
        ],
        [
          'Message worker',
          'Task interrupt conversation',
          worker,
          'Answer this too',
          'Stop worker',
        ],
      ] as const) {
      const conversation = page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'region',
        { name: chat },
      )
      const answeredBeforeSend = session.answered
      await page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'textbox',
        {
          name: field,
          exact: true,
        },
      )
        .fill(text)
      await page.keyboard.press('Enter')
      await until({
        what: 'the new input to reach the running turn',
        check: () => session.received.some(input => input.includes(text)),
      })
      expect(session.answered).toBe(answeredBeforeSend)
      await conversation.getByText(
        text,
        { exact: true },
      ).waitFor()
      await nextFrames({
        page,
        count: ARRIVAL_FRAMES,
      })
      expect(await conversation.getByRole(
        'button',
        { name: 'Send now' },
      ).count()).toBe(0)
      expect(await conversation.locator('[aria-label="You"]').filter({ hasText: text })
        .count()).toBe(1)
      const rows = await conversation.locator('[data-entry-id]').count()
      const stopButton = page.locator('[data-titan-workspace][data-active=true] .composer').getByRole(
        'button',
        {
          name: stop,
          exact: true,
        },
      )
      await stopButton.click()
      await until({
        what: 'the stopped turn to end',
        check: () => session.answered === session.received.length,
      })
      await stopButton.waitFor({ state: 'hidden' })
      await nextFrames({
        page,
        count: SETTLING_FRAMES,
      })

      if (stop === 'Stop Titan') {
        expect(worker.closed).toBe(false)
        expect(worker.answered).toBeLessThan(worker.received.length)
        expect(loadTitan({ titanId: titan.id }).state.pause).toBeUndefined()
      }

      expect(await conversation.locator('[data-entry-id]').count()).toBe(rows)
      expect(await conversation.locator('.chat-error').count()).toBe(0)
      expect(await conversation.locator('[aria-label="You"]').filter({ hasText: text })
        .count()).toBe(1)
    }

    const lastTurn = othrys[harness].plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Keep working once more'),
      partial: 'Working once more',
      hold: true,
    })
    onTestFinished(() => {
      lastTurn.release()
    })
    await titan.owner({
      args: [
        'task',
        'send',
        'interrupt',
        '--harness',
        harness,
        '--text',
        'Keep working once more',
      ],
    })
    await until({
      what: 'the worker to start the turn that Stop everything stops',
      check: () => worker.received.some(input => input.includes('Keep working once more')),
    })
    const titanChat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    await page.locator('header[aria-label="Othrys navigation"]').getByRole(
      'button',
      {
        name: 'Stop everything',
        exact: true,
      },
    )
      .click()
    await page.getByRole(
      'dialog',
      { name: 'Stop everything?' },
    ).getByRole(
      'button',
      {
        name: 'Stop everything',
        exact: true,
      },
    )
      .click()
    const pauseNotice = titanChat.getByRole(
      'separator',
      {
        name: 'Stopped by you',
        exact: true,
      },
    )
    await pauseNotice.waitFor()
    expect(await pauseNotice.count()).toBe(1)
    expect(loadTitan({ titanId: titan.id }).state.pause).toBeDefined()
    const workerChat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: 'Task interrupt conversation' },
    )
    const workerNotice = workerChat.getByRole(
      'separator',
      {
        name: 'Stopped by you',
        exact: true,
      },
    )
    await workerNotice.waitFor()
    expect(await workerNotice.count()).toBe(1)
    await page.reload()
    await pauseNotice.waitFor()
    expect(await pauseNotice.count()).toBe(1)
    await workerNotice.waitFor()
    expect(await workerNotice.count()).toBe(1)
    await page.locator('header[aria-label="Othrys navigation"]').getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    )
      .click()
    await page.getByRole(
      'dialog',
      { name: 'Resume everything?' },
    ).getByRole(
      'button',
      {
        name: 'Resume',
        exact: true,
      },
    )
      .click()
    const resumed = titanChat.getByRole(
      'separator',
      {
        name: 'Resumed',
        exact: true,
      },
    )
    const workerResumed = workerChat.getByRole(
      'separator',
      {
        name: 'Resumed',
        exact: true,
      },
    )
    await resumed.waitFor()
    await workerResumed.waitFor()
    await until({
      what: 'Titan to receive the Othrys resume recap',
      check: () => othrys[harness].sessions.some(session =>
        session.env.OTHRYS_TITAN === titan.id && session.env.OTHRYS_ACTOR === 'titan'
        && session.received.some(input => input.includes('Work resumed.'))),
    })
    await page.reload()
    await resumed.waitFor()
    await workerResumed.waitFor()
    expect(await resumed.count()).toBe(1)
    expect(await workerResumed.count()).toBe(1)
    expect(await titanChat.locator('[aria-label="You"]')
      .filter({ hasText: 'Work resumed.' })
      .count()).toBe(0)
  },
)

test(
  'a message still being sent when the page reloads reaches Titan once, whether or not the server had it',
  async () => {
    const titan = await othrys.titan()
    let losing: {
      text: string
      part: 'message' | 'answer'
      id?: string
      lost?: boolean
    } | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message)) as {
                id?: string
                name?: string
                args?: string[]
              }

              const target = losing
              const carriesText = target && sent.args?.some(arg => arg.includes(target.text))

              if (target && carriesText && !target.id && sent.name !== 'draft') {
                target.id = sent.id

                if (target.part === 'message') {
                  target.lost = true

                  return
                }
              }

              server.send(message)
            })
            server.onMessage(message => {
              const answer = JSON.parse(String(message)) as { id?: string }

              if (losing && !losing.lost && answer.id !== undefined && answer.id === losing.id) {
                losing.lost = true

                return
              }

              socket.send(message)
            })
          },
        )
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const composer = workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    const arrived = ({ text }: { text: string }) => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(received => received.includes(text)).length

    const send = async ({ text }: { text: string }) => {
      await composer.fill(text)
      await workspace.locator('[aria-label="Send reply"]:enabled').waitFor()
      await composer.press('Enter')
    }

    const texts = {
      message: 'The server never got this one',
      answer: 'The server had this one',
    }

    for (const part of [
      'message',
      'answer',
    ] as const) {
      const text = texts[part]
      losing = {
        text,
        part,
      }
      await send({ text })
      await until({
        what: `the ${part} to get lost`,
        check: () => losing?.lost === true,
      })
      await page.reload()
      await until({
        what: 'the message to reach Titan',
        check: () => arrived({ text }) > 0,
      })
    }

    await send({ text: 'Sent after both reloads' })
    await until({
      what: 'the next message to reach Titan',
      check: () => arrived({ text: 'Sent after both reloads' }) > 0,
    })

    for (const text of Object.values(texts)) {
      expect(arrived({ text })).toBe(1)
      expect(await workspace.locator('.message-row').filter({ hasText: text })
        .count()).toBe(1)
    }
  },
)

test.each([
  {
    target: 'Titan',
    retained: 31,
  },
  {
    target: 'worker',
    retained: 1,
  },
  {
    target: 'task-to-Titan',
    retained: 1,
  },
])(
  '$target retains every refused message through later sends and reload, and Retry keeps its recipient',
  async ({
    target,
    retained,
  }) => {
    const titan = await othrys.titan()

    if (target !== 'Titan') {
      await titan.startTask({ key: 'refused-recipient' })
    }

    if (target === 'task-to-Titan') {
      await titan.owner({
        args: [
          'send',
          '--task',
          'refused-recipient',
          '--to-owner',
          '--actor',
          'titan',
          '--text',
          'Which result do you prefer?',
        ],
      })
    }

    const prefix = 'Keep me until I am sent'
    const first = `${prefix} 0.`
    const reason = 'The recipient cannot take this now'
    let refusals = 0
    let releaseRetry: (() => void) | undefined
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const {
                id,
                scope,
                name,
                args,
              } = JSON.parse(String(message)) as {
                id?: string
                scope?: string
                name?: string
                args?: string[]
              }

              if (refusals < retained && name !== 'draft' && args?.some(arg => arg.includes(prefix))) {
                refusals += 1
                socket.send(JSON.stringify({
                  type: 'error',
                  scope,
                  id,
                  code: 'CONFLICT',
                  error: reason,
                  saved: false,
                }))

                return
              }

              if (target === 'task-to-Titan' && !releaseRetry && name !== 'draft'
                && args?.some(arg => arg.includes(prefix))) {
                releaseRetry = () => server.send(message)
                socket.send(JSON.stringify({
                  type: 'error',
                  scope,
                  id,
                  code: 'CHECKING',
                  error: 'Checking delivery',
                  saved: true,
                }))

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')

    if (target !== 'Titan') {
      await workspace.locator('[data-task]').getByText(
        'Task refused-recipient',
        { exact: true },
      )
        .click()
    }

    const chat = target === 'Titan' ? workspace.locator('.titan-chat') : workspace.locator('.task-chat')
    const fieldName = target === 'worker' ? 'Message worker' : target === 'Titan' ? 'Reply to Titan' : 'Message Titan'
    const field = chat.getByRole(
      'textbox',
      {
        name: fieldName,
        exact: true,
      },
    )
    const row = chat.locator('.message-row').filter({
      has: page.getByText(
        first,
        { exact: true },
      ),
    })
    const refused = row.getByRole('alert').filter({ hasText: reason })

    for (let index = 0; index < retained; index++) {
      const text = `${prefix} ${index}.`
      await field.fill(text)
      await page.keyboard.press('Enter')
      await chat.locator('.message-row').filter({
        has: page.getByText(
          text,
          { exact: true },
        ),
      })
        .getByRole('alert')
        .filter({ hasText: reason })
        .waitFor()
    }

    await expect.poll(() => page.getByText(
      reason,
      { exact: false },
    ).count()).toBe(retained)

    expect(await chat.locator('.message-row').filter({ hasText: prefix })
      .count()).toBe(retained)

    if (target === 'task-to-Titan') {
      expect(await workspace.locator('.titan-chat .message-row').filter({ hasText: prefix })
        .count()).toBe(0)
    }

    await page.reload()
    await refused.waitFor()
    expect(await chat.locator('.message-row').filter({ hasText: prefix })
      .count()).toBe(retained)

    if (target === 'task-to-Titan') {
      expect(await workspace.locator('.titan-chat .message-row').filter({ hasText: prefix })
        .count()).toBe(0)
    }

    const bubble = await row.locator('[data-entry-id]').elementHandle()
    expect.assert(bubble)
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).click()

    if (target === 'task-to-Titan') {
      await row.getByRole('status').filter({ hasText: 'Checking…' })
        .waitFor()
      await page.locator('[data-floating-card]').getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      )
        .click()
      await workspace.locator('[data-task]').getByText(
        'Task refused-recipient',
        { exact: true },
      )
        .click()
      await row.getByRole('status').filter({ hasText: 'Checking…' })
        .waitFor()
      expect(await row.getByRole('alert').count()).toBe(0)
      expect.assert(releaseRetry)
      releaseRetry()
    }

    const arrived = () => othrys.claude.sessions
      .filter(session => session.env.OTHRYS_TITAN === titan.id)
      .flatMap(session => session.received)
      .filter(received => received.includes(first)).length
    await until({
      what: 'the retried message to reach its recipient',
      check: () => arrived() > 0,
    })
    await refused.waitFor({ state: 'detached' })

    if (target !== 'task-to-Titan') {
      expect(await bubble.evaluate(node => node.isConnected)).toBe(true)
    }

    expect(await row.count()).toBe(1)
    expect(arrived()).toBe(1)
    const recipient = othrys.claude.sessions.find(session => session.env.OTHRYS_TITAN === titan.id
      && session.received.some(received => received.includes(first)))
    expect(recipient?.env.OTHRYS_ACTOR).toBe(target === 'worker' ? `worker:${recipient?.env.OTHRYS_TASK}` : 'titan')
  },
)

test.each([
  { target: 'Titan' },
  { target: 'worker' },
])(
  'a refused $target send shows its error on the same bubble, also after a reload, and Retry delivers the same id once',
  async ({ target }) => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'retry-input',
      harness: 'codex',
    })
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    socket.close()
    const text = `Retry the ${target} input`
    othrys.codex.plan({
      titan: titan.id,
      match: ({ text: input }) => input.includes(text),
      refuse: true,
    })

    let holdThreads = false
    let acceptedRetry = false
    const retryRequests = new Set<string>()
    let transmissions = 0
    let connection = 0
    const heldThreads: {
      connection: number
      release(): void
    }[] = []

    const releaseThreads = () => {
      holdThreads = false

      for (const held of heldThreads.splice(0)) {
        if (held.connection === connection) {
          held.release()
        }
      }
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const ownConnection = ++connection
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message)) as {
                id?: string
                name?: string
                args?: string[]
              }

              if (holdThreads && sent.id && sent.name !== 'draft' && sent.args?.some(arg => arg.includes(text))) {
                retryRequests.add(sent.id)
                transmissions++
              }

              server.send(message)
            })
            server.onMessage(message => {
              const received = JSON.parse(String(message)) as {
                type?: string
                id?: string
                thread?: unknown
                delta?: unknown
              }

              if (received.type === 'receipt' && received.id && retryRequests.has(received.id)) {
                acceptedRetry = true
              }

              const thread = received.type === 'thread' || received.type === 'thread.delta'
              || received.thread !== undefined || received.delta !== undefined

              if (holdThreads && thread) {
                heldThreads.push({
                  connection: ownConnection,
                  release: () => socket.send(message),
                })

                return
              }

              socket.send(message)
            })
          },
        )
      },
    })

    if (target === 'worker') {
      await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
        'Task retry-input',
        { exact: true },
      )
        .click()
    }

    const label = target === 'Titan' ? 'Titan conversation' : 'Task retry-input conversation'
    const field = target === 'Titan' ? 'Reply to Titan' : 'Message worker'
    const conversation = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'region',
      { name: label },
    )
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: field,
        exact: true,
      },
    )
      .fill(text)
    acceptedRetry = false
    holdThreads = true
    await page.keyboard.press('Enter')
    const row = conversation.locator('.message-row').filter({ hasText: text })
    await until({
      what: 'the initial refusal receipt to arrive before its thread entry',
      check: () => acceptedRetry,
    })
    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor()
    expect(await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).count()).toBe(0)
    releaseThreads()
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    expect(await row.getByRole('alert').textContent()).toContain('refused')
    const id = await row.locator('[data-entry-id]').getAttribute('data-entry-id')

    if (target === 'Titan') {
      await othrys.restart()
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).waitFor()
      expect(await row.getByRole('alert').textContent()).toContain('refused')
    }

    await page.reload()
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).waitFor()
    expect(await row.getByRole('alert').textContent()).toContain('refused')

    let bubble = await row.locator('[data-entry-id]').elementHandle()

    if (!bubble) {
      throw new Error('No sent bubble before Retry')
    }

    othrys.codex.plan({
      titan: titan.id,
      match: ({ text: input }) => input.includes(text),
      refuse: true,
      refusalReason: 'the app-server refused the retry',
    })
    acceptedRetry = false
    holdThreads = true
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).click()
    await until({
      what: 'the repeated refusal to reach the provider',
      check: () => othrys.codex.sessions.flatMap(session => session.received)
        .filter(input => input.includes(text)).length === 2,
    })
    await until({
      what: 'the refusal receipt to arrive before its thread update',
      check: () => acceptedRetry,
    })
    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor()
    expect(await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).count()).toBe(0)
    releaseThreads()

    await row.getByRole('alert').filter({ hasText: 'refused the retry' })
      .waitFor()
    expect(await bubble.evaluate(node => node.isConnected)).toBe(true)
    acceptedRetry = false
    holdThreads = true
    await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).click()
    await until({
      what: 'the Retry command receipt to arrive before its thread update',
      check: () => acceptedRetry,
    })
    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor()
    expect(await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).count()).toBe(0)
    const beforeReload = transmissions
    await page.reload()
    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor()
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: field,
        exact: true,
      },
    )
      .waitFor()
    await nextFrames({
      page,
      count: SETTLING_FRAMES,
    })
    expect(transmissions).toBe(beforeReload)
    expect(await row.getByRole(
      'button',
      {
        name: 'Retry',
        exact: true,
      },
    ).count()).toBe(0)
    expect(await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).count()).toBe(0)
    bubble = await row.locator('[data-entry-id]').elementHandle()
    expect.assert(bubble)
    releaseThreads()

    const expectedAttempts = 3
    await until({
      what: 'the successful Retry turn to finish',
      check: () => {
        const sessions = othrys.codex.sessions.filter(session => session.received
          .some(input => input.includes(text)))
        const attempts = sessions.flatMap(session => session.received)
          .filter(input => input.includes(text))
        const latest = sessions.at(-1)

        return attempts.length === expectedAttempts && latest?.answered === latest?.received.length
      },
    })
    expect(await bubble.evaluate(node => node.isConnected)).toBe(true)
    expect(await row.count()).toBe(1)
    expect(await row.locator('[data-entry-id]').getAttribute('data-entry-id')).toBe(id)
    await row.getByRole('alert').waitFor({ state: 'hidden' })
    const attempts = othrys.codex.sessions.flatMap(session => session.received)
      .filter(input => input.includes(text))
    expect(attempts).toHaveLength(expectedAttempts)
    expect(await row.locator('time').count()).toBe(1)
  },
)

test.each([
  { harness: 'claude' },
  { harness: 'codex' },
] as const)(
  '$harness native replies keep the same mounted row when saved, repeated and reloaded in either chat',
  async ({ harness }) => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'native-replies',
      harness,
    })
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness })],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
      'Task native-replies',
      { exact: true },
    )
      .click()
    const paragraph = `Native reply ${'all the recorded words survive. '.repeat(80)}`.trimEnd()
    const reply = `${paragraph}\n\n\`\`\`text\nEND_NATIVE_REPLY\n\`\`\``
    const identities: string[] = []

    const replyMetadata = async ({ bubble }: { bubble: Locator }) => {
      const row = bubble.locator('..')
      expect(await row.locator('time').count()).toBe(1)
      const at = await row.locator('time').getAttribute('datetime')
      expect.assert(at)
      expect(Number.isNaN(Date.parse(at))).toBe(false)
      expect(at).toBe(await bubble.locator('[data-message-at]').first()
        .getAttribute('data-message-at'))
      expect(await row.getByRole(
        'button',
        {
          name: 'Copy reply',
          exact: true,
        },
      ).isVisible()).toBe(true)
    }

    for (const scope of [
      'Titan conversation',
      'Task native-replies conversation',
    ]) {
      const conversation = page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'region',
        {
          name: scope,
          exact: true,
        },
      )

      const send = async ({ text }: { text: string }) => {
        if (scope === 'Titan conversation') {
          await titan.chat({ text })
        } else {
          await titan.owner({
            args: [
              'task',
              'send',
              'native-replies',
              '--harness',
              harness,
              '--text',
              text,
            ],
          })
        }
      }

      for (const text of [
        'First native request',
        'Second native request',
      ]) {
        const turn = othrys[harness].plan({
          titan: titan.id,
          match: ({ text: input }) => input.endsWith(text),
          reply,
          splitReply: true,
          partial: 'Native reply',
          hold: true,
        })
        onTestFinished(() => turn.release())
        await send({ text })
        const partial = conversation.locator('[data-entry-id][data-streaming]').filter({ hasText: 'Native reply' })
        await partial.waitFor()
        await replyMetadata({ bubble: partial })
        const id = await partial.getAttribute('data-entry-id')
        expect(id).toBeTruthy()
        expect(identities).not.toContain(id)
        identities.push(id!)
        const mounted = await partial.elementHandle()
        turn.release()
        const saved = conversation.locator(`[data-entry-id="${id}"]`)
        await saved.getByText(
          paragraph,
          { exact: true },
        ).waitFor()
        expect((await saved.locator('pre code').textContent())?.trim()).toBe('END_NATIVE_REPLY')
        await until({
          what: 'the native reply to settle under its mounted key',
          check: async () => await saved.getAttribute('data-streaming') === null,
        })
        expect(await mounted.evaluate(({ isConnected }) => isConnected)).toBe(true)
        await replyMetadata({ bubble: saved })
        const copies = conversation.locator('[data-entry-id]').filter({ hasText: paragraph })
        const perTurn = harness === 'claude' ? 2 : 1
        expect(await copies.count()).toBe((text === 'First native request' ? 1 : 2) * perTurn)

        if (harness === 'claude') {
          const copiedIds: string[] = []

          for (const row of await copies.all()) {
            copiedIds.push((await row.getAttribute('data-entry-id'))!)
          }

          expect(new Set(copiedIds).size).toBe(copiedIds.length)
          identities.push(...copiedIds.filter(key => !identities.includes(key)))
        }

        expect(await conversation.getByText(
          text,
          { exact: true },
        ).count()).toBe(1)
      }
    }

    await page.reload()

    for (const id of identities) {
      await page.locator(`[data-titan-workspace][data-active=true] [data-entry-id="${id}"]`)
        .getByText(
          paragraph,
          { exact: true },
        )
        .waitFor()
      await replyMetadata({
        bubble: page.locator(`[data-titan-workspace][data-active=true] [data-entry-id="${id}"]`),
      })
      expect((await page.locator(`[data-titan-workspace][data-active=true] [data-entry-id="${id}"] pre code`)
        .textContent())?.trim()).toBe('END_NATIVE_REPLY')
    }

    socket.close()
  },
)

test(
  'a comment typed over a selected reply goes out with the next message, removing one keeps focus in the chat, and Mod+L reaches the composer from anywhere',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'Say something',
      reply: 'Here is the reply to read.',
    })
    const session = await titan.chat({ text: 'Say something' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const reply = workspace.getByText(
      'Here is the reply to read.',
      { exact: true },
    )
    await reply.waitFor()
    const broadFocusSelectors = await page.evaluate(() => {
      const selectors: string[] = []

      const visit = ({ rules }: { rules: CSSRuleList }) => {
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) {
            const selector = rule.selectorText
            const traceCopy = selector.includes('.trace-copy') || selector.includes('.group\\/trace')
            const disclosureChevron = selector.includes('.disclosure-chevron')
            const compoundFocus = /:(?:is|has)\([^)]*:focus-within/.test(selector)

            if ((traceCopy || disclosureChevron) && compoundFocus) {
              selectors.push(selector)
            }
          }

          if ('cssRules' in rule) {
            visit({ rules: (rule as CSSGroupingRule).cssRules })
          }
        }
      }

      for (const sheet of document.styleSheets) {
        visit({ rules: sheet.cssRules })
      }

      return selectors
    })
    // These compound focus selectors make WebKit walk the full chat before focus lands.
    expect(broadFocusSelectors).toEqual([])
    const composer = workspace.getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    const composerFocus = () => composer.evaluate(field => {
      const selection = getSelection()!
      const before = document.createRange()
      before.setStart(
        field,
        0,
      )
      before.setEnd(
        selection.focusNode!,
        selection.focusOffset,
      )

      return {
        focused: field === document.activeElement,
        caret: before.toString().length,
      }
    })
    await composer.fill('Draft')
    await composer.evaluate(field => getSelection()?.collapse(
      field,
      0,
    ))
    const note = workspace.getByRole(
      'textbox',
      {
        name: 'Comment on selected text',
        exact: true,
      },
    )

    const selectReply = async () => {
      const line = await reply.boundingBox()

      if (!line) {
        throw new Error('The reply has no box on screen')
      }

      const middle = line.y + line.height / 2
      await page.mouse.move(
        line.x + 1,
        middle,
      )
      await page.mouse.down()
      await page.mouse.move(
        line.x + line.width - 1,
        middle,
        { steps: 4 },
      )
      await page.mouse.up()
      await workspace.getByRole(
        'button',
        {
          name: 'Comment on selection',
          exact: true,
        },
      ).waitFor()
    }

    await selectReply()
    await page.keyboard.type('dropped')
    await workspace.getByRole(
      'button',
      {
        name: 'Remove comment',
        exact: true,
      },
    ).press('Enter')
    await note.waitFor({ state: 'detached' })
    expect(await workspace.getByRole(
      'document',
      {
        name: 'Messages',
        exact: true,
      },
    ).evaluate(list => list === document.activeElement)).toBe(true)
    await selectReply()
    await page.keyboard.type('looks right')
    expect(await note.textContent()).toBe('looks right')
    await page.keyboard.press('ControlOrMeta+l')
    expect(await composerFocus()).toEqual({
      focused: true,
      caret: 'Draft'.length,
    })
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+l')
    expect(await composerFocus()).toEqual({
      focused: true,
      caret: 'Draft'.length,
    })
    await page.keyboard.press('Enter')
    await until({
      what: 'the comment to go out with the message',
      check: () => session.received.some(text => text.includes('> Here is the reply to read.')
        && text.includes('looks right') && text.includes('Draft') && !text.includes('dropped')),
    })
  },
)

test(
  'a chat read cut by a dropped socket reads again on reconnect and never shows an error in the chat',
  async () => {
    const titan = await titanWithLongConversation({ exchanges: 2 })
    let cut = false
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => {
          const shown: string[] = []
          Object.assign(
            window,
            { chatErrors: shown },
          )
          new MutationObserver(() => {
            for (const error of document.querySelectorAll('.chat-error')) {
              shown.push(error.textContent ?? '')
            }
          }).observe(
            document,
            {
              subtree: true,
              childList: true,
              characterData: true,
            },
          )
        })
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const sent = JSON.parse(String(message)) as {
                name?: string
                args?: string[]
              }

              if (!cut && sent.name === 'thread' && sent.args?.[0] === TITAN_CARD) {
                cut = true
                server.close()
                void socket.close()

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    await shownText({
      page,
      chat: 'Titan conversation',
      text: 'answer 2',
    })
    expect(cut).toBe(true)
    const shown = await page.evaluate(() =>
      (window as unknown as { chatErrors: string[] }).chatErrors)
    expect(shown).toEqual([])
  },
)

test(
  'a reply copy button reports failure and confirms a successful retry',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'Say something to copy',
      reply: 'A reply to copy.',
    })
    await titan.chat({ text: 'Say something to copy' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(
          navigator,
          'clipboard',
          {
            configurable: true,
            value: undefined,
          },
        ))
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const copy = workspace.getByRole(
      'button',
      { name: /^(Copy reply|Could not copy)$/ },
    )
    await copy.click()
    await workspace.getByRole(
      'button',
      { name: 'Could not copy' },
    ).waitFor({ timeout: 5000 })
    await page.evaluate(() => {
      const clipboard = new DataTransfer()
      Object.defineProperty(
        navigator,
        'clipboard',
        {
          value: {
            writeText: clipboard.setData.bind(
              clipboard,
              'text/plain',
            ),
            readText: () => Promise.resolve(clipboard.getData('text/plain')),
          },
        },
      )
    })
    await copy.click()
    await workspace.getByRole(
      'button',
      { name: 'Copied' },
    ).waitFor({ timeout: 5000 })
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('A reply to copy.')
  },
)

const recordClipboard = async ({ page }: { page: Page }) => {
  await page.addInitScript(() => Object.defineProperty(
    navigator,
    'clipboard',
    {
      value: {
        // eslint-disable-next-line othrys/object-params -- The Clipboard API owns this signature.
        writeText: async (text: string) => {
          document.body.dataset.pasted = text
        },
        // eslint-disable-next-line othrys/object-params -- The Clipboard API owns this signature.
        write: async (items: ClipboardItem[]) => {
          const [item] = items

          if (!item) {
            throw new Error('No clipboard item was supplied.')
          }

          const blob = await item.getType('text/plain')
          document.body.dataset.pasted = await blob.text()
        },
      },
    },
  ))
}

test(
  'a closed tool row copies its command, not the tool name',
  async () => {
    const titan = await othrys.titan()
    await setFocusMode({
      titan,
      on: false,
    })
    onTestFinished(async () => {
      await setFocusMode({
        titan,
        on: true,
      })
    })
    const session = await titan.chat({ text: 'Run it' })
    await until({
      what: 'Titan to finish its first reply',
      check: () => session.answered === session.received.length,
    })
    await appendToolCalls({
      session,
      tools: 1,
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: recordClipboard,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    await workspace.locator('.turn-actions > .disclosure > summary').click()
    const tool = workspace.locator('details[data-progress-kind=tool]')
    await tool.getByRole(
      'button',
      {
        name: 'Copy',
        exact: true,
      },
    ).click()
    await tool.getByRole(
      'button',
      {
        name: 'Copied',
        exact: true,
      },
    ).waitFor()
    await expect.poll(() => page.evaluate(() => document.body.dataset.pasted)).toBe('echo 0')
  },
)

const numberedLines = ({ name }: { name: string }) => Array.from(
  { length: 12 },
  (
    _,
    line,
  ) => `${name} line ${line + 1}`,
)

test(
  'a sent reply with comments to two messages and Titan’s earlier messages in a turn show in full, and copy keeps the original text',
  async () => {
    const titan = await othrys.titan()
    const comment = ({
      messageId,
      lines,
    }: {
      messageId: string
      lines: string[]
    }) => ({
      id: `comment-${messageId}`,
      messageId,
      reference: `claude-code:session:${messageId}`,
      block: 0,
      offset: 0,
      quote: `Quote from message ${messageId}`,
      text: lines.join('\n\n'),
      at: `2026-12-23T18:51:${messageId}.930Z`,
    })
    const first = numberedLines({ name: 'First' })
    const second = numberedLines({ name: 'Second' })
    const message = numberedLines({ name: 'Message' })
    const text = commentReply({
      draft: message.join('\n\n'),
      titanId: titan.id,
      comments: [
        comment({
          messageId: '12',
          lines: first,
        }),
        comment({
          messageId: '34',
          lines: second,
        }),
      ],
    })
    const session = await titan.chat({ text })
    await until({
      what: 'Titan to answer the comments',
      check: () => session.answered === session.received.length,
    })
    const earlier = numberedLines({ name: 'Earlier' })
    await appendRecords({
      session,
      records: [
        {
          type: 'assistant',
          content: earlier.join('\n\n'),
        },
        {
          type: 'assistant',
          content: 'All done',
        },
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      beforeLoad: recordClipboard,
    })
    const conversation = page.locator(`[data-titan-workspace="${titan.id}"]`).getByRole(
      'region',
      { name: 'Titan conversation' },
    )
    await conversation.getByText(
      'All done',
      { exact: true },
    ).waitFor()
    await conversation.locator('.turn-actions > .disclosure > summary').last()
      .click()

    for (const line of [
      ...first,
      ...second,
      ...message,
      ...earlier,
    ]) {
      await conversation.getByText(
        line,
        { exact: true },
      ).waitFor()
    }

    expect(await conversation.getByRole(
      'button',
      { name: 'Show more' },
    ).count()).toBe(0)
    expect(await conversation.getByText(/^(2 comments:|Comment \d|Message$)/).count()).toBe(0)

    await conversation.getByRole(
      'button',
      { name: 'Copy message' },
    ).click()
    await expect.poll(() => page.evaluate(() => document.body.dataset.pasted)).toBe(text)
  },
)

test.for([
  {
    device: 'desktop',
    viewport: {
      width: 1440,
      height: 900,
    },
    touch: false,
    gutter: 24,
  },
  {
    device: 'phone',
    viewport: PHONE,
    touch: true,
    gutter: 12,
  },
])(
  '$device: an empty task keeps its prompt in the composer and becomes the worker conversation',
  async ({
    viewport,
    touch,
    gutter,
  }) => {
    const titan = await othrys.titan()
    const key = 'first-conversation'
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        key,
        '--title',
        'Plan the price card',
      ],
    })
    const task = await titan.task({ key })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
      reducedMotion: true,
    })
    const titanChat = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'complementary',
      { name: 'Titan’s chat' },
    )
    await titanChat.getByText(
      'What are we working on?',
      { exact: true },
    ).waitFor()
    await page.locator(`[data-task="${task.id}"] .card-open`).click()
    const card = page.locator(`[data-floating-card="${task.id}"]`)

    if (touch) {
      await card.getByRole(
        'tab',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    const workerChat = card.getByRole(
      'region',
      { name: 'Worker chat for Plan the price card' },
    )
    const prompt = workerChat.getByText(
      'What should the agent do first?',
      { exact: true },
    )
    expect(await prompt.count()).toBe(0)
    expect(await workerChat.getByText(
      'Messages with your worker appear here.',
      { exact: true },
    ).count()).toBe(0)
    const firstField = workerChat.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    expect(await firstField.getAttribute('data-placeholder')).toBe('What should the agent do first?')
    const instructions = 'Keep the monthly price beside the plan name.'
    const reply = 'I will keep the monthly price beside the plan name.'
    othrys.claude.plan({
      titan: titan.id,
      text: instructions,
      reply: `${reply}\n\n${'The billing period stays beside the price. '.repeat(80)}`,
    })
    await workerChat.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    ).fill(instructions)
    await workerChat.getByRole(
      'button',
      {
        name: 'Send to worker',
        exact: true,
      },
    ).click()
    await workerChat.getByText(
      reply,
      { exact: true },
    ).waitFor()
    await prompt.waitFor({ state: 'detached' })
    await workerChat.locator('[data-streaming]').waitFor({ state: 'detached' })
    const layout = await workerChat.evaluate(element => {
      const host = element.closest<HTMLElement>('[data-floating-card]')!
      const shell = host.querySelector<HTMLElement>('.card')!
      const messages = element.querySelector<HTMLElement>('.chat-messages')!
      const composer = element.querySelector<HTMLElement>('.composer')!
      const paragraph = element.querySelector<HTMLElement>('.message:not(.mine) p')!
      const outside = host.getBoundingClientRect()
      const field = composer.getBoundingClientRect()
      const words = paragraph.getBoundingClientRect()

      return {
        border: shell.clientLeft,
        scrollbar: (messages.offsetWidth - messages.clientWidth) / 2,
        reading: words.left - outside.left,
        title: shell.querySelector<HTMLElement>('.card-title-row')!.getBoundingClientRect().left - outside.left,
        state: shell.querySelector<HTMLElement>('[data-card-header]')!.firstElementChild!.getBoundingClientRect().left - outside.left,
        composerLeft: field.left - outside.left,
        composerRight: outside.right - field.right,
        bottom: outside.bottom - field.bottom,
        scrolls: messages.scrollHeight > messages.clientHeight,
        overflows: messages.scrollWidth > messages.clientWidth,
      }
    })
    const inset = gutter + layout.scrollbar + layout.border
    expect(layout.scrolls).toBe(true)
    expect(layout.overflows).toBe(false)
    expect(layout.reading).toBe(inset)
    expect(layout.title).toBe(inset)
    expect(layout.state).toBe(inset)
    expect(layout.composerLeft).toBe(inset)
    expect(layout.composerRight).toBe(inset)
    expect(layout.bottom).toBe(12 + layout.border)
    expect(await workerChat.getByText(
      instructions,
      { exact: true },
    ).count()).toBe(1)
  },
)

test.each([
  {
    viewport: {
      width: 1440,
      height: 900,
    },
    touch: false,
  },
  {
    viewport: PHONE,
    touch: true,
  },
])(
  'both chats render a whole answer with the same typography at $viewport.width pixels',
  async ({
    viewport,
    touch,
  }) => {
    const titan = await othrys.titan()
    await setFocusMode({
      titan,
      on: false,
    })
    onTestFinished(async () => {
      await setFocusMode({
        titan,
        on: true,
      })
    })
    const { worker } = await titan.startTask({ key: 'same-answer' })
    const main = await titan.chat({ text: 'Compare the two answers' })
    await until({
      what: 'both initial turns to finish',
      check: () => worker.answered === worker.received.length
        && main.answered === main.received.length,
    })
    const answer = [
      'First paragraph of the same answer.',
      'Second paragraph with `inline code`.',
      '## A heading',
      '- First item\n- Second item',
      '1. One\n2. Two',
      '> A quoted line',
      '```ts\nconst price = 12\n```',
      '| Plan | Price |\n| --- | --- |\n| Monthly | 12 |',
    ].join('\n\n')

    for (const session of [
      main,
      worker,
    ]) {
      await appendRecords({
        session,
        records: [
          {
            type: 'assistant',
            content: answer,
          },
        ],
      })
      await appendToolCalls({
        session,
        tools: 1,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
      touch,
      reducedMotion: true,
    })
    await page.locator('[data-titan-workspace][data-active=true] [data-task]').getByText(
      'Task same-answer',
      { exact: true },
    )
      .click()
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const card = workspace.locator('[data-floating-card]')

    if (touch) {
      await card.getByRole(
        'tab',
        {
          name: 'Chat',
          exact: true,
        },
      ).click()
    }

    const chats = [
      workspace.locator('.titan-chat'),
      card.locator('.task-chat'),
    ]

    for (const chat of chats) {
      await chat.getByText(
        'First paragraph of the same answer.',
        { exact: true },
      ).waitFor({ state: 'attached' })
      const fold = chat.locator('.turn-actions > .disclosure > summary').last()
      await fold.evaluate(element => {
        (element.parentElement as HTMLDetailsElement).open = true
      })
      await chat.locator('details[data-progress-kind=tool] > summary').first()
        .waitFor({ state: 'attached' })
    }

    const styles = await page.evaluate(() => {
      const measure = ({ selector }: { selector: string }) => {
        const workspace = document.querySelector<HTMLElement>('[data-titan-workspace][data-active=true]')!
        const chat = workspace.querySelector<HTMLElement>(selector)!
        const answer = [...chat.querySelectorAll<HTMLElement>('.markdown')].find(element => element.textContent?.includes('First paragraph of the same answer.'))!
        answer.style.width = '260px'
        const selectors = [
          'p',
          'h2',
          'ul',
          'ol',
          'li',
          'blockquote',
          'code',
          'pre',
          '.code-block',
          '.markdown-table',
          'table',
          'th',
          'td',
        ]
        const properties = [
          'fontFamily',
          'fontSize',
          'fontWeight',
          'lineHeight',
          'marginTop',
          'marginBottom',
          'paddingTop',
          'paddingBottom',
          'paddingLeft',
          'paddingRight',
          'borderSpacing',
        ] as const
        const elements = selectors.map(selector => {
          const matches = [...answer.querySelectorAll<HTMLElement>(selector)]

          return {
            selector,
            styles: matches.map(element => {
              const style = getComputedStyle(element)

              return Object.fromEntries(properties.map(property => [
                property,
                style[property],
              ]))
            }),
          }
        })
        const tool = chat.querySelector<HTMLElement>('details[data-progress-kind=tool] > summary')!
        const style = getComputedStyle(tool)

        return {
          elements,
          tool: Object.fromEntries(properties.map(property => [
            property,
            style[property],
          ])),
        }
      }

      return {
        titan: measure({ selector: '.titan-chat' }),
        task: measure({ selector: '.task-chat' }),
      }
    })
    expect(styles.task).toEqual(styles.titan)
    expect(styles.titan.elements.every(element => element.styles.length > 0)).toBe(true)
  },
)

test.each([
  {
    target: 'Titan',
    priorRefusal: false,
    refuseRestored: true,
  },
  {
    target: 'Titan',
    priorRefusal: false,
  },
  {
    target: 'worker',
    priorRefusal: false,
  },
  {
    target: 'Titan',
    priorRefusal: true,
  },
  {
    target: 'worker',
    priorRefusal: true,
  },
])(
  '$target keeps an uncertain message protected until its receipt arrives (prior refusal: $priorRefusal, restored refusal: $refuseRestored)',
  async ({
    target,
    priorRefusal,
    refuseRestored = false,
  }) => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'checking-input',
      harness: 'codex',
    })
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    socket.close()
    const text = `Uncertain delivery to ${target}`
    let checking = !priorRefusal
    let heldSends = 0
    let release: (() => void) | undefined

    if (priorRefusal) {
      othrys.codex.plan({
        titan: titan.id,
        match: ({ text: input }) => input.includes(text),
        refuse: true,
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const {
                id,
                scope,
                name,
                args,
              } = JSON.parse(String(message)) as {
                id?: string
                scope?: string
                name?: string
                args?: string[]
              }

              if (checking && name !== 'draft' && args?.some(arg => arg.includes(text))) {
                heldSends++

                release = () => {
                  checking = false

                  if (refuseRestored) {
                    socket.send(JSON.stringify({
                      type: 'error',
                      scope,
                      id,
                      code: 'CONFLICT',
                      error: 'The restored message cannot be delivered',
                      saved: false,
                    }))
                  } else {
                    server.send(message)
                  }
                }

                socket.send(JSON.stringify({
                  type: 'error',
                  scope,
                  id,
                  code: 'CHECKING',
                  error: 'Checking delivery',
                  saved: true,
                }))

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')

    if (target === 'worker') {
      await workspace.locator('[data-task]').getByText(
        'Task checking-input',
        { exact: true },
      )
        .click()
    }

    const chat = target === 'Titan' ? workspace.locator('.titan-chat') : workspace.locator('.task-chat')
    await chat.getByRole(
      'textbox',
      {
        name: target === 'Titan' ? 'Reply to Titan' : 'Message worker',
        exact: true,
      },
    ).fill(text)
    await page.keyboard.press('Enter')
    const row = chat.locator('.message-row').filter({ hasText: text })

    if (priorRefusal) {
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).waitFor()
      checking = true
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).click()
      await row.getByRole('status').filter({ hasText: 'Checking…' })
        .waitFor()
      await page.reload()
    }

    if (refuseRestored) {
      await row.getByRole('status').filter({ hasText: 'Checking…' })
        .waitFor()
      await page.reload()
      await until({
        what: 'the restored send to reach the connection',
        check: () => heldSends >= 2,
      })
    }

    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor()
    expect(await row.getByRole('alert').count()).toBe(0)
    expect(await row.getByRole(
      'button',
      {
        name: 'Remove message',
        exact: true,
      },
    ).count()).toBe(0)
    const bubble = await row.locator('[data-entry-id]').elementHandle()
    expect.assert(bubble)
    expect.assert(release)
    release()

    if (refuseRestored) {
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).waitFor()
      await row.getByRole(
        'button',
        {
          name: 'Remove message',
          exact: true,
        },
      ).waitFor()
      await expect.poll(() => page.getByText(
        'The restored message cannot be delivered',
        { exact: false },
      ).count()).toBe(1)
      expect(await bubble.evaluate(element => element.isConnected)).toBe(true)

      return
    }

    const received = () => othrys.codex.sessions.filter(session =>
      session.env.OTHRYS_TITAN === titan.id
      && (target === 'Titan' ? session.env.OTHRYS_ACTOR === 'titan' : session.env.OTHRYS_ACTOR?.startsWith('worker:')))
      .flatMap(session => session.received)
      .filter(input => input.includes(text)).length
    await until({
      what: 'the checked message to arrive',
      check: () => received() === (priorRefusal ? 2 : 1),
    })
    await row.getByRole('status').filter({ hasText: 'Checking…' })
      .waitFor({ state: 'detached' })
    expect(await bubble.evaluate(element => element.isConnected)).toBe(true)
    expect(await row.count()).toBe(1)
  },
)

test.each([
  {
    target: 'Titan',
    failure: 'before recording',
  },
  {
    target: 'worker',
    failure: 'before recording',
  },
  {
    target: 'Titan',
    failure: 'provider refusal',
  },
  {
    target: 'worker',
    failure: 'provider refusal',
  },
])(
  '$target: Remove recovers an empty composer, keeps a newer draft and survives reload after $failure',
  async ({
    target,
    failure,
  }) => {
    const titan = await othrys.titan()
    await titan.startTask({
      key: 'removed-input',
      harness: 'codex',
    })
    const socket = await titan.page()
    await socket.send({
      name: 'titan-agent',
      args: [JSON.stringify({ harness: 'codex' })],
    })
    socket.close()
    const prefix = `Undeliverable ${target} message`
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
      beforeLoad: async ({ page }) => {
        if (failure !== 'before recording') {
          return
        }

        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            socket.onMessage(message => {
              const {
                id,
                scope,
                name,
                args,
              } = JSON.parse(String(message)) as {
                id?: string
                scope?: string
                name?: string
                args?: string[]
              }

              if ((name === 'task' && args?.[0] === 'rename') || (name !== 'draft' && args?.some(arg => arg.includes(prefix)))) {
                socket.send(JSON.stringify({
                  type: 'error',
                  scope,
                  id,
                  code: 'CONFLICT',
                  error: 'This message cannot be delivered',
                  saved: false,
                }))

                return
              }

              server.send(message)
            })
          },
        )
      },
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')

    if (target === 'worker') {
      await workspace.locator('[data-task]').getByText(
        'Task removed-input',
        { exact: true },
      )
        .click()
    }

    const chat = target === 'Titan' ? workspace.locator('.titan-chat') : workspace.locator('.task-chat')
    const field = chat.getByRole(
      'textbox',
      {
        name: target === 'Titan' ? 'Reply to Titan' : 'Message worker',
        exact: true,
      },
    )
    const newer = 'Keep these newer notes'

    for (const suffix of [
      'recover',
      'discard',
    ]) {
      const text = `${prefix}: ${suffix}`

      if (failure === 'provider refusal') {
        othrys.codex.plan({
          titan: titan.id,
          match: ({ text: input }) => input.includes(text),
          refuse: true,
          refusalReason: 'This message cannot be delivered',
        })
      }

      await field.fill(text)
      await page.keyboard.press('Enter')
      const row = chat.locator('.message-row').filter({
        has: page.getByText(
          text,
          { exact: true },
        ),
      })
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).waitFor()
      await expect.poll(() => page.getByText(
        'This message cannot be delivered',
        { exact: false },
      ).count()).toBe(1)
      await page.reload()
      await row.getByRole(
        'button',
        {
          name: 'Retry',
          exact: true,
        },
      ).waitFor()

      if (failure === 'provider refusal') {
        othrys.codex.plan({
          titan: titan.id,
          match: ({ text: input }) => input.includes(text),
          refuse: true,
          refusalReason: 'the retry also cannot be delivered',
        })
        await row.getByRole(
          'button',
          {
            name: 'Retry',
            exact: true,
          },
        ).click()
        await row.getByRole('alert').filter({ hasText: 'the retry also cannot be delivered' })
          .waitFor()
        await expect.poll(() => page.getByText(
          'the retry also cannot be delivered',
          { exact: false },
        ).count()).toBe(1)
      }

      if (suffix === 'discard') {
        await field.fill(newer)
      }

      await row.getByRole(
        'button',
        {
          name: 'Remove message',
          exact: true,
        },
      ).click()
      await row.waitFor({ state: 'detached' })
      await expect.poll(() => field.textContent()).toBe(suffix === 'recover' ? text : newer)

      if (failure === 'provider refusal' && suffix === 'recover') {
        await othrys.restart()
      }

      await page.reload()
      await field.waitFor()
      expect(await row.count()).toBe(0)
      await expect.poll(() => field.textContent()).toBe(suffix === 'recover' ? text : newer)
    }

    if (failure === 'before recording' && target === 'worker') {
      await workspace.locator('[data-floating-card] .card-open').getByText(
        'Task removed-input',
        { exact: true },
      )
        .click()
      const title = workspace.getByRole(
        'textbox',
        {
          name: 'Task title',
          exact: true,
        },
      )
      await title.fill('Title refused separately')
      await title.press('Enter')
      await workspace.locator('.error-banner').getByText(
        'This message cannot be delivered',
        { exact: false },
      )
        .waitFor()
      expect(await chat.locator('.message-row [role=alert]').count()).toBe(0)
    }

    if (failure === 'before recording') {
      const received = othrys.codex.sessions
        .filter(session => session.env.OTHRYS_TITAN === titan.id)
        .flatMap(session => session.received)
        .filter(text => text.includes(prefix))
      expect(received).toHaveLength(0)
    }
  },
)

test.each([
  {
    width: 1440,
    touch: false,
  },
  {
    width: 390,
    touch: true,
  },
])(
  'an open labelled card has one ground through its summary, chat and fades at $width pixels',
  async ({
    width,
    touch,
  }) => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'labelled-chat' })
    await appendRecords({
      session: worker,
      records: [
        {
          type: 'assistant',
          content: 'A readable answer.\n\n'.repeat(80),
        },
      ],
    })
    const task = await titan.task({ key: 'labelled-chat' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width,
        height: 900,
      },
      touch,
      reducedMotion: true,
    })
    const workspace = page.locator('[data-titan-workspace][data-active=true]')
    const closed = workspace.locator(`[data-task="${task.id}"]:not([data-floating-card] *)`)
    const opened = workspace.locator(`[data-floating-card="${task.id}"]`)
    const colors: (SavedLabelColor['color'] | undefined)[] = [
      'gold',
      'blue',
      'rose',
      undefined,
    ]

    for (const color of colors) {
      const label = color ? `${color} project` : undefined
      await withWriter({
        titanId: titan.id,
        fn: ({ writer }) => {
          const event: TitanEvent = {
            v: 1,
            id: crypto.randomUUID(),
            seq: writer.state.seq + 1,
            at: '2026-12-28T04:30:00Z',
            actor: 'owner',
            cardId: task.id,
            type: 'task.edited',
            data: {
              key: task.key,
              tags: label ? [label] : [],
            },
          }

          if (label && color) {
            event.labelColors = [
              {
                label,
                color,
              },
            ]
          }

          writer.append({ event })
        },
      })
      await expect.poll(() => closed.getAttribute('data-label-color')).toBe(color ?? null)
      await closed.getByRole(
        'button',
        {
          name: 'Task labelled-chat',
          exact: true,
        },
      ).click()
      const card = opened.locator('.card')
      const chat = opened.locator('.task-chat')

      if (touch) {
        await opened.getByRole(
          'tab',
          {
            name: 'Chat',
            exact: true,
          },
        ).click()
      }

      for (const theme of [
        'light',
        'dark',
      ]) {
        await page.evaluate(
          theme => document.documentElement.setAttribute(
            'data-theme',
            theme,
          ),
          theme,
        )
        await chat.waitFor()
        await chat.locator('.chat-messages').evaluate(element => element.scrollTop = 0)
        await expect.poll(() => opened.locator('.chat-fade').count()).toBe(1)
        const grounds = await card.evaluate(element => {
          const chat = element.querySelector<HTMLElement>('.task-chat')!
          const fade = element.querySelector<HTMLElement>('.chat-fade')!
          const background = getComputedStyle(chat).backgroundColor

          return {
            card: getComputedStyle(element).backgroundColor,
            chat: background,
            actions: getComputedStyle(element.querySelector('.card-actions-trigger')!).backgroundColor,
            fade: getComputedStyle(fade).backgroundImage,
          }
        })
        expect(grounds.card).toBe(grounds.chat)
        expect(grounds.actions).toBe(grounds.card)
        expect(grounds.fade).toContain(grounds.chat)
        expect(grounds.chat).not.toBe('rgba(0, 0, 0, 0)')
      }

      await opened.getByRole(
        'button',
        {
          name: 'Close',
          exact: true,
        },
      ).click()
    }
  },
)

// Runs for: apps/server/chat, apps/server/diagnostics, apps/web/src/chat
// Holds: the page logs how long an opened Titan chat took to paint its latest reply, on load and on switching Titans.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { logsDir } from '#diagnostics/diagnostics.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { nextFrames, openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const opens = ({ titanId }: { titanId: string }) => readdirSync(logsDir())
  .filter(file => file.endsWith('.jsonl'))
  .flatMap(file => readFileSync(
    join(
      logsDir(),
      file,
    ),
    'utf8',
  ).split('\n'))
  .filter(line => line.includes('"operation":"page.chat-open"'))
  .map(line => JSON.parse(line))
  .filter(line => line.titanId === titanId)

async function titanWithReply({ reply }: { reply: string }) {
  const titan = await othrys.titan()
  othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => text.includes('Say something'),
    reply,
  })
  await titan.chat({ text: 'Say something' })

  return titan
}

test(
  'the page logs how long an opened Titan chat took to show its latest reply, on load and on switching',
  async () => {
    const scrollableReply = Array.from(
      { length: 80 },
      (
        _,
        line,
      ) => `Paragraph ${line}`,
    ).join('\n\n')
    const first = await titanWithReply({ reply: scrollableReply })
    const second = await titanWithReply({ reply: 'Second reply' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: first.id,
      engine: 'chromium',
    })
    await until({
      what: 'the load to be logged',
      check: () => opens({ titanId: first.id }).length === 1,
    })

    expect(opens({ titanId: first.id })[0]).toMatchObject({
      status: 'load',
      connection: 'local',
      visibility: 'visible',
      messages: 2,
      ms: expect.any(Number),
    })
    expect(opens({ titanId: second.id })).toEqual([])

    const switchTo = ({ titanId }: { titanId: string }) => page.evaluate(
      url => {
        history.pushState(
          null,
          '',
          url,
        )
        dispatchEvent(new PopStateEvent('popstate'))
      },
      `/titan/${titanId}/`,
    )
    const firstChat = page.locator(`[data-titan-workspace="${first.id}"] .titan-chat .chat-messages`)
    await firstChat.hover()
    await page.mouse.wheel(
      0,
      -100_000,
    )
    await page.locator(`[data-titan-workspace="${first.id}"] .chat-messages[data-away]`).waitFor()

    await switchTo({ titanId: second.id })
    await until({
      what: 'the switch to be logged',
      check: () => opens({ titanId: second.id }).length === 1,
    })

    expect(opens({ titanId: second.id })[0]).toMatchObject({
      status: 'switch',
      messages: 2,
    })

    await switchTo({ titanId: first.id })
    await page.locator(`[data-titan-workspace="${first.id}"][data-active=true]`).waitFor()
    await nextFrames({
      page,
      count: 3,
    })
    await switchTo({ titanId: second.id })
    await until({
      what: 'the second switch to be logged',
      check: () => opens({ titanId: second.id }).length === 2,
    })

    expect(opens({ titanId: first.id })).toHaveLength(1)
  },
)

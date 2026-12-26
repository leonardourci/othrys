// The film at the top of the site: a message begun on the phone is finished on the computer, a worker starts and a pull request lands, on both screens at once.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { test } from 'vitest'
import { workerLine } from '#test-setup/worker-log.ts'
import { isReport, madeUpHome, openBrowser, openView, pause, RAW_PICTURES, THEMES } from './made-up-home.ts'

const BEGUN = 'Customers should also get their re'
const MERGED = 'Search is merged'
const LANDED = 'Nothing is left to do there.'
const FINISHED = 'ceipt by email.'

async function startCamera({ page }: { page: Page }) {
  const client = await page.context().newCDPSession(page)
  const frames: {
    at: number
    data: string
  }[] = []
  client.on(
    'Page.screencastFrame',
    ({
      data,
      metadata,
      sessionId,
    }) => {
      frames.push({
        data,
        at: metadata.timestamp!,
      })
      void client.send(
        'Page.screencastFrameAck',
        { sessionId },
      ).catch(() => undefined)
    },
  )
  await client.send(
    'Page.startScreencast',
    { format: 'png' },
  )

  return {
    frames,
    stop: () => client.send('Page.stopScreencast'),
  }
}

function saveFrames({
  name,
  frames,
  start,
  end,
}: {
  name: string
  frames: {
    at: number
    data: string
  }[]
  start: number
  end: number
}) {
  const folder = join(
    RAW_PICTURES,
    'films',
    name,
  )
  rmSync(
    folder,
    {
      recursive: true,
      force: true,
    },
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  const first = Math.max(
    0,
    frames.findLastIndex(({ at }) => at <= start),
  )
  const shown = frames.slice(first).filter(({ at }) => at < end)
  const lines = shown.flatMap((
    {
      at,
      data,
    },
    index,
  ) => {
    const file = `${String(index).padStart(
      4,
      '0',
    )}.png`
    writeFileSync(
      join(
        folder,
        file,
      ),
      Buffer.from(
        data,
        'base64',
      ),
    )
    const lasts = (shown[index + 1]?.at ?? end) - Math.max(
      at,
      start,
    )

    return [
      `file ${file}`,
      `duration ${lasts.toFixed(4)}`,
    ]
  })
  // ffmpeg reads the last duration only when a file follows it.
  writeFileSync(
    join(
      folder,
      'frames.txt',
    ),
    [
      ...lines,
      lines.at(-2),
      '',
    ].join('\n'),
  )
}

test(
  'film',
  async () => {
    const {
      othrys,
      titan,
      turns,
      addTask,
      planTitan,
      savePullRequest,
    } = await madeUpHome()
    const browser = await openBrowser()
    const views = await Promise.all(([
      'computer',
      'phone',
    ] as const).flatMap(screen =>
      THEMES.map(theme => openView({
        browser,
        othrys,
        titan,
        screen,
        theme,
      }))))
    const composerOn = ({ screen }: { screen: 'computer' | 'phone' }) => views.find(view => view.screen === screen)!
      .workspace.getByRole(
        'textbox',
        {
          name: 'Reply to Titan',
          exact: true,
        },
      )
    const phone = composerOn({ screen: 'phone' })
    const computer = composerOn({ screen: 'computer' })
    await pause({ ms: 600 })
    const cameras = await Promise.all(views.map(async view => ({
      ...view,
      camera: await startCamera({ page: view.page }),
    })))
    await pause({ ms: 400 })

    const start = Date.now() / 1000
    await pause({ ms: 700 })
    await phone.click()
    await phone.pressSequentially(
      BEGUN,
      { delay: 45 },
    )
    await pause({ ms: 900 })
    await computer.click()
    await computer.press('End')
    await computer.pressSequentially(
      FINISHED,
      { delay: 60 },
    )
    await pause({ ms: 350 })
    const answer = planTitan({
      match: ({ text }) => text.includes(BEGUN + FINISHED),
      hold: true,
      partial: 'Good idea. ',
      reply: 'Good idea. A new worker in **billing-api** has it. It builds on the invoice export and sends the receipt once the payment went through.',
    })
    await computer.press('Enter')
    await pause({ ms: 900 })
    await addTask({
      key: 'receipt',
      title: 'Email the receipt after payment',
      brief: 'Send it once the payment is confirmed.',
      project: 'billing-api',
      harness: 'codex',
    })
    answer.release()
    await pause({ ms: 2200 })
    planTitan({
      match: ({ text }) => isReport({ text }) && text.includes(MERGED),
      reply: `**Product search** is merged. ${LANDED}`,
    })
    savePullRequest({
      repo: 'storefront',
      number: 214,
      title: 'Speed up product search',
      checks: '9 passed, 0 failed, 9 total',
      state: 'merged',
      mergedAt: new Date().toISOString(),
    })
    turns.get('search')!.release()
    await titan.owner({
      args: [
        'task',
        'refresh-links',
        'search',
      ],
    })
    await workerLine({
      titan,
      key: 'search',
      line: `done: ${MERGED}`,
    })
    await views[0]!.workspace.getByText(LANDED).waitFor()
    await pause({ ms: 500 })
    await titan.owner({
      args: [
        'outcome',
        'search',
        'done',
      ],
    })
    await pause({ ms: 3000 })
    const end = Date.now() / 1000

    await Promise.all(cameras.map(({ camera }) => camera.stop()))
    await browser.close()
    cameras.forEach(({
      screen,
      theme,
      camera,
    }) => saveFrames({
      name: `${screen}-${theme}`,
      frames: camera.frames,
      start,
      end,
    }))
    console.log(
      cameras.map(({
        screen,
        theme,
        camera,
      }) => `${screen}-${theme}: ${camera.frames.length} frames`).join(', '),
      (end - start).toFixed(1),
      's',
    )
  },
)

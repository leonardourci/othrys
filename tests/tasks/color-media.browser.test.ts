// Runs for: apps/web/src/tasks, apps/web/src/chat
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'vitest'
import { startOthrys, until } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { openTitan } from '../setup/browser/page.ts'

test(
  'capture synthetic task color surfaces',
  async () => {
    const othrys = await startOthrys()
    const titan = await othrys.titan()
    const variant = readFileSync(
      '.media-variant',
      'utf8',
    ).trim()
    const output = join(
      process.cwd(),
      'media-output',
    )
    mkdirSync(
      output,
      { recursive: true },
    )

    othrys.claude.plan({
      titan: titan.id,
      match: ({ text }) => text.includes('Brief for failed'),
      claudeTurnError: 'API Error: 529 Preview service unavailable',
    })

    for (const key of [
      'owner',
      'working',
      'waiting',
      'finished',
      'failed',
    ]) {
      if (key === 'failed') {
        const folder = titan.folder({ name: key })
        await titan.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--key',
            key,
            '--title',
            'Unavailable preview',
            '--folder',
            folder,
            '--brief',
            'Brief for failed',
          ],
        })
        await titan.owner({
          args: [
            'task',
            'start',
            key,
          ],
        })
      } else {
        await titan.startTask({ key })
      }

      await titan.owner({
        args: [
          'push',
          '--key',
          key,
          '--file',
          '-',
        ],
        input: JSON.stringify({
          title: ({
            owner:'Approve the reading list',
            working:'Build the reading list',
            waiting:'Wait for the preview build',
            finished:'Finish the empty state',
            failed:'Check unavailable preview',
          } as Record<string,string>)[key],
          tags: [key === 'owner' ? 'Design' : 'Library'],
        }),
      })
    }

    await workerLine({
      titan,
      key: 'owner',
      line: 'needs-you: Choose the final heading',
    })
    await workerLine({
      titan,
      key: 'waiting',
      line: 'waiting: the preview build',
    })
    await workerLine({
      titan,
      key: 'finished',
      line: 'done: The empty state is ready',
    })
    const held = othrys.claude.plan({
      titan: titan.id,
      match: ({text}) => text.includes('Build the reading list now'),
      hold: true,
      tool: {
        id:'media-tool',
        name:'Bash',
        input:{command:'echo synthetic preview'},
      },
    })
    await titan.owner({
      args:[
        'reply',
        'working',
        '--text',
        'Build the reading list now',
      ],
    })
    const active = await titan.task({key:'working'})

    try {
      for (const width of [
        1440,
        390,
      ]) {
        const page = await openTitan({
          port:othrys.port(),
          titanId:titan.id,
          viewport:{
            width,
            height:1200,
          },
          touch:width===390,
          reducedMotion:true,
        })

        const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)

        if (width === 390) {
          await page.getByRole(
            'button',
            { name: /open navigation/ },
          ).first()
            .click()
          await page.getByRole(
            'dialog',
            { name: 'Navigation' },
          ).getByRole(
            'button',
            { name: /^Ideas/ },
          )
            .click()
          await until({
            what: 'phone task list to be in view',
            check: async () => (await workspace.locator('.project-rows').boundingBox())?.x === 0,
          })
        }

        const card = page.locator(`[data-task="${active.id}"]`).first()
        await card.locator('.activity-working').waitFor()
        await page.locator('.activity-failed').waitFor()
        await page.locator('.card:has(.activity-needs-you)').evaluate(element => element.setAttribute(
          'data-label-color',
          'gold',
        ))
        await page.locator('.card:has(.activity-working)').evaluate(element => element.setAttribute(
          'data-label-color',
          'blue',
        ))

        for (const theme of [
          'light',
          'dark',
        ]) {
          await page.evaluate(
            theme=>document.documentElement.setAttribute(
              'data-theme',
              theme,
            ),
            theme,
          )
          await page.screenshot({
            path:join(
              output,
              `${variant}-${width}-${theme}-cards.png`,
            ),
            fullPage:true,
          })
          await workspace.locator('.project-row').first()
            .screenshot({
              path: join(
                output,
                `${variant}-${width}-${theme}-cards-detail.png`,
              ),
            })
        }

        await card.locator('.card-open').click()

        if (width === 390) {
          await page.getByRole(
            'tab',
            {
              name: 'Chat',
              exact: true,
            },
          ).click()
        }

        await page.getByRole(
          'textbox',
          {name:'Message worker'},
        ).waitFor()
        await page.getByLabel(
          'Worker status',
          {exact:true},
        ).filter({hasText:'Working'})
          .waitFor()

        for (const theme of [
          'light',
          'dark',
        ]) {
          await page.evaluate(
            theme=>document.documentElement.setAttribute(
              'data-theme',
              theme,
            ),
            theme,
          )
          await page.screenshot({
            path:join(
              output,
              `${variant}-${width}-${theme}-chat.png`,
            ),
            fullPage:true,
          })
          await page.locator('[data-floating-card]').last()
            .screenshot({
              path: join(
                output,
                `${variant}-${width}-${theme}-chat-detail.png`,
              ),
            })
        }

        await page.close()
      }
    } finally {
      held.release()
    }
  },
)

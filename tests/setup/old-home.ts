import { steeringClaim } from '#messages/steering.ts'
import { appendSource } from '#task-sources/sources.ts'
import type { ExternalSourceChange } from '#task-sources/model.ts'
import { withWriter } from '#store/writer.ts'
import { base } from '#cli/command-meta.ts'
import { viewFor } from '#preferences/view.ts'
import type { TitanProject } from '#projects/model.ts'
import { applyDecision } from '#store/decision.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'

export async function appendOldProject({
  titanId,
  project,
}: {
  titanId: string
  project: TitanProject
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const decision = titanEvent({
        state: writer.state,
        meta: {
          at: new Date().toISOString(),
          actor: 'web',
        },
        cardId: '$projects',
        change: {
          type: 'titan.project',
          data: {
            before: null,
            after: project,
            sharedWith: [],
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}

export async function appendOldCardProject({
  titanId,
  card,
  path,
}: {
  titanId: string
  card: string
  path: string
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const decision = titanEvent({
        state: writer.state,
        meta: {
          at: new Date().toISOString(),
          actor: 'web',
        },
        cardId: card,
        change: {
          type: 'task.project',
          data: {
            before: null,
            after: path,
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}

export async function appendOldView({
  titanId,
  widths,
}: {
  titanId: string
  widths: Record<string, number>
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const before = viewFor({ state: writer.state })
      const workspace = {
        ...before.workspace,
        projectWidths: widths,
      }
      const after = {
        ...before,
        workspace,
        panelPlacement: 'inline',
        panelWidth: 440,
        cardHeight: 250,
        cardColors: true,
        cardHeights: { [TITAN_CARD]: 640 },
        closedCardHeights: {},
      }
      writer.append({
        event: {
          ...base({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'web',
            },
            cardId: '$all',
          }),
          type: 'titan.view',
          data: {
            before,
            after,
          },
        },
      })
    },
  })
}

export async function appendOldMessages({
  titanId,
  texts,
}: {
  titanId: string
  texts: string[]
}) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      for (const text of texts) {
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'web',
            },
            cardId: '$all',
            change: {
              type: 'titan.message',
              data: {
                action: 'send',
                text,
                titan: titanConfig({ state: writer.state }).titan.id,
              },
            },
          }),
        })
      }
    },
  })
}

export async function markEveryOldMessage({ titanId }: { titanId: string }) {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      for (const message of writer.state.titanMessages ?? []) {
        if (message.actor === 'othrys' || message.received || message.quotaWaiting) {
          continue
        }

        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            meta: {
              at: new Date().toISOString(),
              actor: 'othrys',
            },
            cardId: TITAN_CARD,
            change: {
              type: 'titan.input',
              data: {
                message: message.id,
                state: 'quota-waiting',
              },
            },
          }),
        })
      }
    },
  })
}

export async function appendOldLavishSource({
  titanId,
  card,
  unfinished = false,
}: {
  titanId: string
  card: string
  unfinished?: boolean
}) {
  const at = new Date().toISOString()
  const claim = {
    session: 'old-session',
    generation: 1,
  }
  const run = ({ id }: { id: string }): ExternalSourceChange => ({
    type: 'task.source.started',
    data: {
      source: 'page',
      run: {
        id,
        server: 'old-server',
        at,
      },
    },
  })
  const saved: ExternalSourceChange[] = [
    {
      type: 'task.source.registered',
      data: {
        source: {
          id: 'page',
          registration: 'old-registration',
          owner: claim,
          command: {
            executable: '/usr/bin/true',
            digest: 'old-digest',
            argv: [
              'poll',
              '/pages/shelf.html',
            ],
            cwd: '/',
          },
          timeoutMs: 60_000,
          maxBytes: 1024,
          expiresAt: '2099-01-01T00:00:00Z',
          restart: 'never',
          maxRuns: 2,
          runs: 0,
          state: 'registered',
          results: [],
          lavish: {
            page: '/pages/shelf.html',
            reply: {
              id: 'lavish:page:reply',
              text: 'Two ways to sort it',
            },
          },
        },
      },
    },
    run({ id: 'reply' }),
    {
      type: 'task.source.lavish.published',
      data: {
        source: 'page',
        reply: 'lavish:page:reply',
        accepted: {
          at,
          receipt: 'accepted',
        },
      },
    },
    run({ id: 'poll' }),
    {
      type: 'task.source.result',
      data: {
        source: 'page',
        result: {
          sequence: 1,
          run: 'poll',
          at,
          outcome: 'completed',
          stdout: 'session:\n  status: feedback\n',
          stderr: '',
          detail: 'Lavish feedback.',
          terminal: false,
          message: 'external:old-registration:1',
        },
      },
    },
    {
      type: 'task.source.handled',
      data: {
        source: 'page',
        sequence: 1,
        handled: {
          at,
          actor: 'worker:old',
          claim,
        },
      },
    },
  ]

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (unfinished) {
        const registration = saved[0]!

        if (registration.type === 'task.source.registered') {
          registration.data.source.owner = steeringClaim({ card: writer.state.cards[card]! })!
        }
      }

      for (const change of unfinished ? saved.slice(
        0,
        1,
      ) : saved) {
        appendSource({
          writer,
          card: writer.state.cards[card]!,
          meta: {
            at,
            actor: 'worker:old',
          },
          change,
        })
      }
    },
  })
}

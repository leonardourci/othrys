// Runs for: apps/server/accounts, apps/server/titan
import { beforeAll, expect, test } from 'vitest'
import { TITAN_CARD } from '#titan/identity.ts'
import { loadTitan } from '#store/store.ts'
import { restartUnsavedHomeWithOnly, SIGNED_IN, SIGNED_OUT } from '../setup/agent-programs.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'

let othrys: Othrys
let withAccounts: ReturnType<typeof savedSettings>
beforeAll(async () => {
  othrys = await startOthrys()
  withAccounts = savedSettings()
})

test(
  'a home used for a while without a saved choice keeps its Titan’s conversation and account, whichever agent signs out',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_IN,
    })
    const titan = await othrys.titan()
    const inUse = () => loadTitan({ titanId: titan.id }).state
    const before = await titan.chat({ text: 'Months of work' })
    const account = inUse().cards[TITAN_CARD]?.agent?.account
    expect(inUse().config?.titan.agent).toBeUndefined()
    expect(before.provider).toBe('claude')
    expect(account).toBe('claude:personal')

    for (const [
      signedOut,
      agents,
    ] of Object.entries({
        claude: {
          ...SIGNED_IN,
          claude: SIGNED_OUT.claude,
        },
        codex: {
          ...SIGNED_IN,
          codex: SIGNED_OUT.codex,
        },
      })) {
      await restartUnsavedHomeWithOnly({
        othrys,
        agents,
      })
      const other = signedOut === 'claude' ? 'codex' : 'claude'
      await until({
        what: `${other} to come first for a new Titan`,
        check: async () => {
          const { document } = await titan.owner({
            args: [
              'rule',
              'show',
            ],
          })

          return document.default[0].harness === other
        },
      })
      const after = await titan.chat({ text: `Go on while ${signedOut} is signed out` })

      expect(after.provider).toBe('claude')
      expect(after.id).toBe(before.id)
      expect(inUse().cards[TITAN_CARD]?.agent?.account).toBe(account)
    }
  },
)

test(
  'saved defaults keep the owner’s order while a Titan runs on another agent, and a Titan without a choice of its own follows them',
  async () => {
    const claudeFirst = [
      { harness: 'claude' as const },
      { harness: 'codex' as const },
    ]
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const titan = await othrys.titan()
    expect((await titan.chat({ text: 'Begin on Codex' })).provider).toBe('codex')

    editSettings({
      change: ({ document }) => {
        document.dispatch = {
          ...withAccounts.dispatch,
          default: claudeFirst,
        }
        document.accounts = withAccounts.accounts
      },
    })
    const listed = await titan.owner({
      args: [
        'rule',
        'list',
      ],
    })
    expect(listed.dispatch.default).toEqual(claudeFirst)
    // The form of a new task starts with the first of these when the owner names no agent.
    await until({
      what: 'the page to offer the saved order',
      check: () => {
        const offered = othrys.home().scopes[titan.id]?.dispatch.effective?.dispatch.default

        return JSON.stringify(offered) === JSON.stringify(claudeFirst)
      },
    })
    expect((await titan.chat({ text: 'Follow the saved order' })).provider).toBe('claude')
  },
)

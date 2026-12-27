// Runs for: apps/server/accounts, apps/server/titan
import { beforeAll, expect, test } from 'vitest'
import { TITAN_CARD } from '#titan/identity.ts'
import { loadTitan } from '#store/store.ts'
import { restartUnsavedHomeWithOnly, SIGNED_IN, SIGNED_OUT } from '../setup/agent-programs.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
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

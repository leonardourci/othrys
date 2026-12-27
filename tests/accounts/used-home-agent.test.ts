// Runs for: apps/server/accounts, apps/server/titan
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import type { Candidate } from '#accounts/dispatch-config.ts'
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

const loginFolder = ({ name }: { name: string }) => {
  const folder = join(
    homedir(),
    name,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )

  return folder
}

test(
  'a Titan at work on Codex stays on it when Claude Code appears and the first account is added, and when a second one follows',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const titan = await othrys.titan()
    const inUse = () => loadTitan({ titanId: titan.id }).state.cards[TITAN_CARD]?.agent
    expect((await titan.chat({ text: 'Begin with only Codex' })).provider).toBe('codex')
    const account = inUse()?.account

    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_IN,
    })

    for (const name of [
      'first',
      'second',
    ]) {
      await titan.owner({
        args: [
          'account',
          'set',
          `claude:${name}`,
          '--provider',
          'claude',
          '--folder',
          loginFolder({ name }),
        ],
      })
      expect(savedSettings().dispatch.default?.[0]?.harness).toBe('claude')
      expect((await titan.chat({ text: `Go on after the ${name} account` })).provider).toBe('codex')
      expect(inUse()?.account).toBe(account)
    }
  },
)

test(
  'the first saved defaults keep the owner’s order, and a Titan without a choice of its own follows each save while the Titan at work stays',
  async () => {
    const claudeFirst: Candidate[] = [
      { harness: 'claude' },
      { harness: 'codex' },
    ]
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const atWork = await othrys.titan()
    const unused = await othrys.titan()
    expect((await atWork.chat({ text: 'Begin on Codex' })).provider).toBe('codex')

    const saveDefaults = async ({ order }: { order: Candidate[] }) => {
      editSettings({
        change: ({ document }) => {
          document.dispatch = {
            ...withAccounts.dispatch,
            default: order,
          }
          document.accounts = withAccounts.accounts
        },
      })
      const listed = await atWork.owner({
        args: [
          'rule',
          'list',
        ],
      })
      expect(listed.dispatch.default).toEqual(order)
    }

    const codexFirst = claudeFirst.toReversed()

    await saveDefaults({ order: claudeFirst })
    // The form of a new task starts with the first of these when the owner names no agent.
    await until({
      what: 'the page to offer the saved order',
      check: () => {
        const offered = othrys.home().scopes[atWork.id]?.dispatch.effective?.dispatch.default

        return JSON.stringify(offered) === JSON.stringify(claudeFirst)
      },
    })
    expect((await atWork.chat({ text: 'Stay where you are' })).provider).toBe('codex')
    expect((await unused.chat({ text: 'Follow the saved order' })).provider).toBe('claude')

    await saveDefaults({ order: codexFirst })
    expect((await unused.chat({ text: 'Follow the new order' })).provider).toBe('codex')
  },
)

test(
  'a rule for Titans among the first saved rules moves the Titan at work',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const titan = await othrys.titan()
    expect((await titan.chat({ text: 'Begin on Codex here too' })).provider).toBe('codex')

    editSettings({
      change: ({ document }) => {
        document.dispatch = {
          ...withAccounts.dispatch,
          rules: {
            ...withAccounts.dispatch.rules,
            titan: {
              when: 'Titan itself',
              candidates: [{ harness: 'claude' }],
            },
          },
        }
        document.accounts = withAccounts.accounts
      },
    })
    await titan.owner({
      args: [
        'rule',
        'list',
      ],
    })
    expect((await titan.chat({ text: 'Follow the rule for Titans' })).provider).toBe('claude')
  },
)

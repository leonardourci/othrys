// Runs for: apps/server/accounts, apps/server/titan
import { beforeAll, expect, test } from 'vitest'
import { restartUnsavedHomeWithOnly, SIGNED_IN, SIGNED_OUT } from '../setup/agent-programs.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys
beforeAll(async () => {
  othrys = await startOthrys()
})

const document = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) => (await titan.owner({
  args: [
    'rule',
    'show',
  ],
})).document as {
  accounts: object
  default: { harness: string }[]
}

test(
  'on a computer with only Codex, a new installation answers the first message with Codex',
  async () => {
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: { codex: SIGNED_IN.codex },
    })
    const titan = await othrys.titan({
      id: 'default',
      create: false,
    })
    const session = await titan.chat({ text: 'Plan a small improvement' })

    expect(session.provider).toBe('codex')
    expect(Object.keys((await document({ titan })).accounts)).toEqual(['codex:personal'])
  },
)

test(
  'a new Titan starts with the agent that is signed in, and with Claude Code once both are',
  async () => {
    const firstAgent = async ({ titan }: { titan: Awaited<ReturnType<Othrys['titan']>> }) =>
      (await document({ titan })).default[0]?.harness
    await restartUnsavedHomeWithOnly({
      othrys,
      agents: {
        claude: SIGNED_OUT.claude,
        codex: SIGNED_IN.codex,
      },
    })
    const anyTitan = await othrys.titan()
    await until({
      what: 'the signed-out Claude Code to step back',
      check: async () => await firstAgent({ titan: anyTitan }) === 'codex',
    })
    const titan = await othrys.titan()
    const session = await titan.chat({ text: 'Plan another improvement' })

    expect(session.provider).toBe('codex')

    await restartUnsavedHomeWithOnly({
      othrys,
      agents: SIGNED_IN,
    })
    await until({
      what: 'Claude Code to come first again',
      check: async () => await firstAgent({ titan: anyTitan }) === 'claude',
    })
  },
)

import { connectDriver } from './driver-link.ts'
import { writePolicy } from './driver.ts'
import { neverOpenEntries } from './settings.ts'
import { OTHRYS_RULES, OWNER_SAID_TOOL, WINDOW_TOOL } from './told.ts'

const SERVED_TOOLS = new Set([
  'apps',
  'computer',
])

export interface Greeting {
  instructions: string
  tools: unknown[]
}

interface Named {
  name: string
}

let greeting: Promise<Greeting> | undefined

async function readGreeting(): Promise<Greeting> {
  await writePolicy({ neverOpen: neverOpenEntries() })
  const link = await connectDriver({ alone: true })

  try {
    const { tools } = await link.ask<{ tools: Named[] }>({ method: 'tools/list' })

    return {
      instructions: `${OTHRYS_RULES}\n\n# Cua's instructions\n\n${link.instructions}`,
      tools: [
        ...tools.filter(({ name }) => SERVED_TOOLS.has(name)),
        WINDOW_TOOL,
        OWNER_SAID_TOOL,
      ],
    }
  } finally {
    link.close()
  }
}

export function computerGreeting(): Promise<Greeting> {
  greeting ??= readGreeting().catch(error => {
    greeting = undefined

    throw error
  })

  return greeting
}

export const forgetGreeting = () => {
  greeting = undefined
}

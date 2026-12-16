import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { afterAll, expect, test } from 'vitest'

const ROOT = join(
  import.meta.dirname,
  '..',
)
const PROBE_DIR = join(
  ROOT,
  'ui/src/shared/ui',
)
const PROBE = join(
  PROBE_DIR,
  'standards-probe.tsx',
)

afterAll(() => rmSync(
  PROBE,
  { force: true },
))

async function messagesFor({ source }: { source: string }) {
  mkdirSync(
    PROBE_DIR,
    { recursive: true },
  )
  writeFileSync(
    PROBE,
    source,
  )

  const [result] = await new ESLint({ cwd: ROOT }).lintFiles([PROBE])

  return new Set(result.messages.map(message => message.message))
}

test(
  'a changed UI file cannot use off-scale sizes, extra weights, palette colors, its own transitions, hover handlers or another icon library',
  async () => {
    const messages = await messagesFor({
      source: `import { Camera } from 'lucide-react'

export const Probe = () => <div className="font-light text-sm bg-red-500 duration-300" onMouseEnter={() => Camera} />
`,
    })

    expect([...messages].join('\n')).toMatch(/type scale/)
    expect([...messages].join('\n')).toMatch(/three weights/)
    expect([...messages].join('\n')).toMatch(/color token/)
    expect([...messages].join('\n')).toMatch(/duration-base/)
    expect([...messages].join('\n')).toMatch(/real mouse/)
    expect([...messages].join('\n')).toMatch(/icon library/)
  },
)

test(
  'a changed UI file that follows the standards passes them',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => <div className="bg-raised font-medium text-ui text-muted enabled:hover:bg-hover" />
`,
    })

    expect([...messages].join('\n')).not.toMatch(/type scale|three weights|color token|duration-base|real mouse|icon library/)
  },
)

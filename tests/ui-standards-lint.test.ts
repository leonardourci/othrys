import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, expect, test } from 'vitest'

const ROOT = join(
  import.meta.dirname,
  '..',
)
const eslint = new ESLint({ cwd: ROOT })
let probe: string

beforeAll(() => {
  const directory = mkdtempSync(join(
    ROOT,
    'ui/src/standards-',
  ))
  probe = join(
    directory,
    'é[1].tsx',
  )
  writeFileSync(
    probe,
    '',
  )

  return () => rmSync(
    directory,
    { recursive: true },
  )
})

async function messagesFor({
  source,
  filePath = probe,
}: {
  source: string
  filePath?: string
}) {
  const [result] = await eslint.lintText(
    source,
    { filePath },
  )

  return result.messages.map(message => message.message).join('\n')
}

test(
  'a changed UI file cannot use off-scale sizes, extra weights, palette colors, its own transitions, hover handlers or another icon library',
  async () => {
    const messages = await messagesFor({
      source: `import { Camera } from 'lucide-react'

export const Probe = () => <div className="font-light text-sm bg-red-500 duration-300" onMouseEnter={() => Camera} />
`,
    })

    expect(messages).toMatch(/type scale/)
    expect(messages).toMatch(/three weights/)
    expect(messages).toMatch(/color token/)
    expect(messages).toMatch(/duration-base/)
    expect(messages).toMatch(/hover styles/)
    expect(messages).toMatch(/icon library/)
  },
)

test(
  'a changed UI file that follows the standards passes them',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => <div className="bg-raised text-ui font-medium text-muted duration-base ease-ui enabled:hover:bg-hover" />
`,
    })

    expect(messages).toBe('')
  },
)

test(
  'variants and modifiers cannot bypass the standards',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => <div className="hover:text-sm/6 font-semibold! inset-ring-black/50! delay-150!" onMouseDown={() => null} />
`,
    })

    expect(messages).toMatch(/type scale/)
    expect(messages).toMatch(/three weights/)
    expect(messages).toMatch(/color token/)
    expect(messages).toMatch(/duration-base/)
    expect(messages).toMatch(/hover styles/)
  },
)

test(
  'icon imports are restricted outside the UI even when loaded lazily',
  async () => {
    const messages = await messagesFor({
      filePath: 'tests/icons.ts',
      source: "export const icons = import('lucide-react/icons/camera')",
    })

    expect(messages).toMatch(/icon library/)
  },
)

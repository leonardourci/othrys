// Runs for: apps/web/src/chat, apps/web/src/index.css, apps/web/src/shared, scripts/eslint
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, expect, test } from 'vitest'

const ROOT = join(
  import.meta.dirname,
  '..',
  '..',
)
const eslint = new ESLint({ cwd: ROOT })
let probe: string
let chatProbe: string
let plain: string

beforeAll(() => {
  const directory = mkdtempSync(join(
    ROOT,
    'apps/web/src/standards-',
  ))
  const chatDirectory = mkdtempSync(join(
    ROOT,
    'apps/web/src/titan/standards-',
  ))
  plain = join(
    directory,
    'plain.tsx',
  )
  probe = join(
    directory,
    'é[1].tsx',
  )
  writeFileSync(
    probe,
    '',
  )
  chatProbe = join(
    chatDirectory,
    'chat.tsx',
  )
  writeFileSync(
    chatProbe,
    '',
  )

  return () => {
    rmSync(
      chatDirectory,
      { recursive: true },
    )
    rmSync(
      directory,
      { recursive: true },
    )
  }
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
  'a UI file cannot use off-scale sizes, extra weights, palette colors, its own transitions, hover handlers or another icon library',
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
  'a UI file that follows the standards passes them, press handlers included',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => <div className="bg-raised text-ui font-medium text-muted duration-base ease-ui enabled:hover:bg-hover" />
`,
    })

    expect(messages).toBe('')
    expect(await messagesFor({
      source: 'export const Probe = () => <div onMouseDown={() => null} />',
    })).toBe('')
  },
)

test(
  'variants, modifiers and CSS variable shorthand cannot bypass the standards',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => <div className="hover:text-sm/6 font-semibold! inset-ring-black/50! delay-150!" onMouseMove={() => null} />
`,
    })

    expect(messages).toMatch(/type scale/)
    expect(messages).toMatch(/three weights/)
    expect(messages).toMatch(/color token/)
    expect(messages).toMatch(/duration-base/)
    expect(messages).toMatch(/hover styles/)
    expect(await messagesFor({
      source: 'export const Probe = () => <div className="hover:bg-(--color-red-500)/50" />',
    })).toMatch(/color token/)
  },
)

test(
  'UI files reject pointer hover handlers in JSX spreads, custom weights and custom easing',
  async () => {
    const messages = await messagesFor({
      source: 'export const Probe = () => <div className="font-(number:--custom-weight) ease-out" {...{ onPointerOver: () => null }} />',
    })

    expect(messages).toMatch(/three weights/)
    expect(messages).toMatch(/hover styles/)
    expect(messages).toMatch(/duration-base/)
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

test.each([
  { source: 'export const icons = import(`lucide-react/icons/camera`)' },
  { source: 'export const load = ({ name }) => import(`lucide-react/icons/${name}`)' },
  { source: "export type Camera = typeof import('lucide-react').Camera" },
])(
  'rejects a known icon library in $source',
  async ({ source }) => {
    const messages = await messagesFor({ source })

    expect(messages).toMatch(/icon library/)
  },
)

test.each([
  { source: "import { Camera } from 'iconsax-react'" },
  { source: "import { Camera } from '@some-scope/pretty-icons'" },
  { source: "import { Camera } from '@my-icons/core'" },
])(
  'rejects any package with icon in its name: $source',
  async ({ source }) => {
    const messages = await messagesFor({ source: `${source}\nexport const Probe = Camera` })

    expect(messages).toMatch(/icon library/)
  },
)

test(
  'allows Tabler, the identity icons and local files named icons',
  async () => {
    const messages = await messagesFor({
      source: `import { IconRobot } from '@tabler/icons-react'
import { Icon } from '#web-shared/icons.tsx'

export const Probe = () => [IconRobot, Icon]
`,
    })

    expect(messages).not.toMatch(/icon library/)
  },
)

test(
  'every UI file rejects arbitrary values and off-scale sizes',
  async () => {
    const messages = await messagesFor({
      filePath: plain,
      source: 'export const Probe = () => <div className="p-[7px] text-sm" />',
    })

    expect(messages).toMatch(/arbitrary value/)
    expect(messages).toMatch(/type scale/)

    const sharedClasses = await messagesFor({
      filePath: 'apps/web/src/standards.ts',
      source: "export const classes = 'p-[7px] text-sm'",
    })

    expect(sharedClasses).toMatch(/arbitrary value/)
    expect(sharedClasses).toMatch(/type scale/)
  },
)

test(
  'chat files follow every standard, arbitrary values included',
  async () => {
    const messages = await messagesFor({
      filePath: chatProbe,
      source: `import { Camera } from 'lucide-react'

export const Probe = () => <Camera className="p-[7px] text-sm" onPointerEnter={() => null} />
`,
    })

    expect(messages).toMatch(/icon library/)
    expect(messages).toMatch(/type scale/)
    expect(messages).toMatch(/hover styles/)
    expect(messages).toMatch(/arbitrary value/)
  },
)

test(
  'only the shared clipboard helper writes to the clipboard, and the rule names CopyButton',
  async () => {
    const source = "export const copy = () => navigator.clipboard.writeText('x')\n"

    expect(await messagesFor({ source })).toMatch(/CopyButton.*writeClipboard/)
    expect(await messagesFor({
      source,
      filePath: join(
        ROOT,
        'apps/web/src/shared/clipboard.ts',
      ),
    })).toBe('')
  },
)

test.each([
  { source: 'export const Probe = () => <span className="rounded-full border border-line bg-raised px-2 text-meta">pi</span>' },
  { source: 'export const Probe = () => <Button className="rounded-full border-line px-2 text-meta">pi</Button>' },
  { source: "const LOOK = 'inline-flex rounded-full border px-2'\nexport const Probe = () => <span className={LOOK} />" },
  { source: 'export const Probe = ({ tone }) => <span className={`rounded-full border px-2 ${tone}`} />' },
])(
  'a chip written by hand is rejected and names the shared one: $source',
  async ({ source }) => {
    expect(await messagesFor({ source })).toMatch(/ChipButton.*shared\/ui\/chip\.tsx/)
  },
)

test(
  'round dots, icon buttons and borderless pills are not chips',
  async () => {
    const messages = await messagesFor({
      source: `export const Probe = () => (
  <>
    <i className="size-2 rounded-full border border-current" />
    <button className="size-7 rounded-full border-0 p-0" />
    <span className="rounded-full bg-raised px-2" />
  </>
)
`,
    })

    expect(messages).toBe('')
  },
)

test(
  'conversation screens use the shared view instead of assembling another message list',
  async () => {
    const source = `import { Chat as Conversation } from '#web-chat/chat-view.tsx'
import { Messages as Rows } from '#web-chat/messages.tsx'

export const Probe = () => <Conversation><Rows /></Conversation>
`
    const messages = await messagesFor({ source })
    expect(messages.match(/Render conversations with ChatConversation/g)).toHaveLength(2)
    const shared = await messagesFor({
      source,
      filePath: join(
        ROOT,
        'apps/web/src/chat/conversation-view.tsx',
      ),
    })
    expect(shared).not.toContain('Render conversations with ChatConversation')
  },
)

test(
  'conversation screens share message delivery',
  async () => {
    const source = `import { sendChatMessage as send } from '#web-chat/chat-send.ts'

export const deliver = send
`
    expect(await messagesFor({ source })).toContain('Send messages with useMessageDelivery')
    expect(await messagesFor({
      source,
      filePath: join(
        ROOT,
        'apps/web/src/chat/message-delivery.ts',
      ),
    }))
      .not.toContain('Send messages with useMessageDelivery')
  },
)

test(
  'opening triggers share the disclosure action for clicks and keyboard activation',
  async () => {
    for (const event of [
      'onClick',
      'onKeyDown',
      'onContextMenu',
    ]) {
      const messages = await messagesFor({
        source: `import { useState } from 'react'
export function Probe() {
  const [open, setOpen] = useState(false)
  return <button aria-expanded={open} ${event}={() => setOpen(true)}>Open</button>
}`,
      })
      expect(messages).toContain('Use useDisclosure or disclosureValue')
    }

    const messages = await messagesFor({
      source: `import { useDisclosure } from '#web-shared/ui/disclosure.ts'
export function Probe() {
  const [open, toggle] = useDisclosure()
  return <button aria-expanded={open} onClick={toggle}>Open</button>
}`,
    })
    expect(messages).not.toContain('Use useDisclosure or disclosureValue')
  },
)

test(
  'disclosure lint accepts openers that go through the shared activation helper',
  async () => {
    const messages = await messagesFor({
      source: `import { activateDisclosure, useDisclosure } from '#web-shared/ui/disclosure.ts'
export function Probe() {
  const [open, toggle, close, show] = useDisclosure()
  return <button aria-expanded={open} onClick={() => activateDisclosure({ open, show, hide: close })}>Open</button>
}`,
    })
    expect(messages).not.toContain('Use useDisclosure or disclosureValue')
  },
)

test(
  'disclosure lint follows named handlers and descriptive state names',
  async () => {
    const messages = await messagesFor({
      source: `import { useState } from 'react'
export function Probe() {
  const [menuOpen, setMenuOpen] = useState(false)
  const open = () => setMenuOpen(true)
  return <button aria-expanded={menuOpen} onClick={open}>Open</button>
}`,
    })
    expect(messages).toContain('Use useDisclosure or disclosureValue')
  },
)

test(
  'manual opener branches use the shared callback action',
  async () => {
    const messages = await messagesFor({
      source: `export function Probe({ open, hide, show }) {
  const toggle = () => open ? hide() : show()
  return <button aria-expanded={open} onClick={toggle}>Open</button>
}`,
    })
    expect(messages).toContain('activateDisclosure')
  },
)

// Runs for: apps/server/memory, apps/web/src/memory
// Holds: the page's memory file list, reads and saves, refused paths outside the memory folder, and an agent's edit on disk reaching the page and the server's memory listeners.
import { memoryFilePath } from '../setup/memory-path.ts'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { onMemoryChange } from '#memory/watch.ts'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { quietNativeWatch } from '../setup/watch.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const write = ({
  file,
  text,
}: {
  file: string
  text: string
}) => {
  const path = memoryFilePath({ file })
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
}

const sha256 = ({ text }: { text: string }) => createHash('sha256').update(text)
  .digest('hex')

const listed = ({ file }: { file: string }) =>
  othrys.home().memory.find(entry => entry.file === file)

test(
  'the page lists the memory files on disk, reads one and saves it, also a large one, and refuses a path outside the memory folder or another command that large',
  async () => {
    write({
      file: 'projects/listing.md',
      text: '# Listing\n',
    })
    write({
      file: 'archive/titans/listing.md',
      text: '# Archive\n',
    })
    write({
      file: 'projects/listing.txt',
      text: 'not memory',
    })
    write({
      file: 'projects/.listing.md',
      text: 'hidden',
    })
    write({
      file: 'projects/listing\\draft.md',
      text: 'invalid memory name',
    })
    await until({
      what: 'the page to list both memory files',
      check: () => listed({ file: 'projects/listing.md' }) && listed({ file: 'archive/titans/listing.md' }),
    })
    const files = othrys.home().memory.map(entry => entry.file)
    expect(files).not.toContain('projects/listing.txt')
    expect(files).not.toContain('projects/.listing.md')
    expect(files).not.toContain('projects/listing\\draft.md')
    expect(listed({ file: 'projects/listing.md' })?.bytes).toBe(10)

    const page = await (await othrys.titan()).page()
    expect(await page.send({
      name: 'memory',
      args: [
        'read',
        'projects/listing.md',
      ],
    })).toMatchObject({
      type: 'receipt',
      text: '# Listing\n',
    })

    expect(await page.send({
      name: 'memory',
      args: [
        'save',
        'titans/saved.md',
        '# Saved from the phone\n',
        sha256({ text: '' }),
      ],
    })).toMatchObject({ type: 'receipt' })
    expect(await page.send({
      name: 'memory',
      args: [
        'save',
        'titans/saved.md',
        'typed over an older text',
        sha256({ text: '' }),
      ],
    })).toMatchObject({
      type: 'error',
      code: 'REVISION_CONFLICT',
    })
    expect(readFileSync(
      memoryFilePath({ file: 'titans/saved.md' }),
      'utf8',
    )).toBe('# Saved from the phone\n')
    await until({
      what: 'the saved file in the list',
      check: () => listed({ file: 'titans/saved.md' }),
    })
    write({
      file: 'titans/saved.md',
      text: 'edited on disk',
    })
    await until({
      what: 'an in-place edit in a Titan folder created after startup',
      check: () => listed({ file: 'titans/saved.md' })?.bytes === Buffer.byteLength('edited on disk'),
    })

    const large = 'A "quoted" line\n'.repeat(120_000)
    expect(await page.send({
      name: 'memory',
      args: [
        'save',
        'titans/saved.md',
        large,
        sha256({ text: 'edited on disk' }),
      ],
    })).toMatchObject({ type: 'receipt' })
    expect(readFileSync(
      memoryFilePath({ file: 'titans/saved.md' }),
      'utf8',
    )).toBe(large)

    for (const file of [
      '../settings.md',
      'projects/../owner.md',
      'projects/listing.txt',
    ]) {
      expect(await page.send({
        name: 'memory',
        args: [
          'read',
          file,
        ],
      })).toMatchObject({
        type: 'error',
        code: 'VALIDATION_ERROR',
      })
    }

    await expect(page.send({
      name: 'task',
      args: [
        'create',
        '--title',
        'x'.repeat(70_000),
      ],
    })).rejects.toThrow('closed while waiting')
    page.close()
  },
)

test(
  'an agent\'s edit on disk reaches an open page and the server\'s memory listeners',
  async () => {
    write({
      file: 'projects/live.md',
      text: 'before',
    })
    const before = await until({
      what: 'the page to list the file',
      check: () => listed({ file: 'projects/live.md' }),
    })
    const heard: string[][] = []
    const stop = onMemoryChange({ changed: ({ files }) => heard.push(files) })

    try {
      write({
        file: 'projects/live.md',
        text: 'after the agent edited it',
      })
      await until({
        what: 'the edit to reach the page',
        check: () => listed({ file: 'projects/live.md' })?.bytes === 25,
      })
      expect(listed({ file: 'projects/live.md' })?.changed).not.toBe(before.changed)
      await until({
        what: 'the listeners to hear the edited file',
        check: () => heard.some(files => files.includes('projects/live.md')),
      })

      const page = await (await othrys.titan()).page()
      expect(await page.send({
        name: 'memory',
        args: [
          'read',
          'projects/live.md',
        ],
      })).toMatchObject({ text: 'after the agent edited it' })
      page.close()
    } finally {
      stop()
    }
  },
)

test(
  'an edit on disk reaches an open page when the system never reports it, as macOS does while other folders open',
  async () => {
    write({
      file: 'projects/quiet.md',
      text: 'before',
    })
    onTestFinished(() => othrys.restart())
    quietNativeWatch({ root: othrysHome() })
    await othrys.restart()

    // The start itself looks at every folder once, so only the second edit depends on the later looks.
    for (const text of [
      'first edit',
      'second edit',
    ]) {
      write({
        file: 'projects/quiet.md',
        text,
      })
      await until({
        what: `the ${text} to reach the page`,
        check: () => listed({ file: 'projects/quiet.md' })?.bytes === text.length,
      })
    }
  },
)

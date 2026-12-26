// Runs for: tests/setup
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { removeScratch } from '../setup/scratch.ts'

test(
  'a test deletes only inside its scratch folder, whatever its environment or a symlink says',
  () => {
    const outside = mkdtempSync(join(
      dirname(process.env.OTHRYS_TEST_SCRATCH!),
      'pt-outside-',
    ))
    onTestFinished(() => rmSync(
      outside,
      { recursive: true },
    ))
    const kept = join(
      outside,
      'titans/default/titan.log',
    )
    mkdirSync(
      dirname(kept),
      { recursive: true },
    )
    writeFileSync(
      kept,
      'someone’s real Titan',
    )
    const link = join(
      tmpdir(),
      'link-to-outside',
    )
    symlinkSync(
      outside,
      link,
    )
    onTestFinished(() => rmSync(link))
    vi.stubEnv(
      'OTHRYS_HOME',
      outside,
    )
    vi.stubEnv(
      'OTHRYS_TEST_SCRATCH',
      outside,
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })

    for (const path of [
      join(
        outside,
        'titans/default',
      ),
      join(
        link,
        'titans/default',
      ),
      process.env.OTHRYS_HOME!,
    ]) {
      expect(
        () => removeScratch({ path }),
        path,
      ).toThrow('Refusing to delete')
    }

    expect(existsSync(kept)).toBe(true)

    const own = mkdtempSync(join(
      tmpdir(),
      'own-',
    ))
    removeScratch({ path: own })
    expect(existsSync(own)).toBe(false)
  },
)

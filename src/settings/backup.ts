import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { guard, meta, parse, required, WRITE } from '#app/cli-support.ts'
import { requestCwd } from '#app/request-context.ts'
import { installedVersion } from '#cli/version.ts'
import { memoryFiles, readMemory, saveMemory } from '#memory/files.ts'
import { recordProjectChanges } from '#projects/settings.ts'
import { TitanError } from '#store/errors.ts'
import { readSettingsFile, settingsPath, settingsReplacement, updateSettingsFile } from './file.ts'

interface Bundle {
  othrys: string
  settings: unknown
  memory: Record<string, string>
}

const clientPath = ({ path }: { path: string }) => resolve(
  requestCwd(),
  path,
)

// settings.json and every memory file, with the Othrys version that wrote them.
export const exportSettings = guard({
  handler: ({ args }) => {
    const { values } = parse({
      args,
      options: {
        ...WRITE,
        out: { type: 'string' },
      },
      positionals: 0,
    })
    const out = clientPath({
      path: required({
        value: values.out as string | undefined,
        what: '--out <file>',
      }),
    })
    const { issue } = readSettingsFile()

    if (issue) {
      throw new TitanError({
        message: issue,
        code: 'CONFLICT',
        help: ['Fix settings.json before exporting it'],
      })
    }

    const memory = Object.fromEntries(memoryFiles().map(({ file }) => [
      file,
      readMemory({ file }),
    ]))
    const bundle: Bundle = {
      othrys: installedVersion(),
      settings: JSON.parse(readFileSync(
        settingsPath(),
        'utf8',
      )) as unknown,
      memory,
    }
    writeFileSync(
      out,
      `${JSON.stringify(
        bundle,
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    )

    return {
      exported: out,
      othrys: bundle.othrys,
      memory: Object.keys(memory).length,
    }
  },
})

function readBundle({ path }: { path: string }): Bundle {
  let value: unknown

  try {
    value = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
  } catch (error) {
    throw new TitanError({
      message: `cannot read the export ${path}: ${(error as Error).message}`,
      code: 'VALIDATION_ERROR',
    })
  }

  const bundle = value as Partial<Bundle>
  const memory = bundle.memory

  if (typeof bundle.othrys !== 'string' || typeof memory !== 'object' || memory === null || Array.isArray(memory)
    || Object.values(memory).some(text => typeof text !== 'string')) {
    throw new TitanError({
      message: `${path} is not an Othrys export: it needs othrys, settings and memory`,
      code: 'VALIDATION_ERROR',
    })
  }

  return bundle as Bundle
}

// Shows what an export would replace; with --apply it replaces settings.json and writes the export's memory files.
export const restoreSettings = guard({
  handler: async ({ args }) => {
    const {
      values,
      positionals,
    } = parse({
      args,
      options: {
        ...WRITE,
        apply: { type: 'boolean' },
      },
      positionals: 1,
    })
    const path = clientPath({
      path: required({
        value: positionals[0],
        what: 'export file',
      }),
    })
    const bundle = readBundle({ path })
    const { changed } = settingsReplacement({ value: bundle.settings })
    const current = new Set(memoryFiles().map(({ file }) => file))
    const memory = Object.entries(bundle.memory)
    const overwritten = memory.filter(([
      file,
      text,
    ]) => current.has(file) && readMemory({ file }) !== text)
      .map(([file]) => file)
    const added = memory.filter(([file]) => !current.has(file)).map(([file]) => file)
    const untouched = [...current].filter(file => !Object.hasOwn(
      bundle.memory,
      file,
    ))
    const here = installedVersion()
    const plan = {
      settings: changed.length ? changed : 'none: settings.json already holds these settings',
      overwritten: overwritten.length ? overwritten : 'none',
      added: added.length ? added : 'none',
      leftAlone: untouched.length ? untouched : 'none',
      ...bundle.othrys === here ? {} : { version: `This export is from Othrys ${bundle.othrys}; this is ${here}. Ask your Titan to help you sort out the differences.` },
    }

    if (!values.apply) {
      return {
        ...plan,
        applied: false,
        help: [`Run othrys restore ${positionals[0]} --apply to replace settings.json and write these memory files`],
      }
    }

    const change = meta({ values })
    const saved = updateSettingsFile({
      meta: change,
      update: () => settingsReplacement({ value: bundle.settings }).document,
    })
    await recordProjectChanges({
      ...saved,
      meta: change,
    })

    for (const [
      file,
      text,
    ] of memory) {
      saveMemory({
        file,
        text,
      })
    }

    return {
      ...plan,
      applied: true,
    }
  },
})

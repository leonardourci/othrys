import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { guard, meta, parse, required, WRITE } from '#core/cli-support.ts'
import { requestCwd } from '#core/request-context.ts'
import { installedVersion } from '#cli/version.ts'
import { memoryFiles, readMemory, renamedPolisFiles, saveMemory } from '#memory/files.ts'
import type { OldSettings } from '#poleis/poleis.service.ts'
import { recordProjectChanges } from '#projects/settings.ts'
import { TitanError } from '#store/errors.ts'
import { readSettingsFile, settingsReplacement, updateSettingsFile } from './file.ts'

interface Bundle {
  othrys: string
  settings: unknown
  memory: Record<string, string>
}

const clientPath = ({ path }: { path: string }) => resolve(
  requestCwd(),
  path,
)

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
    const {
      issue,
      text,
    } = readSettingsFile()

    if (issue || !text) {
      throw new TitanError({
        message: issue ?? 'settings.json is missing',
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
      settings: JSON.parse(text) as unknown,
      memory,
    }
    writeFileSync(
      out,
      `${JSON.stringify(
        bundle,
        null,
        2,
      )}\n`,
      {
        flag: 'wx',
        mode: 0o600,
      },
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

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const {
      othrys,
      settings,
      memory,
    } = value as Partial<Bundle>
    const memoryIsObject = typeof memory === 'object' && memory !== null && !Array.isArray(memory)

    if (typeof othrys === 'string' && Object.hasOwn(
      value,
      'settings',
    ) && memoryIsObject
      && Object.values(memory).every(text => typeof text === 'string')) {
      return {
        othrys,
        settings,
        memory,
      }
    }
  }

  throw new TitanError({
    message: `${path} is not an Othrys export: it needs othrys, settings and memory`,
    code: 'VALIDATION_ERROR',
  })
}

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
    const {
      changed,
      document,
    } = settingsReplacement({ value: bundle.settings })
    const current = new Set(memoryFiles().map(({ file }) => file))
    const renamed = renamedPolisFiles({
      before: (bundle.settings as OldSettings).titans,
      after: document.titans,
    }).flatMap(({
      from,
      to,
    }) => bundle.memory[from] === undefined ? [] : [
      [
        to,
        bundle.memory[from],
      ] as const,
    ])
    const memory = Object.entries({
      ...Object.fromEntries(renamed),
      ...bundle.memory,
    })
    const existingText = new Map(memory.map(([file]) => [
      file,
      readMemory({ file }),
    ]))
    const overwritten = memory.filter(([
      file,
      text,
    ]) => current.has(file) && existingText.get(file) !== text)
      .map(([file]) => file)
    const added = memory.filter(([file]) => !current.has(file)).map(([file]) => file)
    const replaced = new Set(overwritten)
    const untouched = [...current].filter(file => !replaced.has(file))
    const here = installedVersion()
    const version = bundle.othrys === here
      ? undefined
      : `This export is from Othrys ${bundle.othrys}; this is ${here}. Ask your Titan to help you sort out the differences.`
    const plan = {
      settings: changed.length ? changed : 'none: settings.json already holds these settings',
      overwritten: overwritten.length ? overwritten : 'none',
      added: added.length ? added : 'none',
      leftAlone: untouched.length ? untouched : 'none',
      version,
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
      update: () => document,
    })
    await recordProjectChanges({
      ...saved,
      meta: change,
    })

    for (const [
      file,
      text,
    ] of memory) {
      if (current.has(file) && !replaced.has(file)) {
        continue
      }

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

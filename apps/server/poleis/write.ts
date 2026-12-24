import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#core/command-meta.ts'
import { POLIS_NAME } from '#memory/owner-polis.ts'
import { agentAccounts, readSettingsFile, updateSettingsFile } from '#settings/file.ts'
import { issuesText } from '#settings/schema-check.ts'
import { TitanError } from '#store/errors.ts'
import { poleisIssues } from './check.ts'
import { POLIS_COLORS, POLIS_ICONS } from './looks.ts'
import type { Polis } from './schema.ts'

export type PolisChange = Partial<Pick<Polis, 'folders' | 'accounts' | 'icon' | 'color'>>

const appliedPolisEventIds = new Set<string>()

const refuse = ({
  message,
  help,
}: {
  message: string
  help: string
}): never => {
  throw new TitanError({
    message,
    code: 'VALIDATION_ERROR',
    help: [help],
  })
}

function checkLooks({ change }: { change: PolisChange }): void {
  if (change.icon !== undefined && !POLIS_ICONS.includes(change.icon)) {
    refuse({
      message: `icon ${change.icon} is not a polis icon`,
      help: `Use one of ${POLIS_ICONS.join(', ')}`,
    })
  }

  if (change.color !== undefined && !POLIS_COLORS.includes(change.color)) {
    refuse({
      message: `color ${change.color} is not a polis color`,
      help: `Use one of ${POLIS_COLORS.join(', ')}`,
    })
  }
}

export function savePolis({
  name,
  create,
  change,
  meta,
  ifRevision,
}: {
  name: string
  create: boolean
  change: PolisChange
  meta: Pick<Meta, 'actor' | 'at' | 'id'>
  ifRevision?: number
}): {
  polis?: Polis
  changed: string[]
  revision: number
} {
  if (!POLIS_NAME.test(name)) {
    refuse({
      message: `polis name ${name} is not valid`,
      help: 'Use lowercase letters, digits and hyphens, starting with a letter or digit, such as athens',
    })
  }

  checkLooks({ change })

  if (meta.id !== undefined && appliedPolisEventIds.has(meta.id)) {
    const current = readSettingsFile()

    return {
      polis: current.document.poleis?.[name],
      changed: [],
      revision: current.revision,
    }
  }

  const saved = updateSettingsFile({
    meta,
    ifRevision,
    update: ({ document }) => {
      const known = document.poleis?.[name]

      if (create && known) {
        const asked = {
          ...known,
          ...change,
        }

        if (isDeepStrictEqual(
          asked,
          known,
        )) {
          return document
        }

        refuse({
          message: `polis ${name} already exists`,
          help: `Change it with othrys polis --name ${name} and the fields to change, or choose another name`,
        })
      }

      if (!create && !known) {
        refuse({
          message: `there is no polis ${name}`,
          help: `Make it with othrys polis --new --name ${name} --accounts <names>, or use one of ${Object.keys(document.poleis ?? {}).join(', ') || 'none yet'}`,
        })
      }

      const poleis = {
        ...document.poleis,
        [name]: {
          folders: [],
          accounts: [],
          ...known,
          ...change,
        },
      }
      const issues = poleisIssues({
        poleis,
        accounts: {
          ...document.accounts,
          ...agentAccounts({ document }),
        },
      })

      if (issues.length) {
        refuse({
          message: issuesText({ issues }),
          help: 'Register a new account in Settings › Models first, and give each folder to one polis',
        })
      }

      return {
        ...document,
        poleis,
      }
    },
  })

  if (meta.id !== undefined) {
    appliedPolisEventIds.add(meta.id)
  }

  return {
    polis: saved.after.poleis![name]!,
    changed: saved.changed,
    revision: readSettingsFile().revision,
  }
}

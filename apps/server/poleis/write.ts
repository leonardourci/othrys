import { rmSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { nightIdentityFile, nightRulesFile } from '#hypnos/paths.ts'
import type { Meta } from '#cli/command-meta.ts'
import { inform } from '#cli/command-notices.ts'
import { archiveFile, memoryPath, polisFile, readMemory, saveMemory } from '#memory/files.ts'
import { DEFAULT_POLIS, POLIS_NAME } from '#memory/owner-polis.ts'
import { agentAccounts, readSettingsFile, updateSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { issuesText } from '#settings/schema-check.ts'
import { TitanError } from '#store/errors.ts'
import { poleisIssues } from './check.ts'
import { withPoleisInUse } from './from-orders.ts'
import { POLIS_COLORS, POLIS_ICONS } from './looks.ts'
import { poleisOfProject } from './rule.ts'
import { HOME_OR_ABSOLUTE, type Polis } from './schema.ts'

export type PolisChange = Partial<Pick<Polis, 'folders' | 'accounts' | 'icon' | 'color'>>

interface PolisWrite {
  name: string
  meta: Pick<Meta, 'actor' | 'at' | 'id'>
  ifRevision?: number
}

interface SavedPolis {
  polis?: Polis
  changed: string[]
  revision: number
}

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

function checkName({ name }: { name: string }): void {
  if (!POLIS_NAME.test(name)) {
    refuse({
      message: `polis name ${name} is not valid`,
      help: 'Use lowercase letters, digits and hyphens, starting with a letter or digit, such as athens',
    })
  }
}

function writePoleisOncePerEventId({
  name,
  meta,
  ifRevision,
  update,
}: PolisWrite & {
  update({ document }: { document: SettingsDocument }): SettingsDocument
}): SavedPolis {
  const isRepeat = meta.id !== undefined && appliedPolisEventIds.has(meta.id)
  const changed = isRepeat ? [] : updateSettingsFile({
    meta,
    ifRevision,
    update,
  }).changed

  if (meta.id !== undefined) {
    appliedPolisEventIds.add(meta.id)
  }

  const {
    document,
    revision,
  } = readSettingsFile()

  return {
    polis: document.poleis?.[name],
    changed,
    revision,
  }
}

const titansIn = ({
  document,
  polis,
}: {
  document: SettingsDocument
  polis: string
}) => Object.entries(document.titans).filter(([
  , titan,
]) => (titan.polis ?? DEFAULT_POLIS) === polis)

function requirePolis({
  document,
  name,
}: {
  document: SettingsDocument
  name: string
}): void {
  if (!document.poleis?.[name]) {
    refuse({
      message: `there is no polis ${name}`,
      help: `Make it with othrys polis --new --name ${name} --accounts <names>, or use one of ${Object.keys(document.poleis ?? {}).join(', ') || 'none yet'}`,
    })
  }
}

function withEntry({
  polis,
  add,
  drop,
}: {
  polis: Polis
  add?: string
  drop?: string
}): Polis {
  const entry = add ?? drop

  if (entry === undefined) {
    return polis
  }

  const field = HOME_OR_ABSOLUTE.test(entry) ? 'folders' : 'accounts'
  const others = polis[field].filter(other => other !== entry)

  return {
    ...polis,
    [field]: add === undefined ? others : [
      ...others,
      add,
    ],
  }
}

export function savePolis({
  name,
  create,
  change,
  add,
  drop,
  meta,
  ifRevision,
}: PolisWrite & {
  create: boolean
  change: PolisChange
  add?: string
  drop?: string
}): SavedPolis {
  checkName({ name })
  checkLooks({ change })

  return writePoleisOncePerEventId({
    name,
    meta,
    ifRevision,
    update: ({ document }) => {
      const base = withPoleisInUse({ document })
      const known = (create ? document : base).poleis?.[name]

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

      if (!create) {
        requirePolis({
          document: base,
          name,
        })
      }

      const poleis = {
        ...base.poleis,
        [name]: withEntry({
          polis: {
            folders: [],
            accounts: [],
            ...known,
            ...change,
          },
          add,
          drop,
        }),
      }
      const issues = poleisIssues({
        poleis,
        accounts: {
          ...base.accounts,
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
        ...base,
        poleis,
      }
    },
  })
}

export const saveProjectPolis = ({
  name,
  project,
  attached,
  meta,
  ifRevision,
}: PolisWrite & {
  project: string
  attached: boolean
}): SavedPolis => writePoleisOncePerEventId({
  name,
  meta,
  ifRevision,
  update: ({ document: saved }) => {
    const document = withPoleisInUse({ document: saved })
    requirePolis({
      document,
      name,
    })
    const entry = document.projects[project] ?? refuse({
      message: `there is no project ${project}`,
      help: `Use one of ${Object.keys(document.projects).join(', ') || 'none yet'}`,
    })
    const unattached = { ...entry }
    delete unattached.poleis
    const before = poleisOfProject({
      document,
      project: entry,
    })
    const byItself = poleisOfProject({
      document,
      project: unattached,
    })
    const others = before.filter(polis => polis !== name)
    const withName = before.includes(name) ? before : [
      ...before,
      name,
    ]
    const after = attached ? withName : others

    if (!attached && !after.length && byItself.includes(name)) {
      inform({
        reason: `Project ${project} stays in polis ${name}: its folder or a Titan that shows it belongs there`,
        clear: 'Attach it to another polis first; then it can leave this one',
      })

      return document
    }

    const isByItself = !after.length || isDeepStrictEqual(
      new Set(after),
      new Set(byItself),
    )

    return {
      ...document,
      projects: {
        ...document.projects,
        [project]: isByItself ? unattached : {
          ...unattached,
          poleis: after,
        },
      },
    }
  },
})

const projectsWith = ({
  document,
  change,
}: {
  document: SettingsDocument
  change({ poleis }: { poleis: string[] }): string[]
}): SettingsDocument['projects'] => Object.fromEntries(Object.entries(document.projects).map(([
  name,
  {
    poleis,
    ...project
  },
]) => {
  const changed = poleis && change({ poleis })

  return [
    name,
    changed?.length ? {
      ...project,
      poleis: changed,
    } : project,
  ]
}))

export function renamePolis({
  name,
  to,
  meta,
  ifRevision,
}: PolisWrite & { to: string }): SavedPolis & { titans: string[] } {
  checkName({ name: to })
  const files = [
    polisFile,
    archiveFile,
    nightRulesFile,
    nightIdentityFile,
  ].map(fileOf => ({
    from: fileOf({ polis: name }),
    target: fileOf({ polis: to }),
  }))
  let titans: string[] = []
  const saved = writePoleisOncePerEventId({
    name: to,
    meta,
    ifRevision,
    update: ({ document: kept }) => {
      const document = withPoleisInUse({ document: kept })
      requirePolis({
        document,
        name,
      })

      if (document.poleis?.[to]) {
        refuse({
          message: `polis ${to} already exists`,
          help: 'Choose another name',
        })
      }

      const memories = files.map(({
        from,
        target,
      }) => ({
        target,
        text: readMemory({ file: from }),
      }))

      for (const {
        target,
        text,
      } of memories) {
        const held = readMemory({ file: target })

        if (held && held !== text) {
          refuse({
            message: `memory/${target} still holds the memory of an earlier polis ${to}`,
            help: 'Choose another name',
          })
        }
      }

      for (const {
        target,
        text,
      } of memories.filter(({ text }) => text)) {
        saveMemory({
          file: target,
          text,
        })
      }

      titans = titansIn({
        document,
        polis: name,
      }).map(([
        id,
        titan,
      ]) => {
        titan.polis = to

        return id
      })

      return {
        ...document,
        poleis: Object.fromEntries(Object.entries(document.poleis ?? {}).map(([
          known,
          polis,
        ]) => [
          known === name ? to : known,
          polis,
        ])),
        projects: projectsWith({
          document,
          change: ({ poleis }) => poleis.map(polis => polis === name ? to : polis),
        }),
      }
    },
  })

  if (saved.changed.length) {
    for (const { from } of files) {
      rmSync(
        memoryPath({ file: from }),
        { force: true },
      )
    }
  }

  return {
    ...saved,
    titans,
  }
}

export const removePolis = ({
  name,
  meta,
  ifRevision,
}: PolisWrite): SavedPolis => writePoleisOncePerEventId({
  name,
  meta,
  ifRevision,
  update: ({ document }) => {
    requirePolis({
      document,
      name,
    })
    const titans = titansIn({
      document,
      polis: name,
    }).map(([
      id,
      titan,
    ]) => titan.name ?? id)

    if (titans.length) {
      refuse({
        message: `polis ${name} still has ${titans.join(', ')}, and a Titan without a polis starts no worker`,
        help: 'Set titans.<id>.polis to another polis first',
      })
    }

    const {
      poleis = {},
      ...withoutPoleis
    } = document
    const left = Object.fromEntries(Object.entries(poleis).filter(([known]) => known !== name))

    return {
      ...withoutPoleis,
      ...Object.keys(left).length ? { poleis: left } : {},
      projects: projectsWith({
        document,
        change: ({ poleis }) => poleis.filter(polis => polis !== name),
      }),
    }
  },
})

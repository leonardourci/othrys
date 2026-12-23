import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RELEASE_TAG } from '#cli/version.ts'
import { canaryTime } from '#cli/version-name.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import { UPGRADE_NOTES_ID_PREFIX } from '#upgrade/model.ts'
import type { Changelog, ChangelogItem } from './notes.ts'

export const FOR_AGENTS = 'For agents'
const INLINE_ITEMS = 5
const INLINE_LENGTH = 200
const AFTER_NOTES = 'Otherwise don\'t message it.'

interface UpgradeNotice {
  id: string
  text: string
  titans: string[]
}

interface LastStart {
  label?: string
  items: string[]
  lastUpgrade?: { items: string[] }
  // Each upgrade's message until every Titan it was for has posted it, so a later upgrade never drops an earlier one.
  notices?: UpgradeNotice[]
}

let running: Changelog | undefined

const lastStartFile = () => join(
  othrysHome(),
  'changelog-last-start.json',
)

function readLastStart(): LastStart | undefined {
  try {
    return JSON.parse(readFileSync(
      lastStartFile(),
      'utf8',
    )) as LastStart
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

const saveLastStart = ({ lastStart }: { lastStart: LastStart }) => replaceFile({
  path: lastStartFile(),
  text: JSON.stringify(lastStart),
})

const dayOf = ({ at }: { at: Date }) => at.toLocaleDateString(
  'en-GB',
  {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  },
)

function buildName({ label }: { label?: string }): string | undefined {
  if (!label) {
    return undefined
  }

  if (RELEASE_TAG.test(label)) {
    return label.slice(1)
  }

  const at = canaryTime({ label })

  return at && dayOf({ at })
}

const inline = ({ item }: { item: ChangelogItem }) => item.text.length <= INLINE_LENGTH
  && !item.text.includes('\n')

function pointer({ count }: { count: number }) {
  if (count === 1) {
    return [
      'A change for agents came with it; read it with `othrys changelog --agents --last-upgrade`.',
      `If a running worker needs it for what it is doing now, tell it. ${AFTER_NOTES}`,
    ]
  }

  return [
    `${count} changes for agents came with it; read them with \`othrys changelog --agents --last-upgrade\`.`,
    `If a running worker needs one of them for what it is doing now, tell it that one. ${AFTER_NOTES}`,
  ]
}

function upgradeText({
  from,
  to,
  items,
}: {
  from?: string
  to?: string
  items: ChangelogItem[]
}): string {
  const toName = buildName({ label: to }) ?? 'this build'
  const fromName = buildName({ label: from })
  const fromText = !fromName || fromName === toName ? 'the previous build' : fromName
  const upgraded = `Othrys was upgraded from ${fromText} to ${toName}.`

  if (items.length > INLINE_ITEMS || !items.every(item => inline({ item }))) {
    const [
      read,
      tell,
    ] = pointer({ count: items.length })

    return `${upgraded} ${read}\n${tell}`
  }

  return [
    `${upgraded} What agents need to know:`,
    ...items.map(item => `- ${item.text}`),
    `If a running worker needs one of these for what it is doing now, tell it that one. ${AFTER_NOTES}`,
  ].join('\n')
}

export function recordStart({
  changelog,
  label,
  titans,
  at,
}: {
  changelog?: Changelog
  label?: string
  titans: string[]
  at: string
}) {
  running = changelog

  if (!changelog) {
    return
  }

  const saved = readLastStart()
  const keys = [...new Set(changelog.items.map(item => item.key))]
  const known = new Set(saved?.items)
  const added = saved ? keys.filter(key => !known.has(key)) : []
  const addedKeys = new Set(added)
  const forAgents = changelog.items.filter(item => item.section === FOR_AGENTS
    && addedKeys.has(item.key))
  const notice = forAgents.length ? {
    id: `${UPGRADE_NOTES_ID_PREFIX}${at}`,
    text: upgradeText({
      from: saved?.label,
      to: label,
      items: forAgents,
    }),
    titans,
  } : undefined

  saveLastStart({
    lastStart: {
      label,
      items: keys,
      lastUpgrade: added.length ? { items: added } : saved?.lastUpgrade,
      notices: [
        ...saved?.notices ?? [],
        ...notice ? [notice] : [],
      ],
    },
  })
}

export const runningChangelog = () => running

export const lastUpgradeKeys = () => readLastStart()?.lastUpgrade?.items ?? []

export function upgradeNoticesFor({ titanId }: { titanId: string }) {
  return (readLastStart()?.notices ?? []).filter(notice => notice.titans.includes(titanId))
}

export function upgradeNoticePosted({
  titanId,
  id,
}: {
  titanId: string
  id: string
}) {
  const lastStart = readLastStart()

  if (!lastStart?.notices) {
    return
  }

  lastStart.notices = lastStart.notices
    .map(notice => notice.id === id ? {
      ...notice,
      titans: notice.titans.filter(titan => titan !== titanId),
    } : notice)
    .filter(notice => notice.titans.length)
  saveLastStart({ lastStart })
}

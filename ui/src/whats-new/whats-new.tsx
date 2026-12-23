import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Changelog, ChangelogItem, ChangelogRelease } from '#changelog/notes.ts'
import { isNew, sameSeen, seenAfter, type SeenChanges } from '#changelog/seen.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import { upgradeStatus } from '#web-app/about.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { panelId, tabId, Tabs } from '#web-shared/ui/tabs.tsx'

interface Group {
  id: string
  label: string
  intro?: string
  items: ChangelogItem[]
}

const PREFIX = 'whats-new'
const TABS = [
  {
    id: 'new',
    label: 'New for you',
  },
  {
    id: 'history',
    label: 'History',
  },
]

function useChangelog() {
  const [
    changelog,
    setChangelog,
  ] = useState<Changelog>()

  useEffect(
    () => {
      fetch(
        '/changelog.json',
        { cache: 'no-cache' },
      )
        .then(response => response.ok ? response.json() as Promise<Changelog> : undefined)
        .then(
          setChangelog,
          () => setChangelog(undefined),
        )
    },
    [],
  )

  return changelog
}

const dayLabel = ({ date }: { date: string }) => new Date(`${date}T00:00:00Z`).toLocaleDateString(
  undefined,
  {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  },
)

function groups({
  items,
  releases,
}: {
  items: ChangelogItem[]
  releases: ChangelogRelease[]
}): Group[] {
  const found: Group[] = []

  for (const item of items) {
    const id = item.release ?? item.date
    const group = found.find(candidate => candidate.id === id)

    if (group) {
      group.items.push(item)
      continue
    }

    const release = releases.find(candidate => candidate.version === item.release)
    found.push({
      id,
      label: release ? `Othrys ${release.version}: ${release.title}` : dayLabel({ date: item.date }),
      intro: release?.intro,
      items: [item],
    })
  }

  return found
}

function Items({
  items,
  sections,
}: {
  items: ChangelogItem[]
  sections: string[]
}) {
  const shown = sections.filter(section => items.some(item => item.section === section))

  return shown.map(section => {
    const inSection = items.filter(item => item.section === section)
    const list = (
      <ul className="m-0 grid list-none gap-2 p-0">
        {inSection.map(item => <li key={`${item.key}-${item.text}`}><RichText text={item.text} /></li>)}
      </ul>
    )

    return inSection[0]?.fold ? (
      <Disclosure key={section} title={section} className="text-muted">{list}</Disclosure>
    ) : (
      <section key={section} className="grid gap-1.5" aria-label={section}>
        <span className="eyebrow">{section}</span>
        {list}
      </section>
    )
  })
}

function Groups({
  shown,
  sections,
}: {
  shown: Group[]
  sections: string[]
}) {
  return shown.map(group => (
    <section key={group.id} className="grid gap-3 border-t border-line pt-3 first-of-type:border-t-0 first-of-type:pt-0" aria-label={group.label}>
      <h3 className="m-0 font-brand text-pane font-bold">{group.label}</h3>
      {group.intro && <RichText text={group.intro} />}
      <Items items={group.items} sections={sections} />
    </section>
  ))
}

function NewForYou({
  status,
  upgrade,
  unseen,
  sections,
}: {
  status?: UpgradeStatus
  upgrade(): void
  unseen: Group[]
  sections: string[]
}) {
  const available = !!status?.available
  const coming = status?.coming
  const comingGroups = coming ? groups(coming) : []

  return (
    <>
      {available && (
        <div className="upgrade-offer grid gap-3 rounded-md border border-gold-line bg-gold-wash px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {upgradeStatus({ upgrade: status })}
              {' '}Upgrading restarts Othrys. Workers stop for a moment and pick up where they were.
            </span>
            <Button variant="primary" onClick={upgrade}>Upgrade</Button>
          </div>
          {comingGroups.length > 0 && (
            <section className="grid gap-3" aria-label="Not installed yet">
              <span className="eyebrow">Not installed yet</span>
              <Groups shown={comingGroups} sections={coming?.sections ?? sections} />
            </section>
          )}
        </div>
      )}
      {available && unseen.length > 0 && <span className="eyebrow">In this version</span>}
      {unseen.length ? <Groups shown={unseen} sections={sections} /> : !available && <p className="m-0 text-muted">Nothing new since you last looked.</p>}
    </>
  )
}

export function WhatsNew({
  status,
  upgrade,
  checkUpgrade,
  seen,
  markSeen,
}: {
  status?: UpgradeStatus
  upgrade(): void
  // Opening the window asks the server for a fresh check, so it does not show a day-old one.
  checkUpgrade(): void
  seen?: SeenChanges
  markSeen({ seen }: { seen: SeenChanges }): void
}) {
  const changelog = useChangelog()
  const [
    opened,
    setOpened,
  ] = useState(false)
  const [
    boundary,
    setBoundary,
  ] = useState<SeenChanges>()
  const [
    tab,
    setTab,
  ] = useState('new')
  const marked = useRef('')
  const items = changelog?.items ?? []
  const releases = changelog?.releases ?? []
  const sections = changelog?.sections ?? []
  const available = !!status?.available
  const coming = available ? status?.coming : undefined
  const target = available ? status?.target ?? '' : undefined
  const dot = seen !== undefined && (items.some(item => isNew({
    item,
    seen,
  })) || (available && (coming ? coming.items.some(item => isNew({
    item,
    seen,
  })) : target !== seen.upgrade)))

  if (opened && boundary === undefined && seen !== undefined) {
    setBoundary(seen)
  }

  const unseen = groups({
    items: boundary === undefined ? [] : items.filter(item => isNew({
      item,
      seen: boundary,
    })),
    releases,
  })
  const history = groups({
    items,
    releases,
  })

  useEffect(
    () => {
      if (boundary === undefined || seen === undefined || !changelog) {
        return
      }

      const next = seenAfter({
        seen,
        installed: changelog,
        coming,
        target,
      })
      const sent = JSON.stringify(next)

      if (!sameSeen({
        first: next,
        second: seen,
      }) && marked.current !== sent) {
        marked.current = sent
        markSeen({ seen: next })
      }
    },
    [
      boundary,
      seen,
      changelog,
      coming,
      target,
      markSeen,
    ],
  )

  const open = () => {
    checkUpgrade()
    setOpened(true)
    setBoundary(seen)
    setTab('new')
  }

  const close = () => {
    setOpened(false)
    setBoundary(undefined)
  }

  const panel = tab === 'new' ? (
    <NewForYou
      status={status}
      upgrade={() => {
        close(); upgrade()
      }}
      unseen={unseen}
      sections={sections}
    />
  ) : history.length ? <Groups shown={history} sections={sections} /> : <p className="m-0 text-muted">No changes recorded in this build yet.</p>

  return (
    <>
      <div className="whats-new relative inline-flex font-sans text-ui font-normal">
        <IconButton icon="whats-new" label={dot ? "What's new: something new" : "What's new"} onClick={open} />
        {dot && <span className="whats-new-dot pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-gold-fill" aria-hidden="true" />}
      </div>
      {opened && createPortal(
        <Dialog
          title="What's new"
          className="whats-new-window max-phone:m-0 max-phone:h-dvh! max-phone:max-h-none! max-phone:w-screen! max-phone:max-w-none! max-phone:rounded-none max-phone:border-0"
          close={close}
        >
          <div className="px-4 pt-2">
            <Tabs
              tabs={TABS}
              selected={tab}
              select={({ id }) => setTab(id)}
              prefix={PREFIX}
              label="What's new"
            />
          </div>
          <div
            role="tabpanel"
            id={panelId({
              prefix: PREFIX,
              id: tab,
            })}
            aria-labelledby={tabId({
              prefix: PREFIX,
              id: tab,
            })}
            className="dialog-body grid min-h-0 content-start gap-4 overflow-auto px-4 pt-3 pb-3.5"
          >
            {panel}
          </div>
        </Dialog>,
        document.body,
      )}
    </>
  )
}

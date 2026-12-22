import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChangelogItem, ChangelogRelease } from '#changelog/notes.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import { upgradeStatus } from '#web-app/about.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { panelId, tabId, Tabs } from '#web-shared/ui/tabs.tsx'

interface Changelog {
  items: ChangelogItem[]
  releases: ChangelogRelease[]
  sections: string[]
}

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

// The build writes changelog.json beside the page; its name is stable, so the page asks past the
// day-long cache to see an upgrade's notes at once. A build without one shows an empty window.
function useChangelog() {
  const [
    changelog,
    setChangelog,
  ] = useState<Changelog>()

  useEffect(
    () => {
      fetch(
        'changelog.json',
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

// Unreleased items group by day; released ones by version, with the release's title and text.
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
    const last = found.at(-1)

    if (last?.id === id) {
      last.items.push(item)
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
    <section key={group.id} className="grid gap-3 border-t border-line pt-3 first:border-t-0 first:pt-0" aria-label={group.label}>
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

  return (
    <>
      {available && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gold-line bg-gold-wash px-3 py-2">
          <span>
            {upgradeStatus({ upgrade: status })}
            {' '}Upgrading restarts the server; workers keep going and the page reconnects.
          </span>
          <Button variant="primary" onClick={upgrade}>Upgrade</Button>
        </div>
      )}
      {unseen.length ? <Groups shown={unseen} sections={sections} /> : !available && <p className="m-0 text-muted">Nothing new since you last looked.</p>}
    </>
  )
}

// The gift next to the Othrys name: its dot means a newer build is out or there are notes not seen yet.
export function WhatsNew({
  status,
  upgrade,
  seen,
  markSeen,
}: {
  status?: UpgradeStatus
  upgrade(): void
  seen: string
  markSeen({ key }: { key: string }): void
}) {
  const changelog = useChangelog()
  const [
    openedSeen,
    setOpenedSeen,
  ] = useState<string>()
  const [
    tab,
    setTab,
  ] = useState('new')
  // Opening the window clears the upgrade dot until the next check.
  const [
    answeredCheck,
    setAnsweredCheck,
  ] = useState<string>()
  const items = changelog?.items ?? []
  const releases = changelog?.releases ?? []
  const sections = changelog?.sections ?? []
  const newest = items[0]?.key ?? ''
  const fresh = newest > seen
  const dot = (!!status?.available && answeredCheck !== status.checkedAt) || fresh
  const unseen = groups({
    items: items.filter(item => item.key > (openedSeen ?? seen)),
    releases,
  })
  const history = groups({
    items,
    releases,
  })

  const open = () => {
    setOpenedSeen(seen)
    setAnsweredCheck(status?.checkedAt)
    setTab('new')

    if (fresh) {
      markSeen({ key: newest })
    }
  }

  const panel = tab === 'new' ? (
    <NewForYou
      status={status}
      upgrade={() => {
        setOpenedSeen(undefined); upgrade()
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
      {/* The window opens on the page body so it takes none of the name's lettering. */}
      {openedSeen !== undefined && createPortal(
        <Dialog
          title="What's new"
          className="whats-new-window max-phone:m-0 max-phone:h-dvh! max-phone:max-h-none! max-phone:w-screen! max-phone:max-w-none! max-phone:rounded-none max-phone:border-0"
          close={() => setOpenedSeen(undefined)}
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

import { activateDisclosure, useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { changelogGroups, type ChangelogGroup } from '#changelog/groups.ts'
import { linkedText } from '#changelog/linked-text.ts'
import type { Changelog, ChangelogItem } from '#changelog/notes.ts'
import { isNew, sameSeen, seenAfter, type SeenChanges } from '#changelog/seen.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import { upgradeStatus } from '#web-app/about.tsx'
import { ReleaseFilm } from './release-film.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'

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

function groupsWith({
  groups,
  query,
}: {
  groups: ChangelogGroup[]
  query: string
}): ChangelogGroup[] {
  if (!query.trim()) {
    return groups
  }

  const rows = groups.flatMap(group => group.items.map(item => prepareRow({
    item: {
      title: item.text,
      item,
    },
    fallback: `${group.label} ${item.section} ${item.text}`,
  })))
  const found = new Set(filterRows({
    rows,
    query,
  }).map(({ row }) => row.item.item))

  return groups.map(group => ({
    ...group,
    items: group.items.filter(item => found.has(item)),
  })).filter(group => group.items.length)
}

const countItems = ({ groups }: { groups: ChangelogGroup[] }) => groups.reduce(
  (
    sum,
    { items },
  ) => sum + items.length,
  0,
)

function Items({
  items,
  sections,
  unread,
  searching,
}: {
  searching: boolean
  items: ChangelogItem[]
  sections: string[]
  unread({ item }: { item: ChangelogItem }): boolean
}) {
  const shown = sections.filter(section => items.some(item => item.section === section))

  return shown.map(section => {
    const inSection = items.filter(item => item.section === section)
    const list = (
      <ul className="m-0 grid list-disc gap-1.5 pl-5">
        {inSection.map(item => unread({ item }) ? (
          <li key={`${item.key}-${item.text}`} className="whats-new-unread marker:text-gold">
            <span className="sr-only">Not read yet: </span>
            <RichText text={linkedText({ item })} />
          </li>
        ) : <li key={`${item.key}-${item.text}`} className="marker:text-muted"><RichText text={linkedText({ item })} /></li>)}
      </ul>
    )

    return inSection[0]?.fold ? (
      <Disclosure
        key={section}
        title={section}
        className="text-muted"
        open={searching || undefined}
      >{list}
      </Disclosure>
    ) : (
      <section key={section} className="grid gap-1.5" aria-label={section}>
        <span className="eyebrow">{section}</span>
        {list}
      </section>
    )
  })
}

function Group({
  group,
  sections,
  unread,
  searching,
  installed = false,
}: {
  searching: boolean
  group: ChangelogGroup
  sections: string[]
  unread({ item }: { item: ChangelogItem }): boolean
  installed?: boolean
}) {
  return (
    <section
      className={installed ? 'whats-new-installed grid gap-3 rounded-md border border-gold-line px-3 py-2.5' : 'grid gap-3'}
      aria-label={group.label}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 font-brand text-pane font-bold">{group.label}</h3>
        {installed && <Chip look="selected">You have this</Chip>}
      </div>
      {group.film && (
        <ReleaseFilm youtube={group.film.youtube} poster={group.film.poster} version={group.id} />
      )}
      {group.intro && <RichText text={group.intro} />}
      <Items
        items={group.items}
        sections={sections}
        unread={unread}
        searching={searching}
      />
    </section>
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
  checkUpgrade(): void
  seen?: SeenChanges
  markSeen({ seen }: { seen: SeenChanges }): void
}) {
  const changelog = useChangelog()
  const [
    opened,
    ,
    closeOpened,
    showOpened,
  ] = useDisclosure({ initial: false })
  const [
    boundary,
    setBoundary,
  ] = useState<SeenChanges>()
  const marked = useRef('')
  const search = useListSearch()
  const { query } = search
  const searching = query.trim() !== ''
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

  const allInstalled = changelogGroups({
    items,
    releases,
  })
  const installed = groupsWith({
    groups: allInstalled,
    query,
  })
  const comingGroups = groupsWith({
    groups: coming ? changelogGroups(coming) : [],
    query,
  })
  const unread = ({ item }: { item: ChangelogItem }) => boundary !== undefined && isNew({
    item,
    seen: boundary,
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
    search.type({ query: '' })
    showOpened()
    setBoundary(seen)
  }

  const close = () => {
    closeOpened()
    setBoundary(undefined)
  }

  return (
    <>
      <div className="whats-new relative inline-flex font-sans text-ui font-normal">
        <IconButton
          icon="whats-new"
          label={dot ? "What's new: something new" : "What's new"}
          aria-expanded={opened}
          onClick={() => activateDisclosure({
            open: opened,
            show: open,
            hide: close,
          })}
        />
        {dot && <span className="whats-new-dot pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-gold-fill" aria-hidden="true" />}
      </div>
      {opened && createPortal(
        <Dialog
          title="What's new"
          className="whats-new-window h-dialog-height w-dialog-wide! max-phone:m-0 max-phone:h-dvh! max-phone:max-h-none! max-phone:w-screen! max-phone:max-w-none! max-phone:rounded-none max-phone:border-0"
          close={close}
        >
          <SearchedList
            label="Search what's new"
            search={search}
            hits={countItems({
              groups: [
                ...comingGroups,
                ...installed,
              ],
            })}
          >
            <div className="dialog-body grid min-h-0 flex-1 content-start gap-5 overflow-auto px-4 pt-1.5 pb-3.5">
              {available && (
                <div className="upgrade-offer grid gap-4 rounded-md border border-gold-line bg-gold-wash px-3 py-2">
                  <div className="flex items-center gap-3 max-phone:flex-wrap">
                    <span className="min-w-0 flex-1">
                      {upgradeStatus({ upgrade: status })}
                      {' '}Upgrading restarts Othrys. Workers stop for a moment and pick up where they were.
                    </span>
                    <Button
                      className="shrink-0"
                      variant="primary"
                      onClick={() => {
                        close(); upgrade()
                      }}
                    >Upgrade
                    </Button>
                  </div>
                  {comingGroups.length > 0 && (
                    <section className="grid gap-4" aria-label="Not installed yet">
                      <span className="eyebrow">Not installed yet</span>
                      {comingGroups.map(group => (
                        <Group
                          key={group.id}
                          group={group}
                          sections={coming?.sections ?? sections}
                          unread={unread}
                          searching={searching}
                        />
                      ))}
                    </section>
                  )}
                </div>
              )}
              {installed.map(group => (
                <Group
                  key={group.id}
                  group={group}
                  sections={sections}
                  unread={unread}
                  searching={searching}
                  installed={group.id === allInstalled[0]!.id}
                />
              ))}
              {!allInstalled.length && !available && <p className="m-0 text-muted">No changes recorded in this build yet.</p>}
            </div>
          </SearchedList>
        </Dialog>,
        document.body,
      )}
    </>
  )
}

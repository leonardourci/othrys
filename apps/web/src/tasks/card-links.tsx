import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { createContext, useContext, useState } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { checksCancelled, failedChecks, type Link } from '#tasks/delivery/model.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ChipButton, ChipLink, ChipList } from '#web-shared/ui/chip.tsx'
import { openDocument } from '#web-memory/open-document.ts'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { Tooltip, LINK_TOOLTIP_DELAY } from '#web-shared/ui/tooltip.tsx'

const LINK_TONES: Record<string, string> = {
  open: 'bg-green',
  merged: 'bg-purple',
  failing: 'bg-coral',
  closed: 'bg-red',
}

const CLOSED_LINKS = 2
const OPEN_LINKS = 3
const LINKS_READ_AT_A_GLANCE = 10
export const LINK_ICONS: Record<string, string> = {
  github_pr: 'github',
  linear: 'linear',
  url: 'paperclip',
  document: 'file',
}

export const LinkTitanContext = createContext<string | undefined>(undefined)

const CHECK_LABELS: Record<string, string> = {
  failing: 'checks failed',
  cancelled: 'checks cancelled',
}

const linkState = ({ link }: { link: Link }) => {
  if (link.state !== 'open') {
    return link.state
  }

  if (failedChecks({ checks: link.checks }) > 0) {
    return 'failing'
  }

  return checksCancelled({ checks: link.checks }) ? 'cancelled' : link.state
}

const blockerLabel = ({ link }: { link: Link }) => {
  if (link.state !== 'open') {
    return undefined
  }

  if (link.conflicts) {
    return 'conflicts'
  }

  if (link.changesRequested?.length) {
    return 'changes requested'
  }

  return checksCancelled({ checks: link.checks }) ? 'cancelled' : undefined
}

// A link without a number or title shows the end of its path; the tooltip keeps the full URL.
const shortUrl = ({ url }: { url: string }) => {
  try {
    const parsed = new URL(url)

    return parsed.pathname.split('/').filter(Boolean)
      .at(-1) ?? parsed.host
  } catch {
    return url.slice(url.lastIndexOf('/') + 1)
  }
}

function namesOf({ link }: { link: Link }) {
  const number = link.kind === 'linear'
    ? /\/issue\/([a-z]+-\d+)/i.exec(link.url)?.[1] || ''
    : link.number && `#${link.number}` || ''
  const title = link.title || number || shortUrl({ url: link.url })

  return {
    number,
    title,
    full: number && link.title ? `${number} · ${title}` : number || title,
  }
}

export function LinkChip({
  link,
  expanded,
  row,
}: {
  link: Link
  expanded: boolean
  row?: ReturnType<ReturnType<typeof useListSearch>['row']>
}) {
  const titanId = useContext(LinkTitanContext)
  const {
    number,
    title,
    full,
  } = namesOf({ link })
  const label = expanded ? full : number || title
  const state = linkState({ link })
  const tone = LINK_TONES[state ?? ''] ?? 'bg-muted'
  const checks = link.checks && <span>Checks: {link.checks}</span>
  const blocked = blockerLabel({ link })
  let pending: string | undefined

  if (link.state !== 'merged' && link.mergeAttempt) {
    pending = link.mergeAttempt.outcome === 'queued' ? 'merge queued' : 'merge unconfirmed'
  }

  const tooltip = (
    <><strong>{title}</strong><span>{link.url}</span>{checks}
      {blocked && <span>{blocked}</span>}
      {pending && <span>{link.mergeAttempt?.detail || pending}</span>}
    </>
  )
  const icon = LINK_ICONS[link.kind]

  if (link.kind === 'document') {
    return (
      <Tooltip delay={LINK_TOOLTIP_DELAY} content={tooltip}>
        <ChipButton
          {...row}
          className="card-link data-marked:bg-hover"
          icon={icon}
          disabled={!titanId}
          onClick={() => titanId && openDocument({
            titanId,
            file: link.url,
            name: title,
          })}
        >{title}
        </ChipButton>
      </Tooltip>
    )
  }

  return (
    <Tooltip delay={LINK_TOOLTIP_DELAY} content={tooltip}>
      <ChipLink
        {...row}
        className="card-link data-marked:bg-hover"
        icon={icon}
        href={link.url}
        target="_blank"
        rel="noreferrer"
      >
        {state && <i className={`link-state size-1.5 shrink-0 rounded-full ${tone} link-${state}`} aria-label={CHECK_LABELS[state] ?? state} />}
        <span className="truncate">{label}{blocked && ` · ${blocked}`}{pending && ` · ${pending}`}</span>
      </ChipLink>
    </Tooltip>
  )
}

function SearchedLinks({ links }: { links: Link[] }) {
  const search = useListSearch()
  const found = filterRows({
    rows: links.map(link => {
      const { full } = namesOf({ link })

      return prepareRow({
        item: {
          title: full,
          link,
        },
        fallback: `${full} ${link.url} ${link.state ?? ''}`,
      })
    }),
    query: search.query,
  })

  return (
    <SearchedList
      label="Search links"
      search={search}
      hits={found.length}
      inline
      open={({ index }) => document.getElementById(search.row({ index }).id)?.click()}
    >
      <ChipList>
        {found.map((
          { row: { item: { link } } },
          index,
        ) => (
          <LinkChip
            key={link.url}
            link={link}
            expanded
            row={search.row({ index })}
          />
        ))}
      </ChipList>
    </SearchedList>
  )
}

export function CardLinks({
  links,
  expanded,
}: {
  links: Link[]
  expanded: boolean
}) {
  const [
    all,
    setAll,
  ] = useState(false)
  const limit = expanded ? OPEN_LINKS : CLOSED_LINKS
  const shown = all ? links : links.slice(
    0,
    limit,
  )

  const searchable = expanded && all && links.length > LINKS_READ_AT_A_GLANCE

  if (!links.length) {
    return null
  }

  return (
    <ChipList className={`card-links shrink-0 [&_h3]:m-0 [&_h3]:basis-full ${expanded ? 'expanded' : ''}`} aria-label="Task links">
      {expanded && <h3 className="eyebrow">Links</h3>}
      {searchable
        ? <div className="basis-full"><SearchedLinks links={links} /></div>
        : shown.map(link => <LinkChip key={link.url} link={link} expanded={expanded} />)}
      {links.length > limit && (
        <Button
          className="quiet px-1.25 py-0.5 text-meta"
          aria-expanded={all}
          onClick={() => setAll(current => disclosureValue({
            current,
            opened: true,
            closed: false,
          }))}
        >
          {all ? 'Show fewer' : `+${links.length - limit}${expanded ? ' more' : ''}`}
        </Button>
      )}
    </ChipList>
  )
}

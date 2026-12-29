import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { useTitan } from '#web-connection/connection.ts'
import { HYPNOS_FIXED_RULES } from '#hypnos/rules.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { ComposerField, type ComposerFieldHandle } from '#web-chat/composer-field.tsx'
import { focusAtEnd } from '#web-chat/composer-editable.ts'
import { hasPendingImage } from '#web-chat/draft.ts'
import { titanTitle } from '#web-app/view.ts'
import { composing } from '#web-shared/ime.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Chip, ChipButton, ChipList, ChipTrigger, AddChip } from '#web-shared/ui/chip.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { useHypnos } from './resource.ts'
import { type EditOutcome, useHypnosRules } from './rules-resource.ts'
import { useHypnosView } from './view.tsx'

const SUGGESTIONS = [
  'Merge when checks pass',
  'Release when checks pass',
  'Ask before a release',
]

type RulesConnection = Pick<ReturnType<typeof useTitan>, 'connected' | 'commandFor' | 'navigation'>

interface Draft {
  text: string
  before?: string
}

const holdsNewText = ({ draft }: { draft: Draft }) => draft.text.trim() !== (draft.before ?? '')

function PreferenceField({
  draft,
  change,
  finish,
  cancel,
}: {
  draft: Draft
  change({ draft }: { draft: Draft }): void
  finish(): void
  cancel(): void
}) {
  const field = useRef<ComposerFieldHandle>(null)
  const cancelled = useRef(false)

  useLayoutEffect(
    () => {
      const input = field.current?.input

      if (input) {
        focusAtEnd({
          field: input,
          preventScroll: true,
        })
      }
    },
    [],
  )

  return (
    <ComposerField
      ref={field}
      label="Preference"
      placeholder="What agents may decide alone, and what waits for you"
      value={draft.text}
      change={({ text }) => {
        if (!cancelled.current) {
          change({
            draft: {
              ...draft,
              text,
            },
          })
        }
      }}
      onBlur={() => {
        if (!cancelled.current) {
          finish()
        }
      }}
      onKeyDown={({ event }) => {
        if (event.defaultPrevented || composing({ event: event.nativeEvent })) {
          return
        }

        if (event.key === 'Enter') {
          event.preventDefault()
          finish()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          cancelled.current = true
          cancel()
        }
      }}
    />
  )
}

function RulesEditor({
  titanId,
  title,
  connection,
  draft,
  changeDraft,
  search,
  saving,
  settleEdit,
  close,
}: {
  titanId: string
  title: string
  connection: RulesConnection
  draft?: Draft
  changeDraft({ draft }: { draft?: Draft }): void
  search: ReturnType<typeof useListSearch>
  saving: boolean
  settleEdit({
    write,
    draft,
  }: {
    write: Promise<EditOutcome>
    draft?: Draft
  }): Promise<EditOutcome>
  close(): void
}) {
  const view = useHypnosView()
  const mode = useHypnos()
  const rules = useHypnosRules({
    titanId,
    command: connection.commandFor({ id: titanId }),
    connected: connection.connected,
    revision: mode.view?.revision,
  })
  const unfilteredRules = useRef(rules.text)
  const filtered = !!search.query.trim()
  useLayoutEffect(
    () => {
      if (!filtered) {
        unfilteredRules.current = rules.text
      }
    },
    [
      filtered,
      rules.text,
    ],
  )

  const finished = useRef<Draft>(undefined)
  const [
    checking,
    setChecking,
  ] = useState(false)
  const [
    startError,
    setStartError,
  ] = useState('')
  const editable = rules.loaded && connection.connected && !rules.readOnly && !checking
  const choices = [
    ...rules.lines.filter(rule => !SUGGESTIONS.includes(rule)),
    ...SUGGESTIONS,
  ]
  const matches = filterRows({
    rows: choices.map(rule => prepareRow({ item: { title: rule } })),
    query: search.query,
  }).map(match => match.row.item.title)
  const hitsWithOpenDraft = draft ? matches.length + 1 : matches.length

  const imageLoading = !!draft && hasPendingImage({ text: draft.text })

  const finish = () => {
    if (!draft || !editable || imageLoading || finished.current === draft) {
      return
    }

    finished.current = draft
    const text = draft.text.replace(
      /[\r\n]+/g,
      ' ',
    ).trim()
    changeDraft({})

    if (!text || text === draft.before) {
      return
    }

    const preference = {
      ...draft,
      text,
    }

    return settleEdit({
      write: rules.edit(preference),
      draft: preference,
    })
  }

  const startDraft = ({ draft }: { draft: Draft }) => {
    if (imageLoading) {
      return
    }

    finish()
    changeDraft({ draft })
  }

  const start = async ({ button }: { button: HTMLButtonElement }) => {
    setChecking(true)
    setStartError('')

    try {
      const verified = await rules.verify({
        reviewed: unfilteredRules.current,
        finish,
      })

      if (!button.isConnected) {
        return
      }

      if (!verified) {
        search.type({ query: '' })
        setStartError('Review the latest preferences before starting Hypnos.')

        return
      }

      view.switchMode({ enabled: true })
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error))
    } finally {
      setChecking(false)
    }
  }

  const startWarning = view.enabled ? '' : startError
  const error = rules.error || startWarning
  const action = view.enabled ? 'I’m back' : 'Start Hypnos'
  const scope = checking ? 'Checking preferences…' : 'Away for all Titans'
  const canStart = editable && !imageLoading && !rules.saving && !saving
  const disabled = view.returning || !connection.connected || (!view.enabled && !canStart)

  return (
    <Dialog
      title={title}
      lead={<Icon name="hypnos-sign" size={ICON_SIZE.heading} />}
      close={() => {
        finish()
        close()
      }}
      className="h-usage-window-height w-dialog-wide overflow-hidden"
    >
      <PendingStatus intents={view.returning ? mode.intents : rules.intents} />
      <div role="group" aria-label="Fixed rules" className="space-y-2 px-4 pt-4 text-ui text-red">
        {HYPNOS_FIXED_RULES.map(rule => <p key={rule} className="flex items-center gap-2"><Icon name="warning" size={ICON_SIZE.inline} />{rule}</p>)}
      </div>
      {error && <div className="px-4 pt-3"><ErrorBanner role="alert">{error}</ErrorBanner></div>}
      <SearchedList label="Search preferences" search={search} hits={hitsWithOpenDraft}>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {!rules.loaded && <p role="status" className="text-ui text-muted">Reading preferences…</p>}
          <ChipList role="group" aria-label="Preferences">
            {matches.map(rule => {
              const selected = rules.lines.includes(rule)

              if (SUGGESTIONS.includes(rule)) {
                const change = selected ? { before: rule } : { text: rule }

                return (
                  <ChipButton
                    key={rule}
                    look={selected ? 'primary' : 'plain'}
                    icon={selected ? 'check' : undefined}
                    aria-pressed={selected}
                    disabled={!editable}
                    onClick={() => void settleEdit({ write: rules.edit(change) })}
                  >{rule}
                  </ChipButton>
                )
              }

              return (
                <Chip
                  key={rule}
                  look="primary"
                  icon="check"
                  remove={editable ? {
                    label: `Remove ${rule}`,
                    run: () => void settleEdit({ write: rules.edit({ before: rule }) }),
                  } : undefined}
                >
                  <ChipTrigger
                    disabled={!editable}
                    aria-label={`Edit ${rule}`}
                    onClick={() => startDraft({
                      draft: {
                        before: rule,
                        text: rule,
                      },
                    })}
                  >{rule}
                  </ChipTrigger>
                </Chip>
              )
            })}
            <AddChip aria-label="Add preference" disabled={!editable} onClick={() => startDraft({ draft: { text: '' } })} />
          </ChipList>
          {draft && (
            <div className="mt-3"><PreferenceField
              key={draft.before ?? 'new'}
              draft={draft}
              change={changeDraft}
              finish={finish}
              cancel={() => changeDraft({})}
            />
            </div>
          )}
        </div>
      </SearchedList>
      <footer className="dialog-foot flex items-center justify-between gap-3 border-t border-line px-4 py-2.5">
        <span className="text-ui text-muted" aria-live="polite">{scope}</span>
        <Button
          key={action}
          variant="primary"
          className="shrink-0 max-phone:min-h-11"
          disabled={disabled}
          onMouseDown={event => event.preventDefault()}
          onClick={({ currentTarget }) => {
            if (view.enabled) {
              finish()
              view.switchMode({ enabled: false })
            } else {
              void start({ button: currentTarget })
            }
          }}
        >{action}
        </Button>
      </footer>
    </Dialog>
  )
}

export function HypnosRulesWindow({
  connection,
  titanId,
}: {
  connection: RulesConnection
  titanId: string
}) {
  const view = useHypnosView()
  const [
    draft,
    setDraft,
  ] = useState<Draft>()

  const search = useListSearch()
  const [
    pendingEdits,
    setPendingEdits,
  ] = useState(0)
  const open = view.rulesTitan === titanId

  useEffect(
    () => {
      if (!open) {
        search.type({ query: '' })
      }
    },
    [open],
  )

  if (!open) {
    return null
  }

  const settleEdit = async ({
    write,
    draft: refused,
  }: {
    write: Promise<EditOutcome>
    draft?: Draft
  }) => {
    setPendingEdits(count => count + 1)

    try {
      const outcome = await write

      if (outcome === 'refused') {
        search.type({ query: '' })

        if (refused) {
          setDraft(current => current && holdsNewText({ draft: current }) ? current : refused)
        }
      }

      return outcome
    } finally {
      setPendingEdits(count => count - 1)
    }
  }

  const identity = connection.navigation.titans.find(titan => titan.id === titanId)
  const name = identity ? titanTitle(identity) : titanId

  return (
    <RulesEditor
      titanId={titanId}
      title={`${name} · Hypnos`}
      connection={connection}
      draft={draft}
      changeDraft={({ draft }) => setDraft(draft)}
      search={search}
      saving={pendingEdits > 0}
      settleEdit={settleEdit}
      close={view.closeRules}
    />
  )
}

export function HypnosRulesMenuItem({ titanId }: { titanId: string }) {
  const view = useHypnosView()

  return (
    <Button
      role="menuitem"
      tabIndex={-1}
      variant="menu-choice"
      className="w-full flex-none"
      onClick={() => view.openRules({ titanId })}
    ><Icon name="hypnos-sign" size={ICON_SIZE.inline} /><span>Hypnos preferences</span>
    </Button>
  )
}

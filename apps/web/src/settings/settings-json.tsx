import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { SettingsText } from '#settings/text.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { matchesShortcut, REDO_LABEL, shortcutLabel, UNDO_LABEL } from '#web-shared/shortcuts.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { useTouch } from '#web-shared/screen.ts'
import { markUnfinished } from '#web-shared/unfinished.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Keycap } from '#web-shared/ui/keycap.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { changedLines } from './json-changes.ts'
import { useSettingsRevision } from './shared-settings.ts'

const SETTINGS_TEXT = 'settings-text'
const TOKENS = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?/g
const LINE = 'block min-h-5 px-3 data-changed:bg-gold-wash data-wrong:bg-red/8'
const NUMBER = 'block h-5 px-2.5 text-right data-changed:text-ink data-changed:shadow-changed-line data-wrong:font-bold data-wrong:text-red'

// KEEP: module state, so unsaved text outlives the view when the owner looks at Visual.
let unsaved: string | undefined

const keepUnsaved = ({ text }: { text?: string }) => {
  unsaved = text
  markUnfinished({
    owner: SETTINGS_TEXT,
    finished: text === undefined,
  })
}

// KEEP: Chromium loses the first character when it redoes a text that ends in a line break, so the field has none.
const withoutLastBreak = ({ answer }: { answer: unknown }) => {
  const next = answer as SettingsText

  return {
    ...next,
    text: next.text.trimEnd(),
  }
}

const toneOf = ({ match }: { match: RegExpExecArray }) => {
  const [
    , text,
    colon,
  ] = match

  if (!text) {
    return 'text-gold'
  }

  return colon ? 'text-blue' : 'text-green'
}

const Line = memo(({
  text,
  note,
  wrong,
}: {
  text: string
  note?: string
  wrong?: string
}) => {
  const parts = []
  let end = 0

  for (const match of text.matchAll(TOKENS)) {
    const [
      token,
      quoted,
    ] = match
    const shown = quoted ?? token
    parts.push(
      text.slice(
        end,
        match.index,
      ),
      <span key={match.index} className={toneOf({ match })}>{shown}</span>,
    )
    end = match.index + shown.length
  }

  const comment = wrong ?? note

  return (
    <span className={LINE} data-changed={note && !wrong ? '' : undefined} data-wrong={wrong ? '' : undefined}>
      {parts}
      {text.slice(end)}
      {comment && <span className={`ml-6 font-sans text-meta ${wrong ? 'text-red' : 'text-muted'}`}>{comment}</span>}
    </span>
  )
})

const countOf = ({
  count,
  one,
  many,
}: {
  count: number
  one: string
  many: string
}) => `${count} ${count === 1 ? one : many}`

export function SettingsJson({
  command,
  connected,
  sectionKeys,
}: {
  command: Command
  connected: boolean
  sectionKeys: string[]
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const touch = useTouch()
  const revision = useSettingsRevision()
  const file = useCachedList<SettingsText>({
    key: SETTINGS_TEXT,
    connected,
    open: true,
    fetch: async () => withoutLastBreak({
      answer: await command({
        name: 'settings-text',
        args: ['read'],
      }),
    }),
  })
  const readRevision = useRef(revision)
  const [
    saved,
    setSaved,
  ] = useState(file.value)
  const [
    typed,
    setTyped,
  ] = useState(unsaved ?? file.value?.text ?? '')
  const [first] = useState(typed)
  const [
    mistakes,
    setMistakes,
  ] = useState<SettingsText['mistakes']>(unsaved === undefined ? file.value?.mistakes ?? [] : [])
  const [
    saveError,
    setError,
  ] = useState('')
  const error = saveError || file.error
  const [
    saving,
    setSaving,
  ] = useState(false)
  const dirty = saved !== undefined && typed !== saved.text

  const show = ({ next }: { next: SettingsText }) => {
    keepUnsaved({})
    setSaved(next)
    setTyped(next.text)
    setMistakes(next.mistakes)

    if (field.current && field.current.value !== next.text) {
      field.current.value = next.text
    }
  }

  useEffect(
    () => {
      const next = file.value

      if (!next || next === saved) {
        return
      }

      if (unsaved !== undefined && unsaved !== next.text) {
        setSaved(next)
        setMistakes([])
      } else {
        show({ next })
      }
    },
    [file.value],
  )

  useEffect(
    () => {
      if (readRevision.current !== revision) {
        readRevision.current = revision
        file.reload()
      }
    },
    [revision],
  )

  const lines = useMemo(
    () => typed.split('\n'),
    [typed],
  )
  const notes = useMemo(
    () => saved ? changedLines({
      saved: saved.text,
      typed,
    }) : new Map<number, string>(),
    [
      saved,
      typed,
    ],
  )
  const wrong = new Map(mistakes.map(({
    line,
    problem,
  }) => [
    line - 1,
    problem,
  ]))

  const showLine = ({ index }: { index: number }) => {
    field.current?.parentElement?.querySelectorAll('pre > span')[index]
      ?.scrollIntoView({ block: 'center' })
  }

  useEffect(
    () => {
      const [index] = sectionKeys.flatMap(key => {
        const line = lines.findIndex(text => text.trimStart().startsWith(`"${key}":`))

        return line < 0 ? [] : [line]
      })

      if (saved && index !== undefined) {
        showLine({ index })
      }
    },
    [
      sectionKeys,
      saved === undefined,
    ],
  )

  const save = async () => {
    if (!saved || !dirty || saving) {
      return
    }

    setSaving(true)
    setError('')

    try {
      const next = withoutLastBreak({
        answer: await command({
          name: 'settings-text',
          args: [
            'save',
            typed,
            String(saved.revision),
          ],
        }),
      })

      if (next.mistakes.length) {
        setMistakes(next.mistakes)
        showLine({ index: next.mistakes[0]!.line - 1 })
      } else {
        receiveValue({
          key: SETTINGS_TEXT,
          value: next,
        })

        if (field.current && field.current.value !== typed) {
          unsaved = field.current.value
          setSaved(next)
        } else {
          show({ next })
        }
      }
    } catch (failure) {
      const {
        message,
        code,
      } = failure as Error & { code?: string }

      if (code === 'REVISION_CONFLICT') {
        setError('settings.json changed meanwhile. Your text stays, and the marks now show how it differs from the new file.')
        file.reload()
      } else {
        setError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  const undoAll = () => {
    const scroller = field.current?.closest('.settings-content')
    const top = scroller?.scrollTop ?? 0
    field.current?.focus()
    field.current?.select()
    // The one way to replace a field's text that its own undo can take back.
    document.execCommand(
      'insertText',
      false,
      saved?.text,
    )
    scroller?.scrollTo({ top })
  }

  const saveOnShortcut = ({ event }: { event: KeyboardEvent }) => {
    if (matchesShortcut({
      id: 'save-settings',
      event: event.nativeEvent,
    })) {
      event.preventDefault()
      event.stopPropagation()
      void save()
    }
  }

  const status = () => {
    if (!saved) {
      return error ? '' : 'Reading settings.json…'
    }

    if (mistakes.length) {
      return `${dirty ? 'Not saved: ' : ''}${countOf({
        count: mistakes.length,
        one: 'mistake',
        many: 'mistakes',
      })}`
    }

    return dirty ? `${countOf({
      count: notes.size || 1,
      one: 'change',
      many: 'changes',
    })}, not saved yet` : 'Everything is saved'
  }

  return (
    <section aria-label="settings.json" className="mt-7">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-background py-2">
        <span role="status" className={`min-w-0 flex-1 ${mistakes.length ? 'text-red' : 'text-muted'}`}>{status()}</span>
        {!touch && (
          <span className="flex items-center gap-1.5 text-meta text-muted">
            <Keycap className="px-1.25">{UNDO_LABEL}</Keycap>undo
            <Keycap className="ml-1.5 px-1.25">{REDO_LABEL}</Keycap>redo
          </span>
        )}
        <Button variant="surface" disabled={!dirty || saving} onClick={undoAll}>
          <Icon name="undo" size={ICON_SIZE.inline} />Undo all
        </Button>
        <Button
          variant="primary"
          disabled={!dirty || saving || !connected}
          title={touch ? undefined : shortcutLabel({ id: 'save-settings' })}
          onClick={() => void save()}
        >
          <Icon name="save" size={ICON_SIZE.inline} />Save
        </Button>
      </div>
      {error && <div className="mb-2"><ErrorBanner role="alert">{error}</ErrorBanner></div>}
      {mistakes.length > 0 && (
        <ul aria-label="Mistakes" className="mb-2 phone:hidden">
          {mistakes.map(({
            line,
            problem,
          }) => (
            <li key={`${line} ${problem}`}>
              <Button className="justify-start px-0 text-left text-red" onClick={() => showLine({ index: line - 1 })}>{`Line ${line}: ${problem}`}</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex rounded-card border border-line bg-surface py-2 font-mono text-code leading-5">
        <div aria-hidden="true" className="shrink-0 border-r border-subtle text-muted select-none">
          {lines.map((
            _,
            index,
          ) => (
            <span
              key={index}
              className={NUMBER}
              data-changed={notes.has(index) && !wrong.has(index) ? '' : undefined}
              data-wrong={wrong.has(index) ? '' : undefined}
            >{index + 1}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div className="relative w-max min-w-full">
            <pre aria-hidden="true" className="m-0 font-mono text-code leading-5 whitespace-pre">
              {lines.map((
                line,
                index,
              ) => (
                <Line
                  key={index}
                  text={line}
                  note={notes.get(index)}
                  wrong={wrong.get(index)}
                />
              ))}
            </pre>
            <textarea
              ref={field}
              aria-label="settings.json text"
              aria-invalid={mistakes.length > 0}
              className="absolute inset-0 size-full resize-none overflow-hidden border-0 bg-transparent px-3 py-0 font-mono text-code leading-5 whitespace-pre text-transparent caret-ink outline-none"
              // KEEP: uncontrolled, so the browser's own undo takes back whole changes and not single letters.
              defaultValue={first}
              disabled={saved === undefined}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={event => {
                const { value } = event.currentTarget
                keepUnsaved({ text: value === saved?.text ? undefined : value })
                setTyped(value)
                setMistakes([])
                setError('')
              }}
              onKeyDown={event => saveOnShortcut({ event })}
            />
          </div>
        </div>
      </div>
    </section>
  )
}

import { summaryDestination } from '#web-hypnos/summary-reference.ts'
import { SummaryLink } from '#web-hypnos/view.tsx'
import { NoteReference } from './note-reference.tsx'
import { noteId } from '#chat/note-reference.ts'
import { Prose, ProseCode } from './prose.tsx'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { decodeValue, mentionId, pointerReference, referenceLabel } from '#chat/mentions.ts'
import { Fragment, memo, useContext, useMemo, type ReactNode } from 'react'
import type { Token, Tokens } from 'marked'
import { decodeEntities, inlineText, markdown } from './markdown-text.ts'
import { shownImageLabel, shownImageNames, shownImagePath, WRITTEN_IMAGE } from '#chat/images.ts'
import { ImageChip, MessageImage } from './attached-image.tsx'
import { ColumnChip } from '#web-tasks/column-chip.tsx'
import { ChatTokensContext, ChatTokenText, SkillToken } from './chat-token-text.tsx'
import { prepareChatTokens } from './chat-tokens.ts'
import { readSkillReference } from '#chat/transcripts-skill-reference.ts'
import { Sourced } from './sourced.tsx'
import { PictureName, PictureRow } from './chat-picture.tsx'
import { DocumentButton, WrittenLink, WrittenText } from './chat-document.tsx'
import { pictureAt, pictureInCode, picturesInText, type Picture } from './chat-pictures.ts'
import { ChatPlaceContext, type ChatPlace } from './home-route.ts'
import { isDocument } from '#documents/route.ts'
import { DocumentPlaceContext, documentFile } from './document-place.ts'
import { CHOICE_REFERENCE, readChoice } from '#drawings/choice-reference.ts'
import { ChoiceChip } from '#web-drawings/choice-chip.tsx'

// Tokens become React elements; raw HTML remains visible text.
function markdownHref({ href }: { href: string }): string | undefined {
  try {
    const url = new URL(decodeEntities({ text: href }))

    return [
      'https:',
      'http:',
      'mailto:',
    ].includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

type TaskLink = {
  openTask?({ id }: { id: string }): void
  columnLook?({ id }: { id: string }): {
    icon: string
    tone: string
  }
  images?: Map<string, string>
  place?: ChatPlace
}

function DocumentLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  const place = useContext(DocumentPlaceContext)
  const file = documentFile({
    place,
    href: decodeEntities({ text: href }),
  })

  return place && file && isDocument({ file })
    ? <DocumentButton open={() => place.open({ file })}>{children}</DocumentButton>
    : <WrittenLink href={decodeEntities({ text: href })}>{children}</WrittenLink>
}

const withImages = ({
  text,
  images,
  place,
}: {
  text: string
  images?: Map<string, string>
  place?: ChatPlace
}): ReactNode => {
  const parts: ReactNode[] = []
  let end = 0

  for (const match of text.matchAll(WRITTEN_IMAGE)) {
    const [source] = match
    const { path } = shownImagePath({ match })
    const picture = pictureAt({
      path,
      source,
      place,
    })

    if (!picture && !path.startsWith('/')) {
      continue
    }

    const label = shownImageLabel({
      match,
      names: images,
    })
    parts.push(
      <WrittenText
        key={end}
        text={text.slice(
          end,
          match.index,
        )}
      />,
      picture && place ? (
        <PictureName key={`${match.index}:picture`} picture={picture} place={place} />
      ) : (
        <Sourced key={`${match.index}:image`} markdown={source}>
          <ImageChip path={path} label={label} />
        </Sourced>
      ),
    )
    end = match.index + source.length
  }

  return [
    ...parts,
    <WrittenText key={end} text={text.slice(end)} />,
  ]
}

const writtenPicture = ({
  token,
  place,
}: {
  token: Tokens.Image
  place?: ChatPlace
}) => pictureAt({
  path: decodeEntities({ text: token.href }),
  words: decodeEntities({ text: token.text }),
  source: token.raw,
  place,
})

const NOTHING_ELSE = /^[\s,;]*$/

function paragraphPictures({
  tokens,
  place,
}: {
  tokens: Token[]
  place?: ChatPlace
}): {
  pictures: Picture[]
  alone: boolean
} {
  const pictures = new Map<string, Picture>()
  let alone = true

  const add = ({ found }: { found?: Picture }) => {
    if (found) {
      pictures.set(
        found.route,
        found,
      )
    } else {
      alone = false
    }
  }

  const read = ({ tokens }: { tokens: Token[] }) => {
    for (const token of tokens) {
      if (token.type === 'link' && token.href.startsWith('othrys-note:')) {
        alone = false
      } else if (token.type === 'image') {
        add({
          found: writtenPicture({
            token: token as Tokens.Image,
            place,
          }),
        })
      } else if ('tokens' in token && token.tokens) {
        read({ tokens: token.tokens })
      } else if (token.type === 'codespan') {
        add({
          found: pictureInCode({
            code: token.text,
            place,
          }),
        })
      } else if ('text' in token) {
        const text = decodeEntities({ text: String(token.text) })
        let rest = ''
        let end = 0

        for (const {
          picture,
          from,
          to,
        } of picturesInText({
            text,
            place,
          })) {
          add({ found: picture })
          rest += text.slice(
            end,
            from,
          )
          end = to
        }

        if (!NOTHING_ELSE.test(rest + text.slice(end))) {
          alone = false
        }
      }
    }
  }

  if (place) {
    read({ tokens })
  }

  return {
    pictures: [...pictures.values()],
    alone: alone && pictures.size > 0,
  }
}

const inline = ({
  tokens,
  openTask,
  columnLook,
  images,
  place,
}: { tokens: Token[] } & TaskLink): ReactNode =>
  tokens.map((
    token,
    i,
  ) => {
    if (token.type === 'link' && token.href.startsWith('othrys-note:')) {
      return (
        <NoteReference
          key={i}
          id={noteId({ href: token.href })}
          fallback={inlineText({ tokens: token.tokens ?? [] })}
        />
      )
    }

    const children = 'tokens' in token && token.tokens ? inline({
      tokens: token.tokens,
      openTask,
      columnLook,
      images,
      place,
    })
      : 'text' in token ? decodeEntities({ text: String(token.text) }) : token.raw

    switch (token.type) {
      case 'strong': return <strong key={i}>{children}</strong>
      case 'em': return <em key={i}>{children}</em>
      case 'del': return <del key={i}>{children}</del>
      case 'codespan': {
        const picture = pictureInCode({
          code: token.text,
          place,
        })

        return (
          <ProseCode key={i}>
            {picture && place
              ? <PictureName picture={picture} place={place} />
              : <WrittenText text={token.text} code />}
          </ProseCode>
        )
      }
      case 'html': return <ChatTokenText key={i} text={token.text} />
      case 'br': return <br key={i} />
      case 'image': {
        const src = decodeEntities({ text: token.href })
        const alt = decodeEntities({ text: token.text })
        const href = markdownHref({ href: src })
        const picture = writtenPicture({
          token: token as Tokens.Image,
          place,
        })

        if (picture && place) {
          return <PictureName key={i} picture={picture} place={place} />
        }

        return (
          <Sourced key={i} markdown={token.raw}>
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
              >{alt}
              </a>
            ) : <MessageImage src={src} alt={alt} title={token.title ?? undefined} />}
          </Sourced>
        )
      }
      case 'link': {
        const task = mentionId({ href: token.href })
        const skillPointer = /^othrys-skill:([\w%~.-]+)$/.exec(token.href)
        const skillValue = skillPointer ? decodeValue({ value: skillPointer[1]! }) : undefined
        const skill = skillValue ? readSkillReference({ value: skillValue }) : undefined

        if (skill) {
          return <Sourced key={i} markdown={token.raw}><SkillToken skill={skill} /></Sourced>
        }

        const pointer = pointerReference({ href: token.href })
        const value = pointer?.value
        const label = inlineText({ tokens: token.tokens ?? [] }).replace(
          /^@/,
          '',
        )

        const choice = CHOICE_REFERENCE.exec(token.raw)

        if (choice && readChoice({ href: token.href })) {
          const words = referenceLabel({ label: choice[1]! })

          return <Sourced key={i} markdown={token.raw}><ChoiceChip label={words} /></Sourced>
        }

        if (pointer?.kind === 'image' && value !== undefined) {
          return (
            <Sourced key={i} markdown={token.raw}>
              <ImageChip
                path={value}
                label={label}
                reference
              />
            </Sourced>
          )
        }

        if (pointer?.kind === 'column' && value !== undefined) {
          const look = columnLook?.({ id: value }) ?? {
            icon: 'custom',
            tone: '',
          }

          return (
            <Sourced key={i} markdown={token.raw}>
              <ColumnChip
                {...look}
                label={label}
              />
            </Sourced>
          )
        }

        if (pointer) {
          return (
            <Sourced key={i} markdown={token.raw}>
              <span className="chip reference-chip inline-flex rounded-md border border-gold-line px-1.5 py-px text-gold">{children}</span>
            </Sourced>
          )
        }

        if (task) {
          return (
            <Sourced key={i} markdown={token.raw}>
              <TaskReference
                id={task}
                openTask={openTask}
                savedLabel={label}
              >{children}
              </TaskReference>
            </Sourced>
          )
        }

        const destination = summaryDestination({ href: token.href })

        if (destination) {
          return <SummaryLink key={i} destination={destination}>{children}</SummaryLink>
        }

        const href = markdownHref({ href: token.href })

        return href ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
          >
            {children}
          </a>
        ) : <DocumentLink key={i} href={token.href}>{children}</DocumentLink>
      }
      case 'text': return (
        <Fragment key={i}>{typeof children === 'string' ? withImages({
          text: children,
          images,
          place,
        }) : children}
        </Fragment>
      )
      default: return <Fragment key={i}>{children}</Fragment>
    }
  })

function Code({
  text,
  language,
}: {
  text: string
  language?: string
}) {
  const lang = language?.split(/\s/)[0]?.toLowerCase() ?? ''

  return (
    <div className="code-block mx-0 my-(--block-gap) min-w-0 rounded-md border border-line bg-background [.card_&:not(.chat-frame_*)]:my-1">
      {lang && <span className="code-language block px-2.5 pt-1.5 pb-0 font-mono text-meta leading-browser font-normal text-muted not-italic">{lang}</span>}
      <pre className="m-0 max-w-full overflow-auto p-2.5 font-mono text-code leading-(--chat-line) font-normal whitespace-pre not-italic [.card_&:not(.chat-frame_*)]:p-1.5 [.card_&:not(.chat-frame_*)]:text-inherit-size [.card_&:not(.chat-frame_*)]:leading-compact">
        <ProseCode block><ChatTokenText text={text} code /></ProseCode>
      </pre>
    </div>
  )
}

function Table({
  token,
  openTask,
  columnLook,
  images,
}: { token: Tokens.Table } & TaskLink) {
  const cells = ({
    row,
    Cell,
  }: {
    row: Tokens.TableCell[]
    Cell: 'th' | 'td'
  }) => row.map((
    cell,
    n,
  ) => (
    <Cell key={n} data-align={token.align[n] ?? undefined} className="max-w-90 border border-line px-2.25 py-1.25 text-left data-[align=center]:text-center data-[align=right]:text-right [&:is(th)]:bg-raised [&:is(th)]:font-bold [.card_&:not(.chat-frame_*)]:px-1.25 [.card_&:not(.chat-frame_*)]:py-0.75">{inline({
      tokens: cell.tokens,
      openTask,
      columnLook,
      images,
    })}
    </Cell>
  ))

  return (
    <div className="markdown-table mx-0 my-(--block-gap) max-w-full overflow-auto [.card_&:not(.chat-frame_*)]:my-1">
      <table className="w-max min-w-full border-collapse">
        <thead>
          <tr>
            {cells({
              row: token.header,
              Cell: 'th',
            })}
          </tr>
        </thead>
        <tbody>{token.rows.map((
          row,
          n,
        ) => (
          <tr key={n}>{cells({
            row,
            Cell: 'td',
          })}
          </tr>
        ))}
        </tbody>
      </table>
    </div>
  )
}

interface MarkdownBlock {
  index: number
  offset: number
  quote: string
}
type Render = {
  tokens: Token[]
  inItem?: boolean
  base?: number
}

type BlockWrap = ({
  index,
  offset,
  quote,
  children,
}: MarkdownBlock & { children: ReactNode }) => ReactNode

type Blocks = {
  text: string
  tokens: Token[]
  // Where `text` starts in the message, and the index of its first block.
  offset?: number
  index?: number
  block?: BlockWrap
} & TaskLink

// blockCount in reveal.ts mirrors every `block` call made here.
const renderBlocks = ({
  text,
  tokens,
  offset: start = 0,
  index: first = 0,
  block,
  openTask,
  columnLook,
  images,
  place,
}: Blocks): ReactNode => {
  let index = first

  const wrap = ({
    offset,
    quote,
    children,
  }: Omit<MarkdownBlock, 'index'> & { children: ReactNode }) =>
    block ? block({
      index: index++,
      offset: start + offset,
      quote: quote.trim(),
      children,
    }) : children

  const render = ({
    tokens,
    inItem = false,
    base = 0,
  }: Render): ReactNode => {
    let cursor = base

    return tokens.map((
      token,
      i,
    ) => {
      const found = text.indexOf(
        token.raw,
        cursor,
      )
      const offset = found < 0 ? cursor : found
      cursor = offset + token.raw.length
      let node: ReactNode

      switch (token.type) {
        case 'space': case 'checkbox': return null
        case 'hr': return <hr key={i} />
        case 'blockquote':
          return (
            <blockquote key={i}>{render({
              tokens: token.tokens ?? [],
              base: offset,
            })}
            </blockquote>
          )
        case 'list': return (
          <Fragment key={i}>{list({
            token: token as Tokens.List,
            offset,
          })}
          </Fragment>
        )
        case 'heading': {
          const Heading = `h${Math.min(
            6,
            token.depth,
          )}` as 'h1'
          node = (
            <Heading>{inline({
              tokens: token.tokens ?? [],
              openTask,
              columnLook,
              images,
            })}
            </Heading>
          ); break
        }
        case 'note-reference': node = (
          <NoteReference
            id={noteId({ href: String(token.href) })}
            fallback={inlineText({
              tokens: token.tokens ?? [],
            })}
            standalone
          />
        ); break
        case 'paragraph': case 'text': {
          const {
            pictures,
            alone,
          } = paragraphPictures({
            tokens: token.tokens ?? [token],
            place,
          })
          const row = pictures.length > 0 && place && (
            <PictureRow pictures={pictures} place={place} alone={alone} />
          )
          const content = token.tokens ? inline({
            tokens: token.tokens,
            openTask,
            columnLook,
            images,
            place,
          }) : withImages({
            text: token.text,
            images,
            place,
          })
          const paragraph = alone ? <p data-pictures>{row}</p> : <><p>{content}</p>{row}</>

          if (inItem) {
            return <Fragment key={i}>{paragraph}</Fragment>
          }

          node = paragraph; break
        }
        case 'code': node = <Code text={token.text} language={token.lang} />; break
        case 'html': node = <p><ChatTokenText text={token.text} /></p>; break
        case 'table': node = (
          <Table
            token={token as Tokens.Table}
            openTask={openTask}
            columnLook={columnLook}
            images={images}
          />
        ); break
        default: node = <p>{token.raw}</p>
      }

      const quote = token.type !== 'table' && 'text' in token ? String(token.text) : token.raw

      return (
        <Fragment key={i}>{wrap({
          offset,
          quote,
          children: node,
        })}
        </Fragment>
      )
    })
  }

  // A plain function, not a component: a component defined here would remount
  // on every render and drop focus from comments inside list items.
  const list = ({
    token,
    offset,
  }: {
    token: Tokens.List
    offset: number
  }) => {
    const Tag = token.ordered ? 'ol' : 'ul'
    let cursor = offset

    return (
      <Tag start={token.ordered ? Number(token.start) : undefined}>
        {token.items.map((
          item,
          n,
        ) => {
          const found = text.indexOf(
            item.raw,
            cursor,
          )
          const itemOffset = found < 0 ? cursor : found
          cursor = itemOffset + item.raw.length
          const marker = item.task && (
            <span
              role="img"
              aria-label={item.checked ? 'Completed' : 'Not completed'}
              className="task-marker mr-1.5 text-green"
            >
              {item.checked ? '☑' : '☐'}
            </span>
          )
          const content = render({
            tokens: item.tokens,
            inItem: true,
            base: itemOffset,
          })
          const body = <>{marker}{content}</>

          return (
            <li key={n}>{wrap({
              offset: itemOffset,
              quote: item.text,
              children: body,
            })}
            </li>
          )
        })}
      </Tag>
    )
  }

  return render({ tokens })
}

// Memoized, so a streamed reply's completed blocks skip the typing frames between pushes.
export const MarkdownBlocks = memo(renderBlocks)

export const Markdown = memo(function Markdown({
  text,
  block,
  openTask,
  columnLook,
}: {
  text: string
  block?: BlockWrap
} & TaskLink) {
  const context = useContext(ChatTokensContext)
  const place = useContext(ChatPlaceContext)
  const prepared = useMemo(
    () => prepareChatTokens({
      text,
      suggestions: context.suggestions ?? [],
    }),
    [
      text,
      context.suggestions,
    ],
  )
  const tokens = useMemo(
    () => {
      const tokens = markdown.lexer(prepared.text)
      markdown.walkTokens(
        tokens,
        // eslint-disable-next-line othrys/object-params -- Marked owns this callback signature.
        token => {
          token.raw = prepared.restore({ text: token.raw })

          if ('href' in token) {
            token.href = prepared.restore({ text: token.href })
          }

          if (token.type === 'code' && token.lang) {
            token.lang = prepared.restore({ text: token.lang })
          }
        },
      )

      return tokens
    },
    [prepared],
  )
  const images = useMemo(
    () => shownImageNames({ text }),
    [text],
  )

  return (
    <ChatTokensContext.Provider
      value={{
        ...context,
        tokens: prepared,
      }}
    >
      <Prose>{renderBlocks({
        text,
        tokens,
        block: block ? ({
          quote,
          ...props
        }) => block({
          ...props,
          quote: prepared.restore({ text: quote }),
        }) : undefined,
        openTask,
        columnLook,
        images,
        place,
      })}
      </Prose>
    </ChatTokensContext.Provider>
  )
})

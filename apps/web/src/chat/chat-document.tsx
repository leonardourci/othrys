import { createContext, useContext, useEffect, type ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { openDocument } from '#web-memory/open-document.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ChatTokenText } from './chat-token-text.tsx'
import { ChatConnectedContext, ChatPlaceContext, homeRoute, SECOND_LOOK_MS, type ChatPlace } from './home-route.ts'
import { Sourced } from './sourced.tsx'

const PATH = String.raw`(?:~?\/|documents\/)`
const WRITTEN_DOCUMENT = new RegExp(
  String.raw`"(${PATH}[^"\n]+?\.(?:md|html))"|(?<![\w/.:~-])(${PATH}(?:\\ |[^\s\[\]<>"'\x60])+?\.(?:md|html))(?![\w/]|\.\w)`,
  'g',
)

export const ChatCommandContext = createContext<Command | undefined>(undefined)

const documentRoute = ({
  path,
  place,
}: {
  path: string
  place?: ChatPlace
}) => {
  const route = place && /\.(?:md|html)$/.test(path) ? homeRoute({
    path,
    place,
  }) : undefined

  return route && /^(?:tasks\/[^/]+\/)?documents\//.test(route) ? route : undefined
}

export function DocumentButton({
  open,
  children,
}: {
  open(): void
  children: ReactNode
}) {
  return (
    <Button
      className="inline min-h-0 p-0 text-inherit-size text-blue underline underline-offset-3"
      onClick={open}
    >{children}
    </Button>
  )
}

// The written text until the server names the document, and for good when there is none.
function DocumentName({
  route,
  source,
  place,
  command,
  children,
}: {
  route: string
  source: string
  place: ChatPlace
  command: Command
  children?: ReactNode
}) {
  const connected = useContext(ChatConnectedContext)
  const {
    value: title,
    reload,
  } = useCachedList<string>({
    key: `document-title:${place.titanId}:${route}`,
    connected,
    open: true,
    fetch: async () => String((await command({
      name: 'documents',
      args: [
        'title',
        route,
      ],
    })).title ?? ''),
  })

  useEffect(
    () => {
      if (title !== '') {
        return
      }

      const timer = setTimeout(
        reload,
        SECOND_LOOK_MS,
      )

      return () => clearTimeout(timer)
    },
    [title],
  )

  if (!title) {
    return children ?? source
  }

  const button = (
    <DocumentButton
      open={() => openDocument({
        titanId: place.titanId,
        file: route,
        name: title,
      })}
    >{children ?? title}
    </DocumentButton>
  )

  return children ? button : <Sourced markdown={source}>{button}</Sourced>
}

export function WrittenLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  const place = useContext(ChatPlaceContext)
  const command = useContext(ChatCommandContext)
  const route = documentRoute({
    path: href,
    place,
  })

  return route && place && command ? (
    <DocumentName
      route={route}
      source={href}
      place={place}
      command={command}
    >{children}
    </DocumentName>
  ) : children
}

export function WrittenText({
  text,
  code = false,
}: {
  text: string
  code?: boolean
}) {
  const place = useContext(ChatPlaceContext)
  const command = useContext(ChatCommandContext)
  const parts: ReactNode[] = []
  let end = 0

  if (place && command) {
    for (const match of text.matchAll(WRITTEN_DOCUMENT)) {
      const [
        source,
        quoted,
        bare,
      ] = match
      const route = documentRoute({
        path: quoted ?? bare!.replaceAll(
          '\\ ',
          ' ',
        ),
        place,
      })
      const isWholeCode = !code || source === text.trim()

      if (!route || !isWholeCode) {
        continue
      }

      parts.push(
        <ChatTokenText
          key={end}
          text={text.slice(
            end,
            match.index,
          )}
          code={code}
        />,
        <DocumentName
          key={`${match.index}:document`}
          route={route}
          source={source}
          place={place}
          command={command}
        />,
      )
      end = match.index + source.length
    }
  }

  return [
    ...parts,
    <ChatTokenText key={end} text={text.slice(end)} code={code} />,
  ]
}

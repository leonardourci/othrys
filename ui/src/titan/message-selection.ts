import type { ChatComment } from './chat.ts'
import { ownRange } from './touch-selection.ts'

export type CommentPassage = Omit<ChatComment, 'id' | 'text'>
export const MESSAGE_DECORATIONS = '.comment-card, .comment-pill, .comment-annotations, .code-language'
export const MESSAGE_CONTROLS = `${MESSAGE_DECORATIONS}, .trace summary`
// Each chip in a rendered message, and each image under its text, keeps the Markdown it came from, so a copy can
// bring the chip back.
export const CHIP_SOURCE = 'data-chip-source'

const messageBlockPrefix = ({ messageId }: { messageId: string }) => `${messageId}/block-`

export const messageBlockKey = ({
  messageId,
  offset,
}: {
  messageId: string
  offset: number
}) =>
  `${messageBlockPrefix({ messageId })}${offset}`

export const isMessageBlockKey = ({
  key,
  messageId,
}: {
  key: string | null | undefined
  messageId: string
}) => key?.startsWith(messageBlockPrefix({ messageId })) === true

export const messageBlock = ({ node }: { node?: Node | null }) =>
  (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-message-block]')

const blockPassage = ({ block }: { block: HTMLElement }): CommentPassage => ({
  messageId: block.dataset.messageId!,
  block: Number(block.dataset.blockIndex),
  offset: Number(block.dataset.blockOffset),
  start: 0,
  quote: block.dataset.quote!,
  paragraph: block.dataset.quote!,
  at: block.dataset.messageAt,
  reference: block.dataset.messageReference,
})

const textBefore = ({
  block,
  node,
  offset,
}: {
  block: HTMLElement
  node: Node
  offset: number
}) => {
  const before = document.createRange()
  before.selectNodeContents(block)
  before.setEnd(
    node,
    offset,
  )
  const fragment = before.cloneContents()
  fragment.querySelectorAll(MESSAGE_CONTROLS).forEach(element => element.remove())

  return fragment.textContent?.length ?? 0
}

export function selectedPassage({ messages }: {
  messages: HTMLElement | null
}): CommentPassage | null {
  const selection = window.getSelection()
  const current = selection?.rangeCount ? selection.getRangeAt(0) : null
  const native = selection?.isCollapsed ? null : current
  const own = native ? null : ownRange()
  const range = (native ?? own ?? current)?.cloneRange() ?? null

  if (!messages || !range || !messages.contains(range.commonAncestorContainer)
    || document.activeElement?.closest('.comment-card')) {
    return null
  }

  // Our own selection never leaves one message row, so only that row's blocks can intersect it.
  const ancestor = range.commonAncestorContainer
  const row = own ? (ancestor instanceof Element ? ancestor : ancestor.parentElement)?.closest('.message-row') : null
  const selected = [...(row ?? messages).querySelectorAll<HTMLElement>('[data-message-block]')]
    .filter(block => range.intersectsNode(block))
    .filter(block => !messageBlock({ node: block.parentElement }))
    .map(block => {
      const clipped = range.cloneRange()

      if (!block.contains(clipped.startContainer)) {
        clipped.setStart(
          block,
          0,
        )
      }

      if (!block.contains(clipped.endContainer)) {
        clipped.setEnd(
          block,
          block.childNodes.length,
        )
      }

      const ancestor = clipped.commonAncestorContainer
      const element = ancestor instanceof Element ? ancestor : ancestor.parentElement

      if (element?.closest(MESSAGE_CONTROLS)) {
        return {
          block,
          range: clipped,
          quote: '',
        }
      }

      const fragment = clipped.cloneContents()
      fragment.querySelectorAll(MESSAGE_CONTROLS).forEach(element => element.remove())
      fragment.querySelectorAll('[data-message-block]').forEach(element => element.prepend('\n\n'))
      fragment.querySelectorAll('br').forEach(element => element.replaceWith('\n'))

      return {
        block,
        range: clipped,
        quote: fragment.textContent ?? '',
      }
    })
    .filter(passage => passage.quote.trim())
  const first = selected[0]
  const last = selected.at(-1)

  if (!first || !last) {
    return null
  }

  if (selected.some(passage => passage.block.dataset.messageId !== first.block.dataset.messageId)) {
    return null
  }

  const block = messageBlock({ node: first.range.startContainer }) ?? first.block
  const endBlock = messageBlock({ node: last.range.endContainer }) ?? last.block
  const quote = selected.map(passage => passage.quote).join('\n\n')
    .trim()

  return {
    ...blockPassage({ block }),
    quote,
    paragraph: block === endBlock ? block.dataset.quote
      : selected.map(passage => passage.block.dataset.quote).join('\n\n'),
    start: textBefore({
      block,
      node: first.range.startContainer,
      offset: first.range.startOffset,
    }),
    end: {
      offset: Number(endBlock.dataset.blockOffset),
      position: textBefore({
        block: endBlock,
        node: last.range.endContainer,
        offset: last.range.endOffset,
      }),
    },
  }
}

export const samePassage = ({
  before,
  after,
}: {
  before: CommentPassage | null
  after: CommentPassage | null
}) => before?.messageId === after?.messageId && before?.offset === after?.offset
    && before?.quote === after?.quote
    && (before?.start === undefined || after?.start === undefined || before.start === after.start)

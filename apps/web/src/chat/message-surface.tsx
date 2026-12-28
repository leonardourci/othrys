import type { ComponentProps } from 'react'

export function MessageBubble({
  mine = false,
  kind = '',
  className = '',
  ...props
}: ComponentProps<'article'> & {
  mine?: boolean
  kind?: string
}) {
  const appearance = mine
    ? 'mine max-w-17/20 self-end rounded-message bg-hover px-3.5 py-2.5 font-sans in-[.chat-frame]:max-w-full'
    : ''

  return <article {...props} className={`message min-w-0 animate-reply-appear data-othrys:text-muted data-othrys:before:block data-othrys:before:font-sans data-othrys:before:text-meta data-othrys:before:leading-browser data-othrys:before:font-bold data-othrys:before:tracking-normal data-othrys:before:not-italic data-othrys:before:content-othrys-label data-sending:opacity-50 data-unsent:opacity-70 motion-reduce:animate-none [&:is(.tool,.thinking)+.message:is(.tool,.thinking)]:-mt-3.5 in-[.chat-frame]:[&:is(.tool,.thinking)+.message:is(.tool,.thinking)]:mt-chat-tool-gap [&[data-streaming]>.markdown]:after:ml-0.75 [&[data-streaming]>.markdown]:after:inline-block [&[data-streaming]>.markdown]:after:h-3 [&[data-streaming]>.markdown]:after:w-1.25 [&[data-streaming]>.markdown]:after:rounded-xs [&[data-streaming]>.markdown]:after:bg-muted [&[data-streaming]>.markdown]:after:content-empty ${kind} ${appearance} ${className}`} />
}

export function MessageFooter({
  variant,
  className = '',
  ...props
}: ComponentProps<'div'> & { variant: 'owner' | 'agent' }) {
  const appearance = {
    owner: 'message-meta -mt-3 max-w-full flex-wrap justify-end self-end in-[.chat-frame]:mt-chat-meta-gap [&_time]:shrink-0 [&_time]:px-1 [&_time]:py-0 [&_time]:whitespace-nowrap [&_time]:tabular-nums',
    agent: 'turn-foot -mt-2.5 self-start in-[.chat-frame]:mt-chat-meta-gap-wide [&>:is(time,span):not(.tooltip)]:px-1 [&>:is(time,span):not(.tooltip)]:py-0 [&>:is(time,span):not(.tooltip)]:tabular-nums',
  }[variant]

  return <div {...props} className={`flex items-center gap-0.5 text-meta text-muted ${appearance} ${className}`} />
}

import type { ComponentProps } from 'react'

export function Prose({ ...props }: ComponentProps<'div'>) {
  return <div {...props} className="markdown max-w-full min-w-0 font-chat text-chat leading-(--chat-line) font-normal wrap-anywhere not-italic [&_:is(h1,h2,h3,h4,h5,h6)]:mx-0 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-prose-heading [&_:is(h1,h2,h3,h4,h5,h6)]:mb-prose-heading-bottom [&_:is(h1,h2,h3,h4,h5,h6)]:font-chat [&_:is(h1,h2,h3,h4,h5,h6)]:text-pane [&_:is(h1,h2,h3,h4,h5,h6)]:leading-prose-heading [&_:is(h1,h2,h3,h4,h5,h6)]:font-bold [&_:is(ul,ol)]:mx-0 [&_:is(ul,ol)]:my-(--block-gap) [&_:is(ul,ol)]:pl-prose-list [&_a]:text-blue [&_a]:underline [&_a]:underline-offset-3 [&_a]:select-text [&_blockquote]:mx-0 [&_blockquote]:my-(--block-gap) [&_blockquote]:border-l-2 [&_blockquote]:border-gold-line [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_hr]:mx-0 [&_hr]:my-(--block-gap) [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-line [&_li]:mx-0 [&_li]:my-prose-item [&_li_p]:inline [&_ol]:list-decimal [&_p]:mx-0 [&_p]:my-(--block-gap) [&_ul]:list-disc [&>.message-block:first-child>:first-child]:mt-0 [&>.message-block:last-child>:last-child]:mb-0 [&>:first-child]:mt-0 [&>:last-child]:mb-0 [.card_&:not(.chat-frame_*)]:font-weight-inherit [.card_&:not(.chat-frame_*)]:[&_:is(h1,h2,h3,h4,h5,h6)]:mt-prose-card-heading [.card_&:not(.chat-frame_*)]:[&_:is(h1,h2,h3,h4,h5,h6)]:mb-prose-card-heading-bottom [.card_&:not(.chat-frame_*)]:[&_:is(h1,h2,h3,h4,h5,h6)]:text-prose-card-heading [.card_&:not(.chat-frame_*)]:[&_:is(p,ul,ol)]:my-prose-card [.card_&:not(.chat-frame_*)]:[&_:is(ul,ol)]:pl-prose-card-list [.card_&:not(.chat-frame_*)]:[&_blockquote]:my-prose-card [.card_&:not(.chat-frame_*)]:[&_blockquote]:pl-1.75 [.card_&:not(.chat-frame_*)]:[&_li]:my-prose-card-item" />
}

export function ProseCode({
  block = false,
  ...props
}: ComponentProps<'code'> & { block?: boolean }) {
  const appearance = block ? 'bg-transparent p-0' : 'rounded-preview bg-raised px-1 py-px'

  return <code {...props} className={`font-mono text-code leading-browser font-normal not-italic [.card_&:not(.chat-frame_*)]:text-prose-card-code ${appearance}`} />
}

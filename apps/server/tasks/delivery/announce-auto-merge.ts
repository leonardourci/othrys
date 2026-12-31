import { sayInChat } from '#messages/say-in-chat.ts'

export const announceAutoMerge = ({
  titanId,
  task,
  url,
}: {
  titanId: string
  task: string
  url: string
}) => sayInChat({
  titanId,
  id: `auto-merged:${url}`,
  task,
  text: `Merged ${url} by itself: every check was green and the project merges automatically.`,
})

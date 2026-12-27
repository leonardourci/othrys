import type { ChangelogItem } from './notes.ts'

export const PULL_REQUEST_URL = 'https://github.com/leonardourci/othrys/pull/'
export const MEDIA_LINE = /^\s+(?:!\[|<(?:video|img)\b)/i

export const appendToFirstParagraph = ({
  item,
  suffix,
}: {
  item: string
  suffix: string
}) => {
  const lines = item.split('\n')
  const end = lines.findIndex(line => !line.trim() || MEDIA_LINE.test(line))
  const last = end === -1 ? lines.length - 1 : end - 1
  lines[last] = `${lines[last]}${suffix}`

  return lines.join('\n')
}

export const linkedText = ({ item }: { item: ChangelogItem }) => appendToFirstParagraph({
  item: item.text,
  suffix: ` ([#${item.pr}](${PULL_REQUEST_URL}${item.pr}))`,
})

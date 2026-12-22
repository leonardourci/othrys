// Safari only accepts a clipboard item made during the click, so content still loading goes in as a promise.
export async function writeClipboard({
  content,
  type = 'text/plain',
}: {
  content: string | Promise<string | Blob>
  type?: string
}) {
  if (typeof content === 'string') {
    return navigator.clipboard.writeText(content)
  }

  const blob = content.then(value => typeof value === 'string' ? new Blob(
    [value],
    { type },
  ) : value)
  await Promise.all([
    blob,
    navigator.clipboard.write([new ClipboardItem({ [type]: blob })]),
  ])
}

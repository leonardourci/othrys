import { fileBlock } from '#chat/attachments.ts'
import { MAX_MESSAGE_BYTES } from '#connection/server-protocol.ts'

async function textBlock({ file }: { file: File }) {
  if (file.size > MAX_MESSAGE_BYTES) {
    throw new Error(`${file.name} exceeds the 64 KiB message limit.`)
  }

  const notText = `${file.name} is not a UTF-8 text file.`
  const bytes = await file.arrayBuffer()
  let text: string

  try {
    text = new TextDecoder(
      'utf-8',
      { fatal: true },
    ).decode(bytes)
  } catch {
    throw new Error(notText)
  }

  if (text.includes('\0')) {
    throw new Error(notText)
  }

  return fileBlock({
    name: file.name,
    text,
  })
}

// Every file that can be read, and why each other one can't.
export async function readTextFiles({ files }: { files: File[] }) {
  const read: {
    name: string
    block: string
  }[] = []
  const failures: string[] = []

  for (const file of files) {
    try {
      read.push({
        name: file.name,
        block: await textBlock({ file }),
      })
    } catch (error) {
      failures.push(error instanceof Error ? error.message : `Could not read ${file.name}.`)
    }
  }

  return {
    read,
    failures,
  }
}

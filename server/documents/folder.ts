import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome, privateDir } from '#store/storage.ts'

export const DOCUMENT_KINDS = [
  'research',
  'design',
  'guide',
  'notes',
]

export const TEMPLATE_NAME = 'TEMPLATE.md'

export const documentsDir = ({ home }: { home: string }) => join(
  home,
  'documents',
)

const DOCUMENT_TEMPLATE = `---
title: <what the document is about>
kind: ${DOCUMENT_KINDS.join(' | ')}
titan: <your Titan id>
task: <your task id>
project: <column name; leave the line out when there is none>
date: <YYYY-MM-DD>
---

Write the rest freely.
`

export function ensureDocumentsFolder({ home = othrysHome() } = {}) {
  const dir = documentsDir({ home })
  privateDir({ dir })
  const template = join(
    dir,
    TEMPLATE_NAME,
  )

  try {
    writeFileSync(
      template,
      DOCUMENT_TEMPLATE,
      { flag: 'wx' },
    )
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  }
}

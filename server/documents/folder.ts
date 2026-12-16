import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { othrysHome, privateDir } from '#store/storage.ts'

export const DOCUMENT_KINDS = [
  'research',
  'design',
  'guide',
  'notes',
]

export const documentsDir = () => join(
  othrysHome(),
  'documents',
)

export const DOCUMENT_TEMPLATE = `---
title: <what the document is about>
kind: ${DOCUMENT_KINDS.join(' | ')}
titan: <your Titan id>
task: <your task id>
project: <column name; leave the line out when there is none>
date: <YYYY-MM-DD>
---

Write the rest freely.
`

export function ensureDocumentsFolder() {
  privateDir({ dir: documentsDir() })
  const template = join(
    documentsDir(),
    'TEMPLATE.md',
  )

  if (!existsSync(template)) {
    writeFileSync(
      template,
      DOCUMENT_TEMPLATE,
    )
  }
}

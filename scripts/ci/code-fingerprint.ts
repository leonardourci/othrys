import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import type * as TypeScript from 'typescript'
import { choosesNoTests } from './test-files.ts'

type Change = {
  path: string
  modes: string
  before: string
  after: string
}

const SOURCE_FILE = /\.tsx?$/
const TSX_FILE = /\.tsx$/
// Comments a tool acts on, such as @vite-ignore, @__PURE__ or #region, carry one of these.
const DIRECTIVE_MARK = /[@#]/
const MISSING_BLOB = /^0+$/
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024
const RAW_FIELDS = 2

const [
  typescriptFrom,
  chosenTests,
] = process.argv.slice(2)
const ts: typeof TypeScript = createRequire(typescriptFrom)('typescript')

const git = ({ args }: { args: string[] }) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
  },
)

const changes = () => {
  const fields = git({
    args: [
      'diff',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      '-z',
      'HEAD^1',
      'HEAD',
      '--',
      '.',
      ':(exclude)changelog/',
    ],
  }).split('\0')
    .filter(Boolean)
  const found: Change[] = []

  for (let index = 0; index < fields.length; index += RAW_FIELDS) {
    const [
      oldMode,
      newMode,
      before,
      after,
    ] = fields[index].slice(1).split(' ')
    found.push({
      path: fields[index + 1],
      modes: `${oldMode} ${newMode}`,
      before,
      after,
    })
  }

  return found
}

const syntaxOf = ({
  path,
  text,
}: {
  path: string
  text: string
}) => {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    TSX_FILE.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const errors = 'parseDiagnostics' in source ? source.parseDiagnostics : undefined

  if (!Array.isArray(errors) || errors.length > 0) {
    return undefined
  }

  const parts: unknown[] = []

  const visit = ({ node }: { node: TypeScript.Node }) => {
    if (ts.isJSDoc(node)) {
      return
    }

    const children = node.getChildren(source)

    if (children.length > 0) {
      parts.push(node.kind)
      children.forEach(child => visit({ node: child }))
      parts.push('end')

      return
    }

    const start = node.getStart(source)
    const skipped = text.slice(
      node.pos,
      start,
    )
    parts.push([
      node.kind,
      text.slice(
        start,
        node.end,
      ),
      DIRECTIVE_MARK.test(skipped) ? skipped : '',
    ])
  }

  visit({ node: source })

  return JSON.stringify(parts)
}

const meaningOf = ({
  path,
  blob,
}: {
  path: string
  blob: string
}) => {
  if (!SOURCE_FILE.test(path) || MISSING_BLOB.test(blob)) {
    return blob
  }

  const text = git({
    args: [
      'cat-file',
      'blob',
      blob,
    ],
  })

  // Without a syntax tree the exact text decides, so any edit runs the tests.
  return syntaxOf({
    path,
    text,
  }) ?? blob
}

const tested = changes().filter(({ path }) => !choosesNoTests({ path }))
const entries = tested.flatMap(change => {
  const before = meaningOf({
    path: change.path,
    blob: change.before,
  })
  const after = meaningOf({
    path: change.path,
    blob: change.after,
  })
  const [
    oldMode,
    newMode,
  ] = change.modes.split(' ')

  if (before === after && oldMode === newMode) {
    return []
  }

  return [
    [
      change.path,
      change.modes,
      before,
      after,
    ],
  ]
})
const hash = createHash('sha256')
  .update(JSON.stringify([
    chosenTests,
    entries,
  ]))
  .digest('hex')

console.log(entries.length > 0 ? hash : '')

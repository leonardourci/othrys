import { closeSync, cpSync, existsSync, linkSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFormatVersion } from './home-format.ts'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { TITAN_ID } from '#titan/identity.ts'
import { TitanError } from './errors.ts'
import { readHomeFiles } from './file-home.ts'
import { withoutTornLine } from './log.ts'
import { COMPONENT, legacyIdeasDir, projectTasksDir, requireLayoutDirectories } from './task-index.ts'
import { flushFile } from './flush.ts'
import { privateDir, replaceFile, syncDirectory } from './storage.ts'

export const NEW_LAYOUT_FORMAT = 2
const SAVE_EVERY = 25
const COPY_PLACE = /^(?:projects\/[^/]+\/tasks\/[^/]+|titans\/[^/]+\/ideas\/[^/]+|(?:projects|titans)\/[^/]+\/memory\.md)$/
const DERIVED_FILES = new Set([
  'state.md',
  'state.json',
  'runtime.json',
])

export function homeVersion({ home }: { home: string }): number | undefined {
  const marker = join(
    home,
    'home-format.json',
  )

  return existsSync(marker) ? readFormatVersion({
    text: readFileSync(
      marker,
      'utf8',
    ),
  }) : undefined
}

function requireOldLayout({ home }: { home: string }): void {
  const version = homeVersion({ home })

  if (version !== undefined && version >= NEW_LAYOUT_FORMAT) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `Cannot migrate a home already at format ${version}`,
    })
  }
}

interface Item {
  task: string
  titan: string
  from: string
  to: string
  sha: string
  copied: boolean
}

interface MemoryItem {
  from: string
  to: string
  sha: string
}

interface Manifest {
  version: 1
  items: Item[]
  memory: MemoryItem[]
}

const manifestPath = ({ home }: { home: string }) => join(
  resolve(home),
  'migrations',
  'projects-as-folders',
  'manifest.json',
)

function directories({ dir }: { dir: string }): string[] {
  if (!existsSync(dir)) {
    return []
  }

  const names: string[] = []

  for (const entry of readdirSync(
    dir,
    { withFileTypes: true },
  )) {
    if (entry.name.startsWith('.')) {
      continue
    }

    if (entry.isSymbolicLink()) {
      throw new TitanError({
        code: 'LOG_CORRUPT',
        message: `not a file-store directory: ${join(
          dir,
          entry.name,
        )}`,
      })
    }

    if (entry.isDirectory()) {
      names.push(entry.name)
    }
  }

  return names
}

export function hasOldTaskFolders({ home }: { home: string }): boolean {
  const titans = join(
    resolve(home),
    'titans',
  )

  return directories({ dir: titans }).some(titan => directories({
    dir: join(
      titans,
      titan,
      'tasks',
    ),
  }).length > 0)
}

function requireRegularFile({ path }: { path: string }): void {
  if (!lstatSync(path).isFile()) {
    throw new TitanError({
      code: 'LOG_CORRUPT',
      message: `Expected a regular file at ${path}`,
    })
  }
}

function readableLine({ line }: { line: string }) {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

function finalProject({ log }: { log: string }): string | undefined {
  requireRegularFile({ path: log })
  const lines = withoutTornLine({ log: readFileSync(log) }).toString('utf8')
    .split('\n')
  const first = readableLine({ line: lines[0]! })
  let project: unknown = first?.event?.data?.project ?? first?.project

  for (const line of lines) {
    if (line.includes('"task.project"')) {
      const event = readableLine({ line })?.event

      if (event?.type === 'task.project') {
        project = event.data?.after ?? undefined
      }
    }
  }

  return typeof project === 'string' && project ? project : undefined
}

const hash = ({ contents }: { contents: Buffer }) => createHash('sha256').update(contents)
  .digest('hex')

const sha = ({ path }: { path: string }) => hash({ contents: readFileSync(path) })

const logSha = ({ path }: { path: string }) =>
  hash({ contents: withoutTornLine({ log: readFileSync(path) }) })

function plan({ home }: { home: string }): Manifest {
  const root = resolve(home)
  const titans = join(
    root,
    'titans',
  )
  const items: Item[] = []
  const seen = new Set<string>()

  requireLayoutDirectories({
    home,
    dir: titans,
  })

  for (const titan of directories({ dir: titans }).sort()) {
    const tasks = join(
      titans,
      titan,
      'tasks',
    )

    requireLayoutDirectories({
      home,
      dir: tasks,
    })

    for (const task of directories({ dir: tasks }).sort()) {
      if (!TITAN_ID.test(titan)) {
        throw new TitanError({
          code: 'LOG_CORRUPT',
          message: `Invalid Titan folder for task ${task}: ${titan}`,
        })
      }

      if (!COMPONENT.test(task)) {
        throw new TitanError({
          code: 'LOG_CORRUPT',
          message: `Invalid task folder in ${tasks}: ${task}`,
        })
      }

      if (seen.has(task)) {
        throw new TitanError({
          message: `task id in two Titan folders: ${task}`,
          code: 'CONFLICT',
        })
      }

      seen.add(task)
      const from = join(
        tasks,
        task,
      )
      const project = finalProject({
        log: join(
          from,
          'task.log',
        ),
      })
      items.push({
        task,
        titan,
        from,
        to: join(
          project ? projectTasksDir({
            home,
            project,
          }) : legacyIdeasDir({
            home,
            titan,
          }),
          task,
        ),
        sha: logSha({
          path: join(
            from,
            'task.log',
          ),
        }),
        copied: false,
      })
    }
  }

  const memory: MemoryItem[] = []

  for (const kind of [
    'projects',
    'titans',
  ]) {
    const dir = join(
      root,
      'memory',
      kind,
    )
    const validId = kind === 'projects' ? COMPONENT : TITAN_ID
    requireLayoutDirectories({
      home,
      dir,
    })

    if (!existsSync(dir)) {
      continue
    }

    for (const name of readdirSync(dir).sort()) {
      const id = name.slice(
        0,
        -3,
      )

      if (!name.endsWith('.md') || !validId.test(id)) {
        continue
      }

      const from = join(
        dir,
        name,
      )
      requireRegularFile({ path: from })
      memory.push({
        from,
        to: join(
          root,
          kind,
          id,
          'memory.md',
        ),
        sha: sha({ path: from }),
      })
    }
  }

  return {
    version: 1,
    items,
    memory,
  }
}

const save = ({
  home,
  manifest,
}: {
  home: string
  manifest: Manifest
}) => {
  const dir = dirname(manifestPath({ home }))
  requireLayoutDirectories({
    home,
    dir,
  })
  privateDir({
    dir,
    durable: true,
  })
  replaceFile({
    path: manifestPath({ home }),
    text: `${JSON.stringify(manifest)}\n`,
  })
}

function matchesCopy({
  home,
  path,
  expected,
  shaOf = sha,
}: {
  home: string
  path: string
  expected: string
  shaOf?: typeof sha
}): boolean {
  requireLayoutDirectories({
    home,
    dir: dirname(path),
  })

  return lstatSync(
    path,
    { throwIfNoEntry: false },
  )?.isFile() === true && shaOf({ path }) === expected
}

const sameLog = ({
  home,
  item,
  dir,
}: {
  home: string
  item: Item
  dir: string
}) => matchesCopy({
  home,
  path: join(
    dir,
    'task.log',
  ),
  expected: item.sha,
  shaOf: logSha,
})

export function readManifest({ home }: { home: string }): Manifest | undefined {
  return existsSync(manifestPath({ home }))
    ? JSON.parse(readFileSync(
      manifestPath({ home }),
      'utf8',
    )) as Manifest
    : undefined
}

const samePlan = ({
  current,
  manifest,
}: {
  current: Manifest
  manifest: Manifest
}) => isDeepStrictEqual(
  current,
  {
    ...manifest,
    items: manifest.items.map(item => ({
      ...item,
      copied: false,
    })),
  },
)

function checkedManifest({ home }: { home: string }): Manifest {
  const current = plan({ home })
  const manifest = readManifest({ home })

  if (!manifest) {
    return current
  }

  if (!samePlan({
    current,
    manifest,
  })) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'The new layout is not verified: the originals changed during migration',
    })
  }

  return manifest
}

export function syncTree({ dir }: { dir: string }): void {
  for (const entry of readdirSync(
    dir,
    { withFileTypes: true },
  )) {
    const path = join(
      dir,
      entry.name,
    )

    if (entry.isDirectory()) {
      syncTree({ dir: path })
    } else if (entry.isFile()) {
      const fd = openSync(
        path,
        'r',
      )

      try {
        flushFile({ fd })
      } finally {
        closeSync(fd)
      }
    }
  }

  syncDirectory({ dir })
}

export function copyIntoNewLayout({ home }: { home: string }): Manifest {
  requireOldLayout({ home })
  const manifest = checkedManifest({ home })
  save({
    home,
    manifest,
  })
  let sinceSave = 0

  for (const item of manifest.items.filter(candidate => !candidate.copied)) {
    requireLayoutDirectories({
      home,
      dir: item.to,
    })

    if (!existsSync(item.to)) {
      const staged = `${item.to}.migrating`
      privateDir({
        dir: dirname(item.to),
        durable: true,
      })
      rmSync(
        staged,
        {
          recursive: true,
          force: true,
        },
      )
      cpSync(
        item.from,
        staged,
        { recursive: true },
      )
      replaceFile({
        path: join(
          staged,
          'owner',
        ),
        text: `${item.titan}\n`,
      })
      syncTree({ dir: staged })
      renameSync(
        staged,
        item.to,
      )
      syncDirectory({ dir: dirname(item.to) })
    } else if (!sameLog({
      home,
      item,
      dir: item.to,
    })) {
      throw new TitanError({
        message: `${item.to} exists and differs from ${item.from}`,
        code: 'CONFLICT',
      })
    }

    item.copied = true
    sinceSave += 1

    if (sinceSave === SAVE_EVERY) {
      save({
        home,
        manifest,
      })
      sinceSave = 0
    }
  }

  for (const {
    from,
    to,
    sha: expected,
  } of manifest.memory) {
    requireLayoutDirectories({
      home,
      dir: dirname(to),
    })

    if (lstatSync(
      to,
      { throwIfNoEntry: false },
    )) {
      if (!matchesCopy({
        home,
        path: to,
        expected,
      })) {
        throw new TitanError({
          code: 'CONFLICT',
          message: `${to} exists and differs from ${from}`,
        })
      }

      continue
    }

    privateDir({
      dir: dirname(to),
      durable: true,
    })
    replaceFile({
      path: to,
      text: readFileSync(
        from,
        'utf8',
      ),
    })
  }

  save({
    home,
    manifest,
  })

  return manifest
}

function copyProblems({
  home,
  item,
}: {
  home: string
  item: Item
}): string[] {
  const problems: string[] = []

  if (!sameLog({
    home,
    item,
    dir: item.to,
  })) {
    problems.push(`${item.task}: task log is not an exact copy`)
  }

  const owner = join(
    item.to,
    'owner',
  )

  if (!lstatSync(
    owner,
    { throwIfNoEntry: false },
  )?.isFile() || readFileSync(
    owner,
    'utf8',
  ).trim() !== item.titan) {
    problems.push(`${item.task}: expected owner ${item.titan}`)
  }

  if (!existsSync(item.from)) {
    return problems
  }

  for (const name of [
    'activity.log',
    'worker.log',
  ]) {
    const original = join(
      item.from,
      name,
    )
    const copy = join(
      item.to,
      name,
    )

    const source = lstatSync(
      original,
      { throwIfNoEntry: false },
    )
    const same = source ? source.isFile() && matchesCopy({
      home,
      path: copy,
      expected: sha({ path: original }),
    }) : !lstatSync(
      copy,
      { throwIfNoEntry: false },
    )

    if (!same) {
      problems.push(`${item.task}: ${name} is not an exact copy`)
    }
  }

  return problems
}

export function verifyNewLayout({ home }: { home: string }): string[] {
  const manifest = readManifest({ home })

  if (!manifest) {
    return ['no manifest: run the copy first']
  }

  const problems = manifest.items.flatMap(item => item.copied ? copyProblems({
    home,
    item,
  }) : [`${item.task}: task log is not an exact copy`])

  for (const {
    to,
    sha: expected,
  } of manifest.memory) {
    if (!matchesCopy({
      home,
      path: to,
      expected,
    })) {
      problems.push(`${to}: memory file differs`)
    }
  }

  if (problems.length) {
    return problems
  }

  const loaded = readHomeFiles({ home })

  for (const item of manifest.items) {
    const titan = [...loaded.values()].find(files => Object.hasOwn(
      files.tasks,
      item.task,
    ))

    const issue = titan?.tasks[item.task]?.issue
    // The copy is compared with its original, so damage in it was there before; its card is marked and the others go on.
    const cameDamaged = issue?.code === 'LOG_CORRUPT'

    if (!titan || titan.titan.issue || issue && !cameDamaged) {
      problems.push(`${item.task}: not loaded under Titan ${item.titan}`)
    } else if (!sameLog({
      home,
      item,
      dir: item.to,
    })) {
      problems.push(`${item.task}: the log changed during recovery`)
    }
  }

  return problems
}

const startsWith = ({
  whole,
  beginning,
}: {
  whole: Buffer
  beginning: Buffer
}) => whole.length >= beginning.length && whole.subarray(
  0,
  beginning.length,
).equals(beginning)

function oldFiles({ dir }: { dir: string }): string[] {
  return readdirSync(
    dir,
    { withFileTypes: true },
  ).flatMap(entry => {
    const path = join(
      dir,
      entry.name,
    )

    return entry.isDirectory() ? oldFiles({ dir: path }) : [path]
  })
}

function hasRegularCopy({
  root,
  name,
}: {
  root: string
  name: string
}): boolean {
  const parts = name.split('/')
  let path = root

  const parents = parts.slice(
    0,
    -1,
  )

  for (const part of parents) {
    path = join(
      path,
      part,
    )

    if (!lstatSync(
      path,
      { throwIfNoEntry: false },
    )?.isDirectory()) {
      return false
    }
  }

  return lstatSync(
    join(
      root,
      name,
    ),
    { throwIfNoEntry: false },
  )?.isFile() === true
}

function runtimeLinked({
  home,
  item,
  name,
}: {
  home: string
  item: Item
  name: string
}): boolean {
  if (name !== 'worker.log' && name !== 'task.log') {
    return false
  }

  const runtime = lstatSync(
    join(
      resolve(home),
      'runtime',
      'tasks',
      item.task,
      name,
    ),
    { throwIfNoEntry: false },
  )
  const old = lstatSync(
    join(
      item.from,
      name,
    ),
    { throwIfNoEntry: false },
  )

  return runtime?.isFile() === true && old?.isFile() === true
    && runtime.ino === old.ino && runtime.dev === old.dev
}

interface Relink {
  keep: string
  replace: string
}

function auditCleanup({ home }: { home: string }): {
  problems: string[]
  relinks: Relink[]
} {
  const manifest = readManifest({ home })
  const problems: string[] = []
  const relinks: Relink[] = []

  if (!manifest) {
    return {
      problems: ['no manifest: run the copy first'],
      relinks,
    }
  }

  for (const item of manifest.items) {
    const owner = join(
      item.to,
      'owner',
    )

    if (!lstatSync(
      owner,
      { throwIfNoEntry: false },
    )?.isFile() || readFileSync(
      owner,
      'utf8',
    ).trim() !== item.titan) {
      problems.push(`${item.task}: expected owner ${item.titan}`)
    }

    if (!existsSync(item.from)) {
      continue
    }

    for (const original of oldFiles({ dir: item.from })) {
      const name = relative(
        item.from,
        original,
      )
      const copy = join(
        item.to,
        name,
      )

      const source = lstatSync(original)

      if (source.isSymbolicLink()) {
        problems.push(`${item.task}: ${name} is a link`)
      } else if (!source.isFile()) {
        problems.push(`${item.task}: ${name} is not a regular file`)
      } else if (!hasRegularCopy({
        root: item.to,
        name,
      })) {
        problems.push(`${item.task}: ${name} exists only in the old place`)
      } else if (!DERIVED_FILES.has(name) && !runtimeLinked({
        home,
        item,
        name,
      })) {
        const contents = readFileSync(original)

        if (!startsWith({
          whole: readFileSync(copy),
          beginning: name === 'task.log' ? withoutTornLine({ log: contents }) : contents,
        })) {
          problems.push(`${item.task}: ${name} differs from its copy`)
        }
      }
    }

    for (const name of [
      'worker.log',
      'task.log',
    ]) {
      const original = join(
        item.from,
        name,
      )
      const runtime = join(
        resolve(home),
        'runtime',
        'tasks',
        item.task,
        name,
      )
      const copy = join(
        item.to,
        name,
      )
      const linked = lstatSync(
        runtime,
        { throwIfNoEntry: false },
      )
      const old = lstatSync(
        original,
        { throwIfNoEntry: false },
      )

      if (!linked?.isFile() || !old?.isFile() || linked.ino !== old.ino || linked.dev !== old.dev) {
        continue
      }

      const contents = readFileSync(runtime)
      const live = name === 'task.log' ? withoutTornLine({ log: contents }) : contents
      const current = lstatSync(
        copy,
        { throwIfNoEntry: false },
      )?.isFile() ? readFileSync(copy) : undefined

      if (current && contents.equals(live) && startsWith({
        whole: contents,
        beginning: current,
      })) {
        relinks.push({
          keep: runtime,
          replace: copy,
        })
      } else if (current && name === 'task.log' && startsWith({
        whole: current,
        beginning: live,
      })) {
        relinks.push({
          keep: copy,
          replace: runtime,
        })
      } else {
        problems.push(`${item.task}: runtime ${name} and the new ${name} cannot be joined`)
      }
    }
  }

  for (const {
    from,
    to,
  } of manifest.memory) {
    if (!lstatSync(
      to,
      { throwIfNoEntry: false },
    )?.isFile()) {
      problems.push(`${to}: memory file is missing`)
    } else if (existsSync(from) && !startsWith({
      whole: readFileSync(to),
      beginning: readFileSync(from),
    })) {
      problems.push(`${to}: memory file differs from the original`)
    }
  }

  if (problems.length) {
    return {
      problems,
      relinks,
    }
  }

  const loaded = readHomeFiles({ home })

  for (const item of manifest.items) {
    const titan = loaded.get(item.titan)
    const task = titan?.tasks[item.task]

    if (titan?.titan.issue || !task || task.issue) {
      problems.push(`${item.task}: not loaded under Titan ${item.titan}`)
    }
  }

  return {
    problems,
    relinks,
  }
}

function relink({
  keep,
  replace,
}: Relink): void {
  const stagingDir = mkdtempSync(join(
    dirname(replace),
    '.relinking-',
  ))

  try {
    const staged = join(
      stagingDir,
      'log',
    )
    linkSync(
      keep,
      staged,
    )
    renameSync(
      staged,
      replace,
    )
  } finally {
    rmSync(
      stagingDir,
      {
        recursive: true,
        force: true,
      },
    )
  }
}

export function removeOldLayout({ home }: { home: string }): number {
  if (homeVersion({ home }) !== NEW_LAYOUT_FORMAT) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Cleanup requires a home switched to format 2',
    })
  }

  const manifest = readManifest({ home })
  const {
    problems,
    relinks,
  } = auditCleanup({ home })

  if (!manifest || problems.length) {
    throw new TitanError({
      message: `the new layout is not verified: ${problems[0] ?? 'no manifest'}`,
      code: 'VALIDATION_ERROR',
      help: problems,
    })
  }

  const remaining = plan({ home })
  const originals = new Map([
    ...manifest.items,
    ...manifest.memory,
  ].map(item => [
    item.from,
    item,
  ] as const))

  for (const item of [
    ...remaining.items,
    ...remaining.memory,
  ]) {
    const original = originals.get(item.from)

    if (original?.sha !== item.sha) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: `Cleanup refused because the originals changed: ${item.from}`,
      })
    }

    if (original.to !== item.to) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: `Cleanup refused because the manifest names the wrong destination for ${item.from}`,
      })
    }
  }

  for (const link of relinks) {
    relink(link)
  }

  for (const { from } of remaining.items) {
    rmSync(
      from,
      {
        recursive: true,
        force: true,
      },
    )
  }

  for (const { from } of remaining.memory) {
    rmSync(
      from,
      { force: true },
    )
  }

  return remaining.items.length
}

export function switchHomeFormat({ home }: { home: string }): void {
  requireOldLayout({ home })
  checkedManifest({ home })
  const problems = verifyNewLayout({ home })

  if (problems.length) {
    throw new TitanError({
      message: `the new layout is not verified: ${problems[0]}`,
      code: 'VALIDATION_ERROR',
    })
  }

  const marker = join(
    resolve(home),
    'home-format.json',
  )

  if (existsSync(marker)) {
    cpSync(
      marker,
      join(
        resolve(home),
        'migrations',
        'projects-as-folders',
        'home-format.before.json',
      ),
    )
  }

  replaceFile({
    path: marker,
    text: `${JSON.stringify({ version: NEW_LAYOUT_FORMAT })}\n`,
  })
}

function setAsideEarlierTry({ home }: { home: string }): void {
  const path = manifestPath({ home })
  const {
    items,
    memory,
  } = readManifest({ home })!
  const copiedMemory = memory.filter(({
    to,
    sha: expected,
  }) => matchesCopy({
    home,
    path: to,
    expected,
  }))
  const aside = mkdtempSync(join(
    dirname(path),
    'earlier-try-',
  ))

  for (const [
    index,
    { to },
  ] of [
      ...items,
      ...copiedMemory,
    ].entries()) {
    requireLayoutDirectories({
      home,
      dir: dirname(to),
    })
    const place = relative(
      resolve(home),
      to,
    )

    if (!COPY_PLACE.test(place)) {
      throw new TitanError({
        code: 'LOG_CORRUPT',
        message: `${path} names ${to}, where no copy goes`,
      })
    }

    if (existsSync(to)) {
      renameSync(
        to,
        join(
          aside,
          `${index}-${basename(to)}`,
        ),
      )
    }
  }

  renameSync(
    path,
    join(
      aside,
      'manifest.json',
    ),
  )
}

// Copies that already match their originals would come out the same, and every failed start would keep one more set of them.
function copyingAgainHelps({ home }: { home: string }): boolean {
  const manifest = readManifest({ home })!

  return !samePlan({
    current: plan({ home }),
    manifest,
  }) || manifest.items.some(item => existsSync(item.to) && copyProblems({
    home,
    item,
  }).length > 0)
}

export function migrateOldLayout({ home }: { home: string }): boolean {
  const version = homeVersion({ home })

  if (version !== undefined && version >= NEW_LAYOUT_FORMAT) {
    return false
  }

  const hasOldMemory = [
    'projects',
    'titans',
  ].some(kind => existsSync(join(
    home,
    'memory',
    kind,
  )))

  if (version === undefined && !hasOldMemory && !hasOldTaskFolders({ home })) {
    return false
  }

  const triedBefore = existsSync(manifestPath({ home }))

  try {
    copyIntoNewLayout({ home })
    switchHomeFormat({ home })
  } catch (error) {
    if (!triedBefore || !copyingAgainHelps({ home })) {
      throw error
    }

    setAsideEarlierTry({ home })
    copyIntoNewLayout({ home })
    switchHomeFormat({ home })
  }

  return true
}

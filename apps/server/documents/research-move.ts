import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stringify } from 'yaml'
import { DOCUMENT_KINDS, documentsDir, ensureDocumentsFolder, TEMPLATE_NAME } from './folder.ts'

interface Owner {
  titan: string
  task: string
  project: string
  title: string
}

interface Move {
  name: string
  header?: string
  owner?: Owner
  skip?: string
}

function directories({ path }: { path: string }) {
  if (!existsSync(path)) {
    return []
  }

  return readdirSync(
    path,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory())
    .map(entry => join(
      path,
      entry.name,
    ))
}

function taskFolders({ home }: { home: string }) {
  const projects = directories({
    path: join(
      home,
      'projects',
    ),
  })
  const titans = directories({
    path: join(
      home,
      'titans',
    ),
  })

  return [
    ...projects.flatMap(project => directories({
      path: join(
        project,
        'tasks',
      ),
    })),
    ...titans.flatMap(titan => directories({
      path: join(
        titan,
        'ideas',
      ),
    })),
  ]
}

const read = ({ path }: { path: string }) => existsSync(path) ? readFileSync(
  path,
  'utf8',
) : ''

const escapePattern = ({ value }: { value: string }) => value.replace(
  /[.*+?^${}()|[\]\\]/g,
  '\\$&',
)

interface Claim {
  owner: Owner
  createdAt: string
  reportedByWorker: boolean
}

function documentOwners({
  home,
  names,
}: {
  home: string
  names: string[]
}) {
  const claims = new Map<string, Claim>()
  const homes = [
    home,
    `file://${home}`,
    '~/.othrys',
    '$OTHRYS_HOME',
    '${OTHRYS_HOME}',
  ].map(value => escapePattern({ value })).join('|')
  const paths = names.map(name => {
    const escaped = escapePattern({ value: name })
    const fileUrl = pathToFileURL(join(
      home,
      'research',
      name,
    )).href
    const reference = `(?:(?:${homes})/)?research/${escaped}|${escapePattern({ value: fileUrl })}`
    const path = new RegExp(String.raw`(?:^|[\s"'(\x60=:]|\\[nrt])(?:${reference})(?=$|[\s"'\x60),;:!?\]]|\.(?=\s|$)|\\[nrt"])`)

    return {
      name,
      path,
    }
  })

  for (const folder of taskFolders({ home })) {
    const taskLog = read({
      path: join(
        folder,
        'task.log',
      ),
    })
    const workerLog = read({
      path: join(
        folder,
        'worker.log',
      ),
    })

    if (!taskLog || !(workerLog.includes('research/') || taskLog.includes('research/'))) {
      continue
    }

    const mentions = new Map<string, boolean>()

    for (const {
      name,
      path,
    } of paths) {
      const reportedByWorker = path.test(workerLog)

      if (reportedByWorker || path.test(taskLog)) {
        mentions.set(
          name,
          reportedByWorker,
        )
      }
    }

    if (!mentions.size) {
      continue
    }

    const first = taskLog.split(
      '\n',
      1,
    )[0]
    let creation

    try {
      creation = JSON.parse(first)
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }

      console.warn(`Cannot read task creation in ${folder}/task.log: ${error.message}`)
      continue
    }

    const {
      at,
      event,
    } = creation ?? {}

    if (!event?.taskId || !event.titanId || typeof at !== 'string') {
      continue
    }

    const owner = {
      titan: event.titanId,
      task: event.taskId,
      project: event.data?.project ?? '',
      title: event.data?.title ?? '',
    }

    for (const [
      name,
      reportedByWorker,
    ] of mentions) {
      const previous = claims.get(name)

      if (previous?.reportedByWorker && !reportedByWorker) {
        continue
      }

      if (previous?.reportedByWorker === reportedByWorker && previous.createdAt <= at) {
        continue
      }

      claims.set(
        name,
        {
          owner,
          createdAt: at,
          reportedByWorker,
        },
      )
    }
  }

  return claims
}

const dateOf = ({
  name,
  path,
}: {
  name: string
  path: string
}) => /(\d{4}-\d{2}-\d{2})/.exec(name)?.[1] ?? statSync(path).mtime.toISOString().slice(
  0,
  10,
)

const kindOf = ({ name }: { name: string }) => DOCUMENT_KINDS.find(kind => name.includes(kind)) ?? 'research'

function headerFor({
  name,
  path,
  owner,
}: {
  name: string
  path: string
  owner?: Owner
}) {
  const fields = {
    title: owner?.title || name.replace(
      /\.md$/i,
      '',
    ),
    kind: kindOf({ name }),
    titan: owner?.titan ?? '',
    task: owner?.task ?? '',
    project: owner?.project || undefined,
    date: dateOf({
      name,
      path,
    }),
  }

  return `---\n${stringify(fields)}---\n\n`
}

export function planResearchMove({ home }: { home: string }): Move[] {
  const research = join(
    home,
    'research',
  )

  const destination = documentsDir({ home })

  if (lstatSync(
    destination,
    { throwIfNoEntry: false },
  )?.isSymbolicLink()) {
    throw new Error(`${destination} is a symlink. Replace it with a real folder before moving.`)
  }

  const sourceFolder = lstatSync(
    research,
    { throwIfNoEntry: false },
  )

  if (!sourceFolder) {
    return []
  }

  if (sourceFolder.isSymbolicLink()) {
    throw new Error(`${research} is a symlink. Replace it with a real folder before moving.`)
  }

  const moves: Move[] = []
  const pending: Move[] = []

  for (const name of readdirSync(research).sort()) {
    const source = join(
      research,
      name,
    )
    const target = join(
      destination,
      name,
    )
    const move: Move = { name }
    moves.push(move)

    if (lstatSync(source).isSymbolicLink()) {
      move.skip = 'already a symlink'
    } else if (name === TEMPLATE_NAME || lstatSync(
      target,
      { throwIfNoEntry: false },
    )) {
      move.skip = 'documents/ already has this name'
    } else {
      pending.push(move)
    }
  }

  if (!pending.length) {
    return moves
  }

  const claims = documentOwners({
    home,
    names: pending.map(move => move.name),
  })

  for (const move of pending) {
    const { name } = move
    move.owner = claims.get(name)?.owner
    const path = join(
      research,
      name,
    )

    if (!/\.md$/i.test(name) || !lstatSync(path).isFile()) {
      continue
    }

    const text = readFileSync(
      path,
      'utf8',
    )
    const hasHeader = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\n)?---[ \t]*(?:\r?\n|$)/.test(text)

    if (!hasHeader) {
      move.header = headerFor({
        name,
        path,
        owner: move.owner,
      })
    }
  }

  return moves
}

export function applyResearchMove({
  home,
  moves,
}: {
  home: string
  moves: Move[]
}) {
  ensureDocumentsFolder({ home })

  for (const move of moves.filter(m => !m.skip)) {
    const from = join(
      home,
      'research',
      move.name,
    )
    const to = join(
      documentsDir({ home }),
      move.name,
    )

    if (lstatSync(
      to,
      { throwIfNoEntry: false },
    )) {
      throw new Error(`Destination already exists: ${to}`)
    }

    if (move.header) {
      const link = join(
        home,
        'research',
        randomUUID(),
      )
      const body = readFileSync(from)
      const destination = openSync(
        to,
        'wx',
        statSync(from).mode,
      )

      try {
        try {
          writeFileSync(
            destination,
            move.header,
          )
          writeFileSync(
            destination,
            body,
          )
        } finally {
          closeSync(destination)
        }

        symlinkSync(
          resolve(to),
          link,
        )

        try {
          renameSync(
            link,
            from,
          )
        } catch (error) {
          unlinkSync(link)
          throw error
        }
      } catch (error) {
        unlinkSync(to)
        throw error
      }

      continue
    }

    renameSync(
      from,
      to,
    )

    try {
      symlinkSync(
        resolve(to),
        from,
      )
    } catch (error) {
      throw new Error(
        `Could not create the symlink at ${from}. The moved entry is at ${to}.`,
        { cause: error },
      )
    }
  }
}

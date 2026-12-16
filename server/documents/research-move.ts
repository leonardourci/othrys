import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DOCUMENT_KINDS, documentsDir, ensureDocumentsFolder } from './folder.ts'

interface Owner {
  titan: string
  task: string
  project: string
  title: string
}

export interface Move {
  name: string
  header?: string
  owner?: Owner
  skip?: string
}

const taskFolders = ({ home }: { home: string }) => {
  const parents = [
    ...[
      'projects',
      'titans',
    ].flatMap(top => existsSync(join(
      home,
      top,
    )) ? readdirSync(
        join(
          home,
          top,
        ),
        { withFileTypes: true },
      ).filter(entry => entry.isDirectory())
        .map(entry => join(
          home,
          top,
          entry.name,
          top === 'projects' ? 'tasks' : 'ideas',
        )) : []),
  ]

  return parents.filter(existsSync).flatMap(parent => readdirSync(parent).map(task => join(
    parent,
    task,
  )))
}

const read = ({ path }: { path: string }) => existsSync(path) ? readFileSync(
  path,
  'utf8',
) : ''

function created({ folder }: { folder: string }) {
  const first = read({
    path: join(
      folder,
      'task.log',
    ),
  }).split(
    '\n',
    1,
  )[0]

  try {
    const line = JSON.parse(first)

    return {
      at: line.at as string,
      event: line.event as {
        titanId?: string
        taskId?: string
        data?: {
          title?: string
          project?: string
        }
      },
    }
  } catch {
    return {
      at: '',
      event: {},
    }
  }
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

function ownerOf({
  home,
  name,
}: {
  home: string
  name: string
}): Owner | undefined {
  const needle = `research/${name}`
  const mentions = taskFolders({ home }).map(folder => ({
    folder,
    worker: read({
      path: join(
        folder,
        'worker.log',
      ),
    }).includes(needle),
    task: read({
      path: join(
        folder,
        'task.log',
      ),
    }).includes(needle),
  }))
    .filter(entry => entry.worker || entry.task)
  // ponytail: the writer reports the path in worker.log; a task.log-only mention is a fallback; ties go to the earliest-created task
  const [best] = mentions.map(entry => ({
    ...entry,
    ...created({ folder: entry.folder }),
  })).sort((
    a,
    b,
  ) => Number(b.worker) - Number(a.worker) || a.at.localeCompare(b.at))

  return best && {
    titan: best.event.titanId ?? '',
    task: best.event.taskId ?? '',
    project: best.event.data?.project ?? '',
    title: best.event.data?.title ?? '',
  }
}

const headerFor = ({
  name,
  path,
  owner,
}: {
  name: string
  path: string
  owner?: Owner
}) => `---
title: ${owner?.title || name.replace(
  /\.md$/,
  '',
)}
kind: ${kindOf({ name })}
titan: ${owner?.titan ?? ''}
task: ${owner?.task ?? ''}${owner?.project ? `\nproject: ${owner.project}` : ''}
date: ${dateOf({
  name,
  path,
})}
---

`

export function planResearchMove({ home }: { home: string }): Move[] {
  const research = join(
    home,
    'research',
  )

  if (!existsSync(research)) {
    return []
  }

  return readdirSync(research).sort()
    .map((name): Move => {
      const path = join(
        research,
        name,
      )

      if (lstatSync(path).isSymbolicLink()) {
        return {
          name,
          skip: 'already a symlink',
        }
      }

      if (existsSync(join(
        home,
        'documents',
        name,
      ))) {
        return {
          name,
          skip: 'documents/ already has this name',
        }
      }

      const owner = ownerOf({
        home,
        name,
      })
      const text = name.endsWith('.md') ? readFileSync(
        path,
        'utf8',
      ) : undefined

      return {
        name,
        owner,
        header: text !== undefined && !text.startsWith('---\n') ? headerFor({
          name,
          path,
          owner,
        }) : undefined,
      }
    })
}

export function applyResearchMove({
  home,
  moves,
}: {
  home: string
  moves: Move[]
}) {
  ensureDocumentsFolder()

  for (const move of moves.filter(m => !m.skip)) {
    const from = join(
      home,
      'research',
      move.name,
    )
    const to = join(
      documentsDir(),
      move.name,
    )
    renameSync(
      from,
      to,
    )

    if (move.header) {
      writeFileSync(
        to,
        move.header + readFileSync(
          to,
          'utf8',
        ),
      )
    }

    symlinkSync(
      to,
      from,
    )
  }
}

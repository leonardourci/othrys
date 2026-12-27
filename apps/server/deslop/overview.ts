import { basename, dirname } from 'node:path'
import { requiredChecks } from '#github/merge-evidence.ts'
import { readSettingsFile, type ProjectSettings } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan, titanExists } from '#store/store.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import type { DeslopOverview, DeslopProject, DeslopProjectDetails, PageReview } from './model.ts'
import { pageReview } from './page-reviews.ts'
import { newestVersion, olderThan, projectVersion } from './releases.ts'
import { newestRecord } from './review-record.ts'
import { repositoryFolder } from './review.ts'
import { reviewOfRecord } from './task-reviews.ts'
import { configFile } from './uses-deslop.ts'

const CHECK = 'deslop'

export const changeTaskKey = ({ project }: { project: string }) => `deslop-change:${project}:`

export function openCard({
  prefix,
  titans,
}: {
  prefix: string
  titans: string[]
}): DeslopProject['task'] {
  for (const titan of titans.filter(titanId => titanExists({ titanId }))) {
    const card = Object.values(loadTitan({ titanId: titan }).state.cards).find(card =>
      card.key.startsWith(prefix) && liveTask({ card }) && !taskDone({ card }))

    if (card) {
      return {
        titan,
        id: card.id,
        title: card.title,
      }
    }
  }

  return undefined
}

export const changeTask = ({
  project,
  titans,
}: {
  project: string
  titans: string[]
}) => openCard({
  prefix: changeTaskKey({ project }),
  titans,
})

function projectRow({
  name,
  project,
  repo,
  newest,
}: {
  name: string
  project: ProjectSettings
  repo: string
  newest?: string
}): DeslopProject {
  const config = configFile({
    project: {
      path: repo,
      github: project.github,
    },
  })
  const version = config && projectVersion({ path: repo })
  const on = project.deslop !== false
  const outdated = version !== undefined && newest !== undefined && olderThan({
    version,
    newest,
  })

  return {
    name,
    titans: project.titans,
    config,
    on,
    version,
    update: outdated ? newest : undefined,
    task: changeTask({
      project: name,
      titans: project.titans,
    }),
  }
}

export async function deslopOverview(): Promise<DeslopOverview> {
  const { document } = readSettingsFile()
  const newest = await newestVersion()
  const attached = Object.entries(document.projects).filter(([
    , { titans },
  ]) => titans.length > 0)

  return {
    newest,
    projects: attached.flatMap(([
      name,
      project,
    ]) => project.repo ? [
      projectRow({
        name,
        project,
        repo: project.repo,
        newest,
      }),
    ] : []),
    titans: Object.entries(document.titans).map(([
      id,
      { deslop },
    ]) => ({
      id,
      on: deslop !== false,
    })),
  }
}

async function lastReview({
  repositories,
}: { repositories: string[] }): Promise<PageReview | undefined> {
  const reviews = await Promise.all(repositories.map(async repo => {
    const repository = repositoryFolder({ repo })
    const record = await newestRecord({ repository })

    return record && reviewOfRecord({
      record,
      repository,
      branch: decodeURIComponent(basename(dirname(record.path))),
    })
  }))
  const [last] = reviews.filter(review => review !== undefined).toSorted((
    a,
    b,
  ) => b.updatedAt.localeCompare(a.updatedAt))

  return last && pageReview({ review: last })
}

export async function deslopProjectDetails({
  name,
}: { name: string }): Promise<DeslopProjectDetails> {
  const project = readSettingsFile().document.projects[name]

  if (!project) {
    throw new TitanError({
      message: `no project is called ${name}`,
      code: 'NOT_FOUND',
    })
  }

  const { github: repositories = [] } = project
  const [
    checks,
    last,
  ] = await Promise.all([
    Promise.all(repositories.map(repo => requiredChecks({ repo }))),
    lastReview({ repositories }),
  ])

  return {
    config: configFile({
      project: {
        path: project.repo,
        github: repositories,
      },
    }),
    required: checks.flat().includes(CHECK),
    last,
  }
}

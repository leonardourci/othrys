import { defineCommand, UsageError } from '#cli/define-command.ts'
import { requestCwd } from '#cli/request-context.ts'
import { REPO_LIST_LIMIT, repoStateLines } from '#github/repo-state-file.ts'
import { isRecent, newestRepoState } from '#github/repo-state.ts'
import { matchesProject } from '#projects/identity.ts'
import { folderColumns, projectsFor } from '#projects/read.ts'
import { canonical } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import type { TitanState } from '#store/model.ts'
import { workerIdentity } from '#workers/worker-identity.ts'

const NO_ANSWER = 'GitHub gave no new answer; `gh auth status` shows whether gh is signed in'

function projectHere({
  state,
  actor,
}: {
  state: TitanState
  actor?: string
}): string | undefined {
  const task = workerIdentity({ actor })?.task
  const folder = canonical({ path: requestCwd() })
  const columns = folder ? folderColumns({
    state,
    folder,
  }) : []

  return (task && state.cards[task]?.project) ?? columns[0]
}

async function repositoryRow({
  titanId,
  repository,
}: {
  titanId: string
  repository: string
}) {
  const state = await newestRepoState({
    titanId,
    repository: repository.toLowerCase(),
  })

  if (!state) {
    return {
      repository,
      problem: NO_ANSWER,
    }
  }

  const row = {
    repository,
    read: state.fetchedAt,
    ...repoStateLines({ state }),
  }

  return isRecent({ state }) ? row : {
    ...row,
    problem: NO_ANSWER,
  }
}

export const githubCommand = defineCommand({
  name: 'github',
  summary: `Lists the open issues and pull requests of a project's GitHub repositories, up to ${REPO_LIST_LIMIT} of each, the last changed first.`,
  example: 'othrys github --project shop',
  flags: {
    project: {
      type: 'string',
      placeholder: '<name>',
      description: 'The project. Without it, the project of the worker\'s task or of the current folder.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
  },
  run: async ({
    input,
    titanId,
  }) => {
    const { state } = loadTitan({ titanId })
    const projects = projectsFor({ state })
    const ref = input.project ?? projectHere({
      state,
      actor: input.actor,
    })
    const project = projects.find(project => matchesProject({
      project,
      ref,
    }))

    if (!project) {
      throw new UsageError({
        message: ref === undefined ? 'no project to look up' : `no project named ${ref}`,
        fix: `add --project with ${projects.map(({ name }) => name).join(', ') || 'a project name once one exists'}`,
      })
    }

    return {
      project: project.name,
      repositories: await Promise.all((project.github ?? []).map(repository => repositoryRow({
        titanId,
        repository,
      }))),
    }
  },
  hints: () => [
    'Othrys asks GitHub at most every 5 minutes; `read` is when it last did',
    'Read one with `gh issue view <number> --repo <owner/repo>` or `gh pr view <number> --repo <owner/repo>`',
  ],
})

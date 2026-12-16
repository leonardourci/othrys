import type { TitanState } from '#core/model.ts'
import { canonical } from '#store/paths.ts'
import { readNativeTitan } from '#core/native-read.ts'
import { withSettings } from '#settings/overlay.ts'
import { folderColumns } from '#projects/read.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { recordContext } from '#titan/file-context.ts'
import { describeRepoState, readRepoState } from '#integrations/github/repo-state-file.ts'
import { liveTask, rankOf, taskDone } from '#tasks/select.ts'

const CONTEXT_TASKS = 5
const titanId = process.argv[2] ?? 'default'
const folder = canonical({ path: process.cwd() })
const state: TitanState = withSettings({
  state: readNativeTitan({ titanId }).state,
  titanId,
})
const columns = folder ? folderColumns({
  state,
  folder,
}) : []
const column = columns.length === 1 ? columns[0] : undefined
const project = state.projects?.find(project => project.name === column)

if (project) {
  const open = Object.values(state.cards)
    .filter(card => liveTask({ card }) && card.project === project.name
      && !taskDone({ card }))
    .map(card => ({
      card,
      status: cardStatus({
        card,
        cards: state.cards,
        sessions: state.sessions,
      }),
    }))
    .sort((
      a,
      b,
    ) => rankOf({ card: a.card }) - rankOf({ card: b.card }))

  console.log([
    `Othrys Titan ${titanId}, project ${project.name}: ${open.length} open tasks.`,
    ...open.slice(
      0,
      CONTEXT_TASKS,
    ).map(({
      card,
      status,
    }) => `${card.id}: ${card.title} (${status.text})`),
    ...(project.github ?? []).flatMap(repository => {
      const github = readRepoState({
        titanId,
        repository: repository.toLowerCase(),
      })

      return github ? [
        describeRepoState({
          repository,
          state: github,
        }),
      ] : []
    }),
    recordContext({ titanId }),
  ].join('\n'))
}

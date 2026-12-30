import { defineCommand, UsageError } from '#cli/define-command.ts'
import { matchesProject } from '#projects/identity.ts'
import { projectsFor } from '#projects/read.ts'
import { loadTitan } from '#store/store.ts'
import { projectHere } from '#projects/context.ts'

export const drawingsCommand = defineCommand({
  name: 'drawings',
  summary: 'Lists a project’s drawings by title, description and card, without reading their pages.',
  example: 'othrys drawings --project shop',
  flags: {
    project: {
      type: 'string',
      description: 'The project; the worker’s task or current folder when left out.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
  },
  run: ({
    input,
    titanId,
  }) => {
    const { state } = loadTitan({ titanId })
    const ref = input.project ?? projectHere({
      state,
      actor: input.actor,
    })
    const project = projectsFor({ state }).find(project => matchesProject({
      project,
      ref,
    }))

    if (!project) {
      throw new UsageError({
        message: 'no matching project',
        fix: 'add --project with a project name',
      })
    }

    return {
      project: project.name,
      drawings: Object.values(state.cards).filter(card => matchesProject({
        project,
        ref: card.project,
      }))
        .flatMap(card => (card.drawings ?? []).map(drawing => ({
          title: drawing.title,
          description: drawing.description ?? '',
          card: card.id,
          task: card.title,
          name: drawing.name,
        }))),
    }
  },
  hints: () => ['Before making a drawing, look here for a matching title and description; open only a match.'],
})

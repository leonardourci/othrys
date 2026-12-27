import { meta } from '#cli/cli-support.ts'
import { defineCommand, UsageError } from '#cli/define-command.ts'
import { startProjectChange } from '#deslop/change-project.ts'
import { deslopOverview, deslopProjectDetails } from '#deslop/overview.ts'
import { proposeSetUp, setUpOnThisComputer } from '#deslop/set-up.ts'
import { switchInSettings, switchTask, type TaskChoice } from '#deslop/set-switch.ts'

function chosen({ flags }: { flags: Record<string, unknown> }): string[] {
  return Object.keys(flags).filter(name => flags[name])
}

export const deslopCommand = defineCommand({
  name: 'deslop',
  summary: 'Lists which projects use deslop, its version in each and what is switched off. Switches it for a project, a whole Titan or one task: a task’s own choice wins, and without one it is off when its project or its Titan is off. Updates it or sets it up through a small task that opens a pull request.',
  example: 'othrys deslop --off --task task-1234',
  flags: {
    on: {
      type: 'boolean',
      description: 'Switch it on for the project, Titan or task named with it.',
    },
    off: {
      type: 'boolean',
      description: 'Switch it off there: new workers are told not to run it, and cards and merges say nothing about it. A review in progress runs to its end.',
    },
    follow: {
      type: 'boolean',
      description: 'With --task: drop the task’s own choice, so it follows its project and its Titan again.',
    },
    update: {
      type: 'boolean',
      description: 'With --project: start a task that brings the newest deslop into the project.',
    },
    'set-up': {
      type: 'boolean',
      description: 'With --project: start a task that sets deslop up in the project.',
    },
    configuration: {
      type: 'string',
      placeholder: '<json>',
      description: 'With --set-up: the whole text of the configuration, which deslop checks first. Without it, the task or deslop itself chooses one.',
    },
    'on-this-computer': {
      type: 'boolean',
      description: 'With --set-up: keep the configuration only on this computer, under ~/.deslop, and change nothing in the repository. It is saved at once, and deslop is installed with npm when this computer has none.',
    },
    project: {
      type: 'string',
      placeholder: '<name>',
      description: 'A project, by its name in settings.json, for every Titan that has it. Alone, it says which file holds its configuration, whether GitHub asks for the deslop check before a merge, and how the last review ended.',
    },
    'whole-titan': {
      type: 'boolean',
      description: 'The Titan the command runs on, for all its tasks.',
    },
    task: {
      type: 'string',
      placeholder: '<task>',
      description: 'One task.',
    },
    actor: {
      type: 'string',
      description: 'The caller’s identity.',
    },
    'event-id': {
      type: 'string',
      description: 'A stable ID for retrying this action.',
    },
  },
  check: ({ input }) => {
    const actions = chosen({
      flags: {
        on: input.on,
        off: input.off,
        follow: input.follow,
        update: input.update,
        'set-up': input['set-up'],
      },
    })
    const places = chosen({
      flags: {
        project: input.project,
        'whole-titan': input['whole-titan'],
        task: input.task,
      },
    })

    if ((input.configuration !== undefined || input['on-this-computer']) && !input['set-up']) {
      throw new UsageError({
        message: '--configuration and --on-this-computer belong to --set-up',
        fix: 'add --set-up and --project with its name in settings.json',
      })
    }

    const onlyLooks = !actions.length && (!places.length || (places.length === 1 && input.project))

    if (onlyLooks) {
      return
    }

    if (actions.length !== 1 || places.length !== 1) {
      throw new UsageError({
        message: 'name one thing to do and one place',
        fix: 'use --on or --off with --project, --whole-titan or --task',
      })
    }

    if (input.follow && !input.task) {
      throw new UsageError({
        message: '--follow belongs to a task',
        fix: 'add --task, or use --on for a project or a Titan',
      })
    }

    if ((input.update || input['set-up']) && !input.project) {
      throw new UsageError({
        message: `--${actions[0]} belongs to a project`,
        fix: 'add --project with its name in settings.json',
      })
    }
  },
  run: async ({
    input,
    titanId,
  }) => {
    const change = meta({ values: input })
    const {
      project,
      task,
    } = input

    if (task) {
      let choice: TaskChoice = null

      if (!input.follow) {
        choice = input.on ? 'on' : 'off'
      }

      return await switchTask({
        titanId,
        task,
        choice,
        meta: change,
      })
    }

    if (project && input['on-this-computer']) {
      await setUpOnThisComputer({
        name: project,
        text: input.configuration ?? (await proposeSetUp({ name: project })).text,
      })

      return { ...await deslopOverview() }
    }

    if (project && (input.update || input['set-up'])) {
      const started = await startProjectChange({
        titanId,
        project,
        kind: input.update ? 'update' : 'set-up',
        text: input.configuration,
        meta: change,
      })

      return {
        ...await deslopOverview(),
        ...started,
      }
    }

    if (project && !input.on && !input.off) {
      return { ...await deslopProjectDetails({ name: project }) }
    }

    if (input.on || input.off) {
      switchInSettings({
        find: ({ document }) => project
          ? document.projects[project]
          : document.titans[titanId],
        on: input.on === true,
        meta: change,
      })
    }

    return { ...await deslopOverview() }
  },
})

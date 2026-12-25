import { defineCommand, UsageError } from '#cli/define-command.ts'
import { integer, meta } from '#core/cli-support.ts'
import { requestEnv } from '#core/request-context.ts'
import { titanExists } from '#core/store.ts'
import { polisFile } from '#memory/files.ts'
import { POLIS_COLORS, POLIS_ICONS } from '#poleis/looks.ts'
import { removePolis, renamePolis, savePolis, saveProjectPolis, type PolisChange } from '#poleis/poleis.service.ts'
import { titanNotice } from '#titan/settings-notice.ts'

const LIST = ({ text }: { text?: string }) => text === undefined ? undefined : text.split(',').map(item => item.trim())
  .filter(Boolean)

export const polisCommand = defineCommand({
  name: 'polis',
  summary: 'Makes a polis, changes one, renames it or removes it: its folders, its projects, the accounts its agents may use, its icon and its color, kept in settings.json.',
  example: 'othrys polis --new --name athens --folders ~/projects --accounts claude:default,codex:default --icon owl --color teal',
  flags: {
    name: {
      type: 'string',
      required: true,
      description: 'The polis, as in titans.<id>.polis and memory/poleis/<polis>.md.',
    },
    new: {
      type: 'boolean',
      description: 'Make a polis that does not exist yet; it needs --accounts. Without it, the polis must exist and only the given fields change.',
    },
    rename: {
      type: 'string',
      placeholder: '<name>',
      description: 'The new name of the polis. Its Titans and its memory file move with it.',
    },
    remove: {
      type: 'boolean',
      description: 'Take the polis out of settings.json once no Titan is in it. Its memory file stays.',
    },
    attach: {
      type: 'string',
      placeholder: '<project>',
      description: 'Attach a project to the polis, by its name in settings.json. It stays in the poleis it is in.',
    },
    detach: {
      type: 'string',
      placeholder: '<project>',
      description: 'Take a project off the polis. Nothing is deleted, and tasks that started keep their polis.',
    },
    add: {
      type: 'string',
      placeholder: '<folder or account>',
      description: 'Add one folder or registered account to the polis; the others stay.',
    },
    drop: {
      type: 'string',
      placeholder: '<folder or account>',
      description: 'Take one folder or account out of the polis; the others stay.',
    },
    folders: {
      type: 'string',
      placeholder: '<folder,...>',
      description: 'Every folder of the polis, absolute or under ~, comma separated; this list replaces the old one, and an empty value clears it.',
    },
    accounts: {
      type: 'string',
      placeholder: '<account,...>',
      description: 'Every registered account its agents may use, comma separated, in no order; this list replaces the old one.',
    },
    icon: {
      type: 'choice',
      values: POLIS_ICONS,
      description: 'The icon the page shows for the polis.',
    },
    color: {
      type: 'choice',
      values: POLIS_COLORS,
      description: 'The color the page shows for the polis.',
    },
    'if-revision': {
      type: 'string',
      description: 'Refuse the change when settings.json is no longer at this revision.',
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
    const accounts = LIST({ text: input.accounts })
    const nothing = [
      input.folders,
      input.accounts,
      input.icon,
      input.color,
    ].every(value => value === undefined)

    const alone = [
      input.rename,
      input.remove || undefined,
      input.attach,
      input.detach,
      input.add,
      input.drop,
    ].filter(value => value !== undefined)

    if (alone.length) {
      if (input.new || !nothing || alone.length > 1) {
        throw new UsageError({
          message: '--rename, --remove, --attach, --detach, --add and --drop each go alone',
          fix: 'run one command for each of them and another for the other fields',
        })
      }

      return
    }

    if (input.new && !accounts?.length) {
      throw new UsageError({
        message: 'a new polis needs at least one account',
        fix: 'add --accounts with the registered accounts its agents may use, comma separated',
        example: `othrys polis --new --name ${input.name} --accounts claude:default`,
      })
    }

    if (!input.new && nothing) {
      throw new UsageError({
        message: 'nothing to change',
        fix: 'add --folders, --accounts, --icon, --color, --add, --drop, --attach, --detach, --rename or --remove, or --new to make the polis',
      })
    }
  },
  run: async ({ input }) => {
    const write = {
      name: input.name,
      meta: meta({
        values: {
          ...input,
          actor: input.actor ?? requestEnv().OTHRYS_ACTOR,
        },
      }),
      ifRevision: integer({
        value: input['if-revision'],
        flag: '--if-revision',
      }),
    }

    if (input.remove) {
      const {
        changed,
        revision,
      } = removePolis(write)

      return {
        removed: input.name,
        changed,
        revision,
      }
    }

    const project = input.attach ?? input.detach

    if (project !== undefined) {
      const {
        changed,
        revision,
      } = saveProjectPolis({
        ...write,
        project,
        attached: input.attach !== undefined,
      })

      return {
        polis: input.name,
        project,
        changed,
        revision,
      }
    }

    if (input.rename !== undefined) {
      const {
        titans,
        polis,
        changed,
        revision,
      } = renamePolis({
        ...write,
        to: input.rename,
      })

      for (const titanId of titans.filter(id => titanExists({ titanId: id }))) {
        await titanNotice({
          titanId,
          id: `polis:${input.name}:${revision}`,
          at: write.meta.at,
          text: `The polis ${input.name} is now called ${input.rename}. Its memory is memory/${polisFile({ polis: input.rename })}.`,
          multiline: true,
        })
      }

      return {
        polis: input.rename,
        ...polis,
        changed,
        revision,
      }
    }

    const change: PolisChange = {}
    const folders = LIST({ text: input.folders })
    const accounts = LIST({ text: input.accounts })

    if (folders) {
      change.folders = folders
    }

    if (accounts) {
      change.accounts = accounts
    }

    if (input.icon) {
      change.icon = input.icon
    }

    if (input.color) {
      change.color = input.color
    }

    const saved = savePolis({
      ...write,
      create: input.new === true,
      change,
      add: input.add,
      drop: input.drop,
    })

    return {
      polis: input.name,
      ...saved.polis,
      changed: saved.changed,
      revision: saved.revision,
    }
  },
  hints: () => ['Tasks in the polis’s folders start only on its accounts; titans.<id>.polis puts a Titan in it'],
})

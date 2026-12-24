import { defineCommand, UsageError } from '#cli/define-command.ts'
import { integer, meta } from '#core/cli-support.ts'
import { requestEnv } from '#core/request-context.ts'
import { POLIS_COLORS, POLIS_ICONS } from '#poleis/looks.ts'
import { savePolis, type PolisChange } from '#poleis/poleis.service.ts'

const LIST = ({ text }: { text?: string }) => text === undefined ? undefined : text.split(',').map(item => item.trim())
  .filter(Boolean)

export const polisCommand = defineCommand({
  name: 'polis',
  summary: 'Makes a polis or changes one in settings.json: its folders, the accounts its agents may use, its icon and its color.',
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
        fix: 'add --folders, --accounts, --icon or --color, or --new to make the polis',
      })
    }
  },
  run: ({ input }) => {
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
      name: input.name,
      create: input.new === true,
      change,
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

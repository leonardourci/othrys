import { commandNotices, inform } from '#cli/command-notices.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { TitanState } from '#store/model.ts'
import type { Meta } from '#cli/command-meta.ts'
import type { Output } from '#cli/cli-support.ts'
import { ApplyError, type ApplyIssue } from '#cli/apply/schema.ts'
import { asRecord } from '#cli/command-validation.ts'
import { withWriter } from '#store/writer.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { settingsNotice } from '#titan/settings-notice.ts'
import { TitanError } from '#store/errors.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { storedOffers } from './model-catalog.ts'
import type { DispatchProposal } from '#workers/model.ts'
import { canonical, checkDispatch, mergePatch, outOfDate, patchChanges, type DispatchChange, type DispatchDocument, type DispatchIssue } from './dispatch-check.ts'
import { loginFolder, lockedDocument, saveDispatch, type Account } from './dispatch-config.ts'
import { agentAccounts, readSettingsFile } from '#settings/file.ts'
import { titanActor } from '#cli/request-context.ts'
import { isDeepStrictEqual } from 'node:util'

type Fields = Record<string, unknown>

export interface DispatchEnvelope {
  version: 1
  expected?: { revision: number }
  patch: Fields
}

export const DISPATCH_HELP_LINE = ['Read dispatch in settings.json and run `othrys setup check` to check an edit']

const ENVELOPE_FIELDS = [
  'version',
  'expected',
  'patch',
]

const issue = ({
  path,
  reason,
}: {
  path: string
  reason: string
}): ApplyIssue => ({
  operation: null,
  path,
  code: 'VALIDATION_ERROR',
  reason,
})

export function parseEnvelope({ value: raw }: { value: unknown }): DispatchEnvelope {
  const value = asRecord({ value: raw })

  if (!value) {
    throw new ApplyError({
      errors: [
        issue({
          path: '',
          reason: 'the document must be an object with version, expected and patch',
        }),
      ],
      help: DISPATCH_HELP_LINE,
    })
  }

  const errors = Object.keys(value).filter(key => !ENVELOPE_FIELDS.includes(key))
    .map(key => issue({
      path: `/${key}`,
      reason: 'unknown field; the document takes version, expected and patch',
    }))

  if (value.version !== 1) {
    errors.push(issue({
      path: '/version',
      reason: 'version must be 1',
    }))
  }

  const expected = asRecord({ value: value.expected })
  const revision = expected?.revision

  if (value.expected !== undefined && (!expected || Object.keys(expected).some(key => key !== 'revision')
    || !Number.isInteger(revision) || (revision as number) < 0)) {
    errors.push(issue({
      path: '/expected',
      reason: 'expected takes only revision, a non-negative integer, the revision in settings.json',
    }))
  }

  if (!asRecord({ value: value.patch })) {
    errors.push(issue({
      path: '/patch',
      reason: 'patch must be an object naming only what changes; null removes a key',
    }))
  }

  if (errors.length) {
    throw new ApplyError({
      errors,
      help: DISPATCH_HELP_LINE,
    })
  }

  return value as unknown as DispatchEnvelope
}

export const dispatchRevision = () => readSettingsFile().revision

const appliedIds = new Map<string, {
  digest: string
  receipt: Output
  changes: DispatchChange[]
}>()

// A save may keep an error the saved document already had, so an old or merged document can be fixed one patch at a time.
function newErrors({
  before,
  after,
}: {
  before: DispatchDocument
  after: DispatchDocument
}): DispatchIssue[] {
  const known = new Set(checkDispatch({ document: before }).map(found => `${found.path} ${found.problem}`))

  const configured = agentAccounts({ document: readSettingsFile().document })
  const derivedChanges: DispatchIssue[] = Object.entries(configured).filter(([
    name,
    account,
  ]) => !isDeepStrictEqual(
    account,
    after.accounts[name],
  ))
    .map(([name]) => ({
      path: `/accounts/${name}`,
      level: 'error',
      problem: `Change global.agents.${name.slice('agent:'.length)} in settings.json; its account is derived`,
    }))

  return [
    ...derivedChanges,
    ...dispatchIssues({ document: after }).filter(found => found.level === 'error'
    && !known.has(`${found.path} ${found.problem}`)),
  ]
}

// Model and login-folder warnings need the catalog and the disk, so only the CLI and server add them.
export function dispatchIssues({ document }: { document: DispatchDocument }) {
  return checkDispatch({
    document,
    catalog: storedOffers(),
    exists: ({ folder }) => existsSync(loginFolder({ account: { folder } as Account })),
  })
}

// --if-revision names the dispatch revision, so the Titan event that records a proposal never checks it.
function eventMeta({ meta }: { meta: Meta }): Meta {
  const event = structuredClone(meta)
  delete event.ifRevision

  return event
}

function changeDescription({ change }: { change: DispatchChange }): string {
  const [
    , section,
    name,
    field,
  ] = change.path.split('/')
  const rule = section === 'default' ? 'default rule' : `${name} rule`
  const candidateList = section === 'default' || (section === 'rules' && field === 'candidates')

  if (candidateList && Array.isArray(change.before) && Array.isArray(change.after)
    && change.before.length === change.after.length) {
    const before = change.before
    const edits = change.after.flatMap((
      candidate,
      index,
    ) => {
      const previous = asRecord({ value: before[index] })
      const next = asRecord({ value: candidate })

      if (!previous || !next) {
        return []
      }

      return Object.keys({
        ...previous,
        ...next,
      }).filter(key => !isDeepStrictEqual(
        previous[key],
        next[key],
      ))
        .map(key => ({
          key,
          value: next[key],
        }))
    })
    const edit = edits[0]

    if (edits.length === 1 && edit) {
      const value = edit.value === undefined ? 'default' : String(edit.value)

      return `${rule}’s ${edit.key} to ${value}`
    }
  }

  if (section === 'rules' || section === 'default') {
    return rule
  }

  return name ? `${section}: ${name}` : String(section)
}

async function dispatchNotice({
  titanId,
  id,
  changes: changed,
  meta,
}: {
  titanId: string
  id: string
  changes: DispatchChange[]
  meta: Meta
}): Promise<void> {
  if (!changed.length) {
    return
  }

  const changes = changed.map(change => changeDescription({ change }))
  await settingsNotice({
    titanId,
    meta,
    changeId: `dispatch:${id}`,
    text: `Changed ${changes.join('; ')}`,
  })
}

// One patch, checked whole: every rule, account and order change goes through here.
export async function applyDispatch({
  titanId,
  envelope,
  meta,
  check = false,
  proposeIt = false,
}: {
  titanId: string
  envelope: DispatchEnvelope
  meta: Meta
  check?: boolean
  proposeIt?: boolean
  summary: string
}): Promise<Output> {
  return withAsyncRegistryLock({
    fn: async () => {
      const document = lockedDocument()
      const revision = dispatchRevision()
      const digest = createHash('sha256').update(canonical({
        value: {
          envelope,
          actor: meta.actor,
          propose: proposeIt,
        },
      }))
        .digest('hex')
      const seen = meta.id === undefined ? undefined : appliedIds.get(meta.id)

      if (seen) {
        if (seen.digest !== digest) {
          throw new TitanError({
            message: `event id ${meta.id} was already used with different contents or actor`,
            code: 'IDEMPOTENCY_CONFLICT',
          })
        }

        await dispatchNotice({
          titanId,
          id: meta.id!,
          changes: seen.changes,
          meta,
        })

        return {
          ...seen.receipt,
          duplicate: true,
        }
      }

      const expected = envelope.expected?.revision ?? meta.ifRevision

      if (expected !== undefined && expected !== revision) {
        throw new TitanError({
          message: `heads dispatch is at revision ${revision}, not ${expected}; read dispatch in settings.json and patch again`,
          code: 'REVISION_CONFLICT',
        })
      }

      const after = mergePatch({
        target: document,
        patch: envelope.patch,
      }) as DispatchDocument
      const issues = dispatchIssues({ document: after })
      const errors = newErrors({
        before: document,
        after,
      })

      if (errors.length) {
        throw new ApplyError({
          errors: errors.map(found => issue({
            path: found.path,
            reason: found.problem,
          })),
          help: DISPATCH_HELP_LINE,
        })
      }

      const changes = patchChanges({
        document,
        patch: envelope.patch,
      })
      const remaining = issues.map(found => `${found.level} ${found.path}: ${found.problem}`)

      if (!changes.length) {
        const unchanged: Output = {
          event: 'none: unchanged',
          revision,
        }

        // A retry of this id must answer the same, even after a later change makes the patch apply.
        if (meta.id !== undefined && !check) {
          appliedIds.set(
            meta.id,
            {
              digest,
              receipt: unchanged,
              changes: [],
            },
          )
        }

        return unchanged
      }

      if (check) {
        return {
          applied: false,
          check: true,
          revision,
          changes,
          issues: remaining,
        }
      }

      if (proposeIt) {
        inform({
          audience: 'agent',
          reason: 'Dispatch settings applied directly; confirmation is no longer needed',
          clear: 'Read dispatch in settings.json to inspect dispatch settings',
        })
      }

      saveDispatch({
        document: after,
        meta,
        ifRevision: revision,
      })
      const id = meta.id ?? randomUUID()
      const receipt: Output = {
        applied: true,
        revision: dispatchRevision(),
        changes,
        issues: remaining,
        notices: commandNotices(),
      }
      appliedIds.set(
        id,
        {
          digest,
          receipt,
          changes,
        },
      )
      await dispatchNotice({
        titanId,
        id,
        changes,
        meta,
      })

      return receipt
    },
  })
}

export interface ProposalStatus {
  token: string
  summary: string
  changes: DispatchChange[]
  // Set, with its reason, once the proposal can only be dismissed.
  outOfDate: boolean
  reason?: string
}

// Proposals from before dispatch became one patchable document carry whole files, so they can only be dismissed.
function proposalProblem({
  document,
  proposal,
}: {
  document: DispatchDocument
  proposal: DispatchProposal
}): string | undefined {
  if (proposal.kind !== 'dispatch' || outOfDate({
    document,
    changes: JSON.parse(proposal.before) as DispatchChange[],
  })) {
    return 'This proposal is out of date: heads dispatch changed since Titan proposed it'
  }

  const errors = newErrors({
    before: document,
    after: mergePatch({
      target: document,
      patch: JSON.parse(proposal.value),
    }) as DispatchDocument,
  })

  return errors.length ? `This proposal no longer checks: ${errors.map(found => `${found.path} ${found.problem}`).join('; ')}` : undefined
}

export function proposalStatus({ state }: { state: TitanState }): ProposalStatus[] {
  const document = lockedDocument()

  return (state.dispatchProposals ?? []).filter(proposal => proposal.kind !== 'command')
    .map(proposal => {
      const reason = proposalProblem({
        document,
        proposal,
      })
      const status: ProposalStatus = {
        token: proposal.token,
        summary: proposal.summary,
        changes: proposal.kind === 'dispatch' ? JSON.parse(proposal.before) as DispatchChange[] : [],
        outOfDate: reason !== undefined,
      }

      if (reason) {
        status.reason = reason
      }

      return status
    })
}

function saveProposal({
  proposal,
  id,
  changes,
  meta,
}: {
  proposal: DispatchProposal
  id: string
  changes: DispatchChange[]
  meta: Meta
}): void {
  const document = lockedDocument()
  const problem = proposalProblem({
    document,
    proposal,
  })

  if (problem) {
    throw new TitanError({
      message: problem,
      code: 'CONFLICT',
      help: ['Dismiss it and ask Titan to propose the change again'],
    })
  }

  saveDispatch({
    document: mergePatch({
      target: document,
      patch: JSON.parse(proposal.value),
    }) as DispatchDocument,
    meta,
  })
  appliedIds.set(
    id,
    {
      digest: '',
      receipt: {},
      changes,
    },
  )
}

export async function resolveProposal({
  titanId,
  action,
  token,
  meta,
}: {
  titanId: string
  action: 'confirm' | 'dismiss'
  token: string
  meta: Meta
}): Promise<Output> {
  if (titanActor({ actor: meta.actor })) {
    inform({
      reason: 'Dispatch proposal answered by an agent',
      clear: 'Read dispatch in settings.json',
    })
  }

  return withAsyncRegistryLock({
    fn: async () => {
      const state = await withWriter({
        titanId,
        fn: ({ writer }) => writer.state,
      })
      const proposal = state.dispatchProposals?.find(p => p.token === token)

      if (!proposal) {
        return { event: 'none: proposal already resolved or missing' }
      }

      if (proposal.kind === 'command') {
        throw new TitanError({
          message: 'Answer this question with approval confirm|dismiss',
          code: 'VALIDATION_ERROR',
        })
      }

      const changes = proposal.kind === 'dispatch' ? JSON.parse(proposal.before) as DispatchChange[] : []

      if (action === 'confirm') {
        const id = `proposal-${token}`

        // A confirm whose save landed before recording the resolution failed only records it on retry.
        if (!appliedIds.has(id)) {
          saveProposal({
            proposal,
            id,
            changes,
            meta,
          })
        }
      }

      await withWriter({
        titanId,
        fn: ({ writer }) => {
          const decision = titanEvent({
            state: writer.state,
            meta: eventMeta({ meta }),
            cardId: TITAN_CARD,
            change: {
              type: 'titan.dispatch-resolved',
              data: {
                token,
                action: action === 'confirm' ? 'confirmed' : 'dismissed',
              },
            },
          })

          if ('event' in decision) {
            writer.append({ event: decision.event })
          }
        },
      })

      return {
        proposal: token,
        state: action === 'confirm' ? 'confirmed' : 'dismissed',
      }
    },
  })
}

export const TITAN_ACTOR = 'titan'
// Othrys itself, such as when it merges under a project's automatic merge rule.
export const OTHRYS_ACTOR = 'othrys'

// The Titan page and an unlabelled CLI are usually the owner; workers Othrys runs write as `worker:<task>`.
const OWNER_ACTORS = [
  'web',
  'cli',
]

export const ownerActor = ({ actor }: { actor?: string }) => !actor || OWNER_ACTORS.includes(actor)

export const agentActor = ({ actor }: { actor: string }) => /^(othrys$|hook:|session:|worker:)/.test(actor)

export const reportActor = ({ actor }: { actor: string }) => actor !== 'othrys' && agentActor({ actor })

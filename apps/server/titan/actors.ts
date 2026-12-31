export const TITAN_ACTOR = 'titan'
export const OTHRYS_ACTOR = 'othrys'

export const PAGE_ACTOR = 'web'

export const OWNER_ACTORS = [
  PAGE_ACTOR,
  'cli',
]

export const localAgentName = ({ actor }: { actor?: string }) =>
  /^agent:([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})$/.exec(actor ?? '')?.[1]

export const ownerActor = ({ actor }: { actor?: string }) =>
  !actor || OWNER_ACTORS.includes(actor) || localAgentName({ actor }) !== undefined

const NAMED_ACTORS: Record<string, string> = {
  [TITAN_ACTOR]: 'Titan',
  [OTHRYS_ACTOR]: 'Othrys',
}

// KEEP: older logs name the owner by the word itself.
export const ownerWrote = ({ actor }: { actor: string }) => actor === 'owner' || ownerActor({ actor })

export const chatRole = ({ actor }: { actor: string }) =>
  ownerWrote({ actor }) ? 'You' : NAMED_ACTORS[actor] ?? actor

export const agentActor = ({ actor }: { actor: string }) => /^(othrys$|hook:|session:|worker:)/.test(actor)

export const reportActor = ({ actor }: { actor: string }) => actor !== 'othrys' && agentActor({ actor })

export const triesAtOnce = ({ actor }: { actor?: string }) => actor === TITAN_ACTOR
  || ownerActor({ actor }) && localAgentName({ actor }) === undefined

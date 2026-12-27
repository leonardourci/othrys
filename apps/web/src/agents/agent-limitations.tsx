import type { DiscoveredAgent } from '#agents/discovery.ts'

export function AgentLimitations({ agent }: { agent?: DiscoveredAgent }) {
  const text = agent?.limitations.map(item => item.text).join(' ')

  return text ? <p className="basis-full text-meta text-muted">{text}</p> : null
}

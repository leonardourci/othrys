import type { Card } from '#tasks/model.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import type { Command } from '#web-connection/connection.ts'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { TooltipPanel, TooltipSection } from '#web-shared/ui/tooltip.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { Usage } from '#web-accounts/usage.tsx'
import { useUsageRefresh } from '#web-accounts/usage-ring.tsx'
import { cardLaunchLevel, LevelBars } from '#web-accounts/level-bars.tsx'

export function AgentDetails({
  card,
  command,
}: {
  card: Card
  command: Command
}) {
  const { effective } = useTitanDispatch({ command })
  const reading = useUsageRefresh({
    card,
    command,
  })
  const agent = card.agent

  if (!agent) {
    return null
  }

  const settings = Object.entries(card.settings ?? {})
    .filter(([key]) => key !== 'model')
  const details: [string, string | undefined][] = [
    [
      'Agent type',
      agent.agentType,
    ],
    [
      'Account',
      agent.account ? accountLabel({
        name: agent.account,
        account: effective?.accounts[agent.account],
      }) : undefined,
    ],
    [
      'Host',
      agent.host === 'othrys' ? 'Othrys' : undefined,
    ],
    [
      'Folder',
      agent.cwd ?? card.folder,
    ],
    [
      'Session',
      agent.sessionId,
    ],
    [
      'Agent id',
      agent.agentId,
    ],
    ...Object.entries(card.terminal ?? {}),
  ]

  const level = cardLaunchLevel({ card })

  return (
    <TooltipPanel>
      {level && (
        <span className="agent-level flex items-center gap-1.5 px-3.25 pt-3 text-meta">
          <LevelBars level={level} inheritColor />
          <b className="font-bold">{level}</b>
          <span className="opacity-76">level</span>
        </span>
      )}
      <Usage usage={card.usage} {...reading} />
      <Disclosure title="Session details" className="usage-session-details px-3.25 pb-3.25">
        <TooltipSection>
          {settings.map(([
            key,
            value,
          ]) => <span key={key}>{settingLabel({ key })}: {value}</span>)}
        </TooltipSection>
        <TooltipSection>
          {details.filter((entry): entry is [string, string] => Boolean(entry[1]))
            .map(([
              key,
              value,
            ]) => <span key={key}>{settingLabel({ key })}: {value}</span>)}
        </TooltipSection>
      </Disclosure>
    </TooltipPanel>
  )
}

function settingLabel({ key }: { key: string }): string {
  const words = key.replace(
    /([a-z])([A-Z])/g,
    '$1 $2',
  )

  return words.charAt(0).toUpperCase() + words.slice(1)
}

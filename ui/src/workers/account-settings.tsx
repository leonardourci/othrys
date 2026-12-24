import type { Account, Harness } from '#workers/dispatch-config.ts'
import { ACCOUNT_LABEL_MAX, accountRegistration, LINE_BREAK } from '#workers/account-choice.ts'
import type { Command } from '#web-app/connection.ts'
import { DISPATCH_CHANGED, showingAfter, useDispatchDocument, useTitanDispatch } from './heads-dispatch.ts'

export const FOLDER_EXAMPLES: Record<Harness, string> = {
  claude: '~/.claude-work',
  codex: '~/.codex-work',
  pi: '~/.pi/agent',
  agent: '~/.othrys/agents',
}

export const accountLabelProblem = ({ label }: { label: string }) =>
  !label || label.length > ACCOUNT_LABEL_MAX || LINE_BREAK.test(label)
    ? `Use a display name of 1 to ${ACCOUNT_LABEL_MAX} characters on one line.` : undefined

export async function writeAccount({
  command,
  resource,
  revision,
  effective,
  key,
  account,
}: {
  command: Command
  resource: ReturnType<typeof useDispatchDocument>['resource']
  revision: number
  effective: ReturnType<typeof useTitanDispatch>['effective']
  key: string
  account: Account
}) {
  const patch = effective ? accountRegistration({
    effective,
    name: key,
    account,
  }) : { accounts: { [key]: account } }
  await resource.write({
    command: showingAfter({ command }),
    name: 'rule',
    args: [
      'apply',
      '--json',
      JSON.stringify({
        version: 1,
        expected: { revision },
        patch,
      }),
      '--event-id',
      crypto.randomUUID(),
    ],
    patch,
    targets: [`account:${key}`],
  })
  window.dispatchEvent(new Event(DISPATCH_CHANGED))
}

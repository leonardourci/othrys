import { SettingsBox } from '#web-shared/ui/settings-box.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { useModelName } from '#web-accounts/model-names.ts'
import type { TitanState } from '#store/model.ts'
import type { Command } from '#web-connection/connection.ts'

export function AgentKinds({ command }: {
  state: TitanState
  command: Command
  notify({ text }: { text: string }): void
}) {
  const {
    effective,
    error,
  } = useTitanDispatch({ command })
  const nameModel = useModelName()

  return (
    <SettingsBox aria-label="Agents">
      <h2>Agents</h2>
      <p className="muted">Your explicit agent choice wins. Otherwise Titan picks a rule and quota ranks its Claude and Codex candidates. Ask Titan to change rules or accounts. Each change is recorded in chat.</p>
      {error && <p role="alert">{error}</p>}
      {!effective && !error && <p className="muted">Loading heads dispatch…</p>}
      {effective && (
        <>
          <h3>Rules</h3>
          {Object.entries({
            default: {
              when: 'Tasks without a named rule',
              candidates: effective.dispatch.default ?? [],
            },
            ...effective.dispatch.rules,
          }).map(([
            key,
            rule,
          ]) => (
            <div key={key} role="group" aria-label={`Rule ${key}`}>
              <strong>{key}</strong><p>{rule.when}</p>
              <ol>{rule.candidates.map((
                candidate,
                index,
              ) => <li key={index}>{candidate.harness} · {nameModel({ model: candidate.model })}{candidate.effort ? ` · ${candidate.effort}` : ''}</li>)}
              </ol>
            </div>
          ))}
          <h3>Accounts</h3>
          <p>Main account: {effective.dispatch.main ?? 'not configured'}</p>
          {Object.entries(effective.accounts).map(([
            key,
            account,
          ]) => (
            <p key={key}>
              <strong>{key}</strong> · {account.provider} · <code>{account.folder}</code>
            </p>
          ))}
          {!Object.keys(effective.accounts).length && <p className="muted">No accounts configured. Add an account in the dispatch settings.</p>}
        </>
      )}
    </SettingsBox>
  )
}

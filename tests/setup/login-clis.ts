import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'

export const loginClis = () => {
  const bin = mkdtempSync(join(
    tmpdir(),
    'login-clis-',
  ))
  const script = ({
    name,
    body,
  }: {
    name: string
    body: string
  }) => writeFileSync(
    join(
      bin,
      name,
    ),
    `#!/bin/sh\n${body}\n`,
    { mode: 0o755 },
  )
  script({
    name: 'claude',
    body: 'if [ -f "$CLAUDE_CONFIG_DIR/signed-out" ]; then echo \'{"loggedIn":false}\'; exit 1; fi\necho \'{"loggedIn":true}\'',
  })
  script({
    name: 'codex',
    body: 'if [ -f "$CODEX_HOME/cli-broken" ]; then echo "panic" >&2; exit 2; fi\nif [ -f "$CODEX_HOME/signed-out" ]; then echo "Not logged in"; exit 1; fi\necho "Logged in"',
  })
  script({
    name: 'pi',
    body: 'echo "$*" >> "$PI_CODING_AGENT_DIR/pi-runs"\nfor arg in "$@"; do [ "$last" = --provider ] && provider="$arg"; last="$arg"; done\nif [ -f "$PI_CODING_AGENT_DIR/ready" ] || [ -f "$PI_CODING_AGENT_DIR/ready-$provider" ]; then exit 0; fi\nexit 1',
  })
  vi.stubEnv(
    'PATH',
    `${bin}:${process.env.PATH}`,
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(
      bin,
      {
        recursive: true,
        force: true,
      },
    )
  })

  return bin
}

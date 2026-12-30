import { inform } from '#cli/command-notices.ts'
import type { Meta } from '#cli/command-meta.ts'
import { workerIdentity } from './worker-identity.ts'

export function requireStopAuthority({ meta }: { meta: Meta }): void {
  if (workerIdentity({ actor: meta.actor })) {
    inform({
      audience: 'agent',
      reason: 'Agent requested a stop or immediate delivery',
      clear: 'othrys send --task <task> --about <kind> --text "<message>"',
    })
  }
}

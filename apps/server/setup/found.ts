import { addShellPath } from '#app/shell-path.ts'
import { installedAgents } from '#accounts/agents-here.ts'
import { templateAccounts, type Harness } from '#accounts/dispatch-config.ts'
import { readFirstSignIns } from '#accounts/first-agents.ts'
import { signInFor } from '#accounts/login-command.ts'
import { PROVIDERS } from '#agents/providers.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { FolderEntry } from '#projects/folders.ts'
import { knownProjects } from '#projects/known-projects.ts'
import { shortHome } from '#store/paths.ts'

const INSTALL: Partial<Record<Harness, string>> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
}

export interface FoundAgent {
  harness: Harness
  name: string
  state: 'ready' | 'signed-out' | 'missing'
  // The command that gets it ready.
  command?: string
}

export interface Found {
  agents: FoundAgent[]
  projects: (FolderEntry & { shown: string })[]
}

async function foundAgents(): Promise<FoundAgent[]> {
  if (!installedAgents().length) {
    await addShellPath().catch((error: unknown) => log({
      level: 'warn',
      operation: 'setup.shell-path',
      error,
    }))
  }

  const signedOut = await readFirstSignIns()
  const installed = installedAgents()

  return Object.values(templateAccounts().accounts).map(account => {
    const harness = account.provider
    const agent = {
      harness,
      name: PROVIDERS[harness].name,
    }

    if (!installed.includes(harness)) {
      return {
        ...agent,
        state: 'missing',
        command: INSTALL[harness],
      }
    }

    return signedOut.includes(harness) ? {
      ...agent,
      state: 'signed-out',
      command: signInFor({ account }),
    } : {
      ...agent,
      state: 'ready',
    }
  })
}

// What this computer already has for a first day: its agents, their sign-ins and the projects the person works in.
export async function foundHere(): Promise<Found> {
  const [
    agents,
    projects,
  ] = await Promise.all([
    foundAgents(),
    knownProjects(),
  ])

  return {
    agents,
    projects: projects.map(project => ({
      ...project,
      shown: shortHome({ path: project.path }),
    })),
  }
}

// GitHub ends a job that ran out of its own time as cancelled too; only this note on it tells the two apart.
const TIME_LIMIT_NOTE = 'exceeded the maximum execution time'

interface WorkflowRun {
  databaseId?: number
  workflow?: { databaseId?: number }
}

interface CheckNode {
  databaseId?: number
  conclusion?: string | null
  annotations?: { nodes?: ({ message?: string } | null)[] } | null
  checkSuite?: { workflowRun?: WorkflowRun | null } | null
}

export interface CheckedCommit {
  checkSuites?: { nodes?: ({ workflowRun?: WorkflowRun | null } | null)[] } | null
  statusCheckRollup?: { contexts?: { nodes?: (CheckNode | null)[] } } | null
}

export interface CancelledChecks {
  stopped: number
  replaced: number
  run?: {
    id: number
    lastCheck: number
  }
}

const RUN = 'workflowRun{databaseId workflow{databaseId}}'
export const CANCELLED_CHECKS_FIELDS = {
  commit: `checkSuites(last:100){nodes{${RUN}}}`,
  contexts: `nodes{... on CheckRun{databaseId conclusion checkSuite{${RUN}} annotations(first:10){nodes{message}}}}`,
}

const ranOutOfTime = ({ check }: { check: CheckNode }) =>
  check.annotations?.nodes?.some(note => note?.message?.includes(TIME_LIMIT_NOTE)) === true

// Checks somebody or a newer push stopped, apart from those whose workflow has a newer run on the same commit.
export function cancelledChecks({ commit }: { commit?: CheckedCommit }): CancelledChecks {
  const newestRun = new Map<number, number>()

  for (const suite of commit?.checkSuites?.nodes ?? []) {
    const id = suite?.workflowRun?.databaseId
    const workflow = suite?.workflowRun?.workflow?.databaseId

    if (id !== undefined && workflow !== undefined) {
      newestRun.set(
        workflow,
        Math.max(
          id,
          newestRun.get(workflow) ?? 0,
        ),
      )
    }
  }

  const found: CancelledChecks = {
    stopped: 0,
    replaced: 0,
  }

  for (const check of commit?.statusCheckRollup?.contexts?.nodes ?? []) {
    if (check?.conclusion !== 'CANCELLED' || ranOutOfTime({ check })) {
      continue
    }

    const id = check.checkSuite?.workflowRun?.databaseId
    const workflow = check.checkSuite?.workflowRun?.workflow?.databaseId
    const newest = workflow === undefined ? undefined : newestRun.get(workflow)

    if (id !== undefined && newest !== undefined && newest > id) {
      found.replaced += 1
      continue
    }

    found.stopped += 1

    if (id !== undefined) {
      found.run = {
        id,
        lastCheck: Math.max(
          check.databaseId ?? 0,
          found.run?.id === id ? found.run.lastCheck : 0,
        ),
      }
    }
  }

  return found
}

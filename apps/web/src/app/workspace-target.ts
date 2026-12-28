const WORKSPACE_TARGET = 'othrys:workspace-target'

export interface WorkspaceTarget {
  titan: string
  id?: string
  path?: string
  discuss?: boolean
  chat?: boolean
  addProject?: boolean
}

export async function openWorkspaceTarget({
  navigate,
  target,
}: {
  navigate({ url }: { url: string }): Promise<void>
  target: WorkspaceTarget
}) {
  await navigate({ url: `/titan/${encodeURIComponent(target.titan)}/` })
  window.dispatchEvent(new CustomEvent(
    WORKSPACE_TARGET,
    { detail: target },
  ))
}

export function onWorkspaceTarget({
  receive,
}: {
  receive({ target }: { target: WorkspaceTarget }): void
}) {
  const listener = (event: Event) => {
    const { detail: target } = event as CustomEvent<WorkspaceTarget>
    receive({ target })
  }

  window.addEventListener(
    WORKSPACE_TARGET,
    listener,
  )

  return () => window.removeEventListener(
    WORKSPACE_TARGET,
    listener,
  )
}

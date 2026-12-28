const WORKSPACE_TARGET = 'othrys:workspace-target'

export interface WorkspaceTarget {
  titan: string
  id?: string
  path?: string
  discuss?: boolean
  chat?: boolean
  addProject?: boolean
}

interface WorkspaceRequest {
  target: WorkspaceTarget
  opened?: Promise<boolean>
}

export async function openWorkspaceTarget({
  navigate,
  target,
}: {
  navigate({ url }: { url: string }): Promise<void>
  target: WorkspaceTarget
}) {
  await navigate({ url: `/titan/${encodeURIComponent(target.titan)}/` })
  const request: WorkspaceRequest = { target }
  window.dispatchEvent(new CustomEvent(
    WORKSPACE_TARGET,
    { detail: request },
  ))

  return await request.opened ?? false
}

export function onWorkspaceTarget({
  receive,
}: {
  receive({ target }: { target: WorkspaceTarget }): boolean | Promise<boolean> | undefined
}) {
  const listener = (event: Event) => {
    const { detail: request } = event as CustomEvent<WorkspaceRequest>
    const opened = receive({ target: request.target })

    if (opened !== undefined) {
      request.opened = Promise.resolve(opened)
    }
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

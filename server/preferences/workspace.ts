import { TitanError } from '#store/errors.ts'

export interface WorkspaceLayout {
  collapsed: boolean
  chatCollapsed: boolean
  foldedProjects: string[]
  projectOrder: string[]
}

export const DEFAULT_WORKSPACE: WorkspaceLayout = {
  collapsed: false,
  chatCollapsed: false,
  foldedProjects: [],
  projectOrder: [],
}
export const DEFAULT_OPEN_CARD_HEIGHT = 520
export const OPEN_CARD_MIN_WIDTH = 560
export const OPEN_CARD_MIN_HEIGHT = 440

export function workspaceLayout({ input }: { input?: Partial<WorkspaceLayout> }): WorkspaceLayout {
  return {
    collapsed: input?.collapsed ?? false,
    chatCollapsed: input?.chatCollapsed ?? false,
    foldedProjects: [...(input?.foldedProjects ?? [])],
    projectOrder: [...(input?.projectOrder ?? [])],
  }
}

export function patchWorkspace({
  current,
  input,
}: {
  current: WorkspaceLayout
  input: unknown
}): WorkspaceLayout {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TitanError({
      message: 'workspace must be an object',
      code: 'VALIDATION_ERROR',
    })
  }

  const next = workspaceLayout({ input: current })

  for (const [
    key,
    value,
  ] of Object.entries(input)) {
    if (key === 'collapsed' || key === 'chatCollapsed') {
      if (typeof value !== 'boolean') {
        throw new TitanError({
          message: `${key} must be boolean`,
          code: 'VALIDATION_ERROR',
        })
      }

      next[key] = value
    } else if (key === 'foldedProjects') {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.entries(value).some(([
          id,
          folded,
        ]) => !id || typeof folded !== 'boolean')) {
        throw new TitanError({
          message: 'foldedProjects must be booleans by project id',
          code: 'VALIDATION_ERROR',
        })
      }

      const folded = new Set(next.foldedProjects)

      for (const [
        id,
        closed,
      ] of Object.entries(value)) {
        if (closed) {
          folded.add(id)
        } else {
          folded.delete(id)
        }
      }

      next.foldedProjects = [...folded]
    } else if (key === 'projectOrder') {
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item)) {
        throw new TitanError({
          message: `${key} must be project ids`,
          code: 'VALIDATION_ERROR',
        })
      }

      next[key] = [...new Set(value as string[])]
    } else {
      throw new TitanError({
        message: `Unknown workspace setting: ${key}`,
        code: 'VALIDATION_ERROR',
      })
    }
  }

  return next
}

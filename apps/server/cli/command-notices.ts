import { AsyncLocalStorage } from 'node:async_hooks'

export interface CommandNotice {
  task?: string
  reason: string
  clear: string
}

type NoticeAudience = 'agent' | 'owner'

interface CollectedNotice {
  notice: CommandNotice
  audience: NoticeAudience
}

type NoticeScope = {
  active: boolean
  notices: CollectedNotice[]
}

let current: AsyncLocalStorage<NoticeScope> | undefined

function sameNotice({
  left,
  right,
}: {
  left: CommandNotice
  right: CommandNotice
}): boolean {
  return left.task === right.task && left.reason === right.reason && left.clear === right.clear
}

export function inform({
  task,
  reason,
  clear,
  audience = 'owner',
}: CommandNotice & { audience?: NoticeAudience }): void {
  const notice: CommandNotice = {
    reason,
    clear,
  }

  if (task !== undefined) {
    notice.task = task
  }

  const scope = current?.getStore()

  const duplicate = scope?.notices.some(saved => saved.audience === audience && sameNotice({
    left: saved.notice,
    right: notice,
  }))

  if (scope?.active && !duplicate) {
    scope.notices.push({
      notice,
      audience,
    })
  }
}

export function collectingNotices(): boolean {
  return current?.getStore()?.active === true
}

export function commandNotices({
  task,
  audience,
}: {
  task?: string
  audience?: NoticeAudience
} = {}): CommandNotice[] {
  const scope = current?.getStore()

  if (!scope?.active) {
    return []
  }

  return scope.notices.filter(entry => (audience === undefined || entry.audience === audience)
    && (task === undefined || entry.notice.task === undefined || entry.notice.task === task))
    .map(entry => entry.notice)
}

export function withCommandNotices<T>({ run }: { run(): T }): T {
  if (current?.getStore()?.active) {
    return run()
  }

  if (!current) {
    current = new AsyncLocalStorage<NoticeScope>()
  }

  const scope = {
    active: true,
    notices: [] as CollectedNotice[],
  }

  const finish = ({ result }: { result: T }): T => {
    scope.active = false

    if (scope.notices.length && result !== null && typeof result === 'object') {
      const prior = (result as { notices?: CommandNotice[] }).notices
      const notices: CommandNotice[] = []

      for (const notice of [
        ...scope.notices.map(entry => entry.notice),
        ...(Array.isArray(prior) ? prior : []),
      ]) {
        if (!notices.some(saved => sameNotice({
          left: saved,
          right: notice,
        }))) {
          notices.push(notice)
        }
      }

      return {
        ...result,
        notices,
      }
    }

    return result
  }

  return current.run(
    scope,
    () => {
      try {
        const result = run()

        if (result instanceof Promise) {
          return result.then(result => finish({ result })).finally(() => {
            scope.active = false
          }) as T
        }

        return finish({ result })
      } catch (error) {
        scope.active = false
        throw error
      }
    },
  )
}

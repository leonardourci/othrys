const UNWRAPPED = Symbol('unwrapped children')

interface Unwrapped {
  keys: string[]
  child({ key }: { key: string }): unknown
}

export function keysWhere<Value>({
  record,
  matches,
}: {
  record: Record<string, Value>
  matches({
    key,
    value,
  }: {
    key: string
    value: Readonly<Value>
  }): boolean
}): string[] {
  const unwrapped = (record as { [UNWRAPPED]?: Unwrapped })[UNWRAPPED]

  if (!unwrapped) {
    return Object.keys(record).filter(key => matches({
      key,
      value: record[key]!,
    }))
  }

  return unwrapped.keys.filter(key => matches({
    key,
    value: unwrapped.child({ key }) as Value,
  }))
}

const shallowCopy = ({ value }: { value: object }): object =>
  Array.isArray(value) ? value.slice() : { ...value }

// Reducers write plain JSON trees. Copy a branch only when its value changes, retaining all untouched branches.
export function draft<T extends object>({
  state,
  change,
  owned = [],
}: {
  state: T
  owned?: readonly object[]
  change({ state }: { state: T }): void
}): T {
  interface Branch {
    value: object
    copy?: object
    parent?: Branch
    proxy: object
  }
  const mutable = new WeakSet(owned)
  const inserted = new WeakSet<object>()
  const branches = new WeakMap<object, Branch>()
  const proxies = new WeakMap<object, Branch>()

  const writable = ({ branch }: { branch: Branch }): object => {
    if (!branch.copy) {
      branch.copy = shallowCopy({ value: branch.value })

      if (branch.parent) {
        writable({ branch: branch.parent })
      }
    }

    return branch.copy
  }

  const wrap = ({
    value,
    parent,
  }: {
    value: object
    parent?: Branch
  }): object => {
    if (mutable.has(value) || inserted.has(value)) {
      return value
    }

    const known = branches.get(value) ?? proxies.get(value)

    if (known) {
      return known.proxy
    }

    const branch: Branch = {
      value,
      parent,
      proxy: value,
    }
    const current = () => branch.copy ?? value
    branch.proxy = new Proxy(
      value,
      {
      // eslint-disable-next-line othrys/object-params -- ProxyHandler owns these signatures.
        get(
          _target,
          key,
        ) {
          if (key === UNWRAPPED) {
            return {
              keys: Object.keys(current()),
              child: ({ key }) => {
                const child: unknown = Reflect.get(
                  current(),
                  key,
                )

                const draftedBefore = child && typeof child === 'object' ? branches.get(child)?.proxy : undefined

                return draftedBefore ?? child
              },
            } satisfies Unwrapped
          }

          const child = Reflect.get(
            current(),
            key,
          )

          return child && typeof child === 'object' ? wrap({
            value: child,
            parent: branch,
          }) : child
        },
        // eslint-disable-next-line othrys/object-params -- ProxyHandler owns these signatures.
        set(
          _target,
          key,
          next,
        ) {
          if (Reflect.has(
            current(),
            key,
          ) && Reflect.get(
            current(),
            key,
          ) === next) {
            return true
          }

          if (next && typeof next === 'object' && !branches.has(next) && !proxies.has(next)) {
            inserted.add(next)
          }

          return Reflect.set(
            writable({ branch }),
            key,
            next,
          )
        },
        // eslint-disable-next-line othrys/object-params -- ProxyHandler owns these signatures.
        deleteProperty(
          _target,
          key,
        ) {
          return !Reflect.has(
            current(),
            key,
          ) || Reflect.deleteProperty(
            writable({ branch }),
            key,
          )
        },
        // eslint-disable-next-line othrys/object-params -- ProxyHandler owns these signatures.
        has(
          _target,
          key,
        ) {
          return Reflect.has(
            current(),
            key,
          )
        },
        ownKeys() {
          return Reflect.ownKeys(current())
        },
        // eslint-disable-next-line othrys/object-params -- ProxyHandler owns these signatures.
        getOwnPropertyDescriptor(
          _target,
          key,
        ) {
          return Reflect.getOwnPropertyDescriptor(
            current(),
            key,
          )
        },
      },
    )
    branches.set(
      value,
      branch,
    )
    proxies.set(
      branch.proxy,
      branch,
    )

    return branch.proxy
  }

  // A new object can hold drafted parts at any depth, so everything below one is finished too.
  const finish = ({
    value,
    isNew = false,
  }: {
    value: unknown
    isNew?: boolean
  }): unknown => {
    if (!value || typeof value !== 'object' || mutable.has(value)) {
      return value
    }

    const branch = proxies.get(value) ?? branches.get(value)
    const unchanged = branch ? !branch.copy : !isNew && !inserted.has(value)

    if (unchanged) {
      return branch?.value ?? value
    }

    let result = branch?.copy ?? value

    for (const key of Object.keys(result)) {
      const child: unknown = Reflect.get(
        result,
        key,
      )
      const finished = finish({
        value: child,
        isNew: !branch,
      })

      if (finished === child) {
        continue
      }

      if (result === value) {
        result = shallowCopy({ value })
      }

      Reflect.set(
        result,
        key,
        finished,
      )
    }

    return result
  }

  const proxy = wrap({ value: state }) as T
  change({ state: proxy })

  return finish({ value: proxy }) as T
}

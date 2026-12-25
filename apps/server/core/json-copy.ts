export function cloneValue<T>({ value }: { value: T }): T {
  if (Array.isArray(value)) {
    return value.map(child => cloneValue({ value: child })) as T
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([
      key,
      child,
    ]) => [
      key,
      cloneValue({ value: child }),
    ])) as T
  }

  return value
}

function arrayCopy({
  previous,
  value,
}: {
  previous: unknown
  value: unknown[]
}): unknown {
  const earlier = Array.isArray(previous) ? previous : undefined
  let same = earlier?.length === value.length
  const copy = new Array<unknown>(value.length)

  for (let at = 0; at < value.length; at += 1) {
    copy[at] = jsonCopyReusing({
      previous: earlier?.[at],
      value: value[at],
    }) ?? null
    same = same && Object.is(
      earlier?.[at],
      copy[at],
    )
  }

  return same ? earlier : copy
}

function objectCopy({
  previous,
  value,
}: {
  previous: unknown
  value: object
}): unknown {
  const earlier = previous !== null && typeof previous === 'object' && !Array.isArray(previous)
    ? previous as Record<string, unknown> : undefined
  const copy: Record<string, unknown> = {}
  let same = earlier !== undefined
  let count = 0

  for (const key of Object.keys(value)) {
    const hasEarlierKey = earlier !== undefined && Object.hasOwn(
      earlier,
      key,
    )
    const part = jsonCopyReusing({
      previous: hasEarlierKey ? earlier[key] : undefined,
      value: (value as Record<string, unknown>)[key],
    })

    if (part === undefined) {
      continue
    }

    if (key === '__proto__') {
      Object.defineProperty(
        copy,
        key,
        {
          value: part,
          enumerable: true,
          writable: true,
          configurable: true,
        },
      )
    } else {
      copy[key] = part
    }

    count += 1
    same = same && hasEarlierKey && Object.is(
      earlier?.[key],
      part,
    )
  }

  return same && earlier !== undefined && Object.keys(earlier).length === count ? earlier : copy
}

export function jsonCopyReusing({
  previous,
  value,
}: {
  previous: unknown
  value: unknown
}): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return null
    }

    return value === 0 ? 0 : value
  }

  if (typeof value === 'function' || typeof value === 'symbol') {
    return undefined
  }

  if (value === null || typeof value !== 'object') {
    return value
  }

  if ('toJSON' in value && typeof value.toJSON === 'function') {
    return jsonCopyReusing({
      previous,
      value: value.toJSON(),
    })
  }

  return Array.isArray(value) ? arrayCopy({
    previous,
    value,
  }) : objectCopy({
    previous,
    value,
  })
}

const lastingCopies = new WeakMap<object, unknown>()

// Only for a value that is replaced, never changed in place: its copy is made once and then kept.
export function jsonCopyOnce({
  previous,
  value,
}: {
  previous: unknown
  value: unknown
}): unknown {
  if (value === null || typeof value !== 'object') {
    return jsonCopyReusing({
      previous,
      value,
    })
  }

  const known = lastingCopies.get(value)

  if (known !== undefined) {
    return known
  }

  const copy = jsonCopyReusing({
    previous,
    value,
  })
  lastingCopies.set(
    value,
    copy,
  )

  return copy
}

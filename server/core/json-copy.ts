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

type Earlier = Record<string, unknown> | undefined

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
    same &&= Object.is(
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
  const earlier = (previous !== null && typeof previous === 'object' && !Array.isArray(previous)
    ? previous : undefined) as Earlier
  const copy: Record<string, unknown> = {}
  let same = earlier !== undefined
  let count = 0

  for (const key of Object.keys(value)) {
    const part = jsonCopyReusing({
      previous: earlier?.[key],
      value: (value as Record<string, unknown>)[key],
    })

    if (part === undefined) {
      continue
    }

    // Assigning __proto__ would set the prototype, where JSON.parse keeps an ordinary key.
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
    same &&= Object.is(
      earlier?.[key],
      part,
    )
  }

  return same && Object.keys(earlier!).length === count ? earlier : copy
}

// What JSON.parse(JSON.stringify(value)) would give, keeping every part of an earlier copy that still says the same, so
// a diff of the two passes it by identity.
export function jsonCopyReusing({
  previous,
  value,
}: {
  previous: unknown
  value: unknown
}): unknown {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }

  if (typeof value === 'function') {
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

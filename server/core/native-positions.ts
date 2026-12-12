import { generatedSeq } from '#store/ids.ts'

export class NativePositions extends Map<string, number> {
  #newest = new Map<number, string>()
  readonly memoryOnly = new Set<string>()
  revision = 0

  constructor({ entries = [] }: { entries?: Iterable<readonly [string, number]> } = {}) {
    super()

    for (const [
      id,
      position,
    ] of entries) {
      this.set(
        id,
        position,
      )
    }
  }

  newestIdAt({ position }: { position: number }): string | undefined {
    for (let at = position; at > 0; at -= 1) {
      const id = this.#newest.get(at)

      if (id !== undefined && !this.memoryOnly.has(id)) {
        return id
      }
    }

    return undefined
  }

  // eslint-disable-next-line othrys/object-params -- Map owns this signature.
  set(
    id: string,
    position: number,
  ): this {
    const previous = super.get(id)
    super.set(
      id,
      position,
    )

    if (previous === undefined) {
      this.#newest.set(
        position,
        id,
      )
    } else if (previous !== position) {
      this.revision += 1
      this.#rescanNewest({ position: previous })
      this.#rescanNewest({ position })
    }

    return this
  }

  // eslint-disable-next-line othrys/object-params -- Map owns this signature.
  delete(id: string): boolean {
    const position = super.get(id)

    if (position === undefined) {
      return false
    }

    this.revision += 1
    super.delete(id)
    this.memoryOnly.delete(id)

    if (this.#newest.get(position) === id) {
      this.#rescanNewest({ position })
    }

    return true
  }

  clear(): void {
    this.revision += 1
    super.clear()
    this.#newest.clear()
    this.memoryOnly.clear()
  }

  #rescanNewest({ position }: { position: number }): void {
    let newest: string | undefined

    for (const [
      id,
      at,
    ] of this) {
      if (at === position) {
        newest = id
      }
    }

    if (newest === undefined) {
      this.#newest.delete(position)
    } else {
      this.#newest.set(
        position,
        newest,
      )
    }
  }
}

export function nextNativePosition({
  after,
  id,
}: {
  after: number
  id: string
}): number {
  return Math.max(
    after + 1,
    generatedSeq({ id }),
  )
}

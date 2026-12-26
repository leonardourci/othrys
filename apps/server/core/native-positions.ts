import { generatedSeq } from '#store/ids.ts'

export class NativePositions extends Map<string, number> {
  #newest = new Map<number, string>()
  #idsAtSharedPositions = new Map<number, Set<string>>()
  // KEEP: built at the first move onto a taken position, because most instances never need it.
  #ages?: Map<string, number>
  #nextAge = 0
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
      this.#ages?.set(
        id,
        this.#nextAge++,
      )
      this.#join({
        id,
        position,
        newest: true,
      })
    } else if (previous !== position) {
      this.revision += 1
      this.#leave({
        id,
        position: previous,
      })
      const holder = this.#newest.get(position)
      this.#join({
        id,
        position,
        newest: holder === undefined || this.#age({ id }) > this.#age({ id: holder }),
      })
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
    this.#leave({
      id,
      position,
    })
    super.delete(id)
    this.#ages?.delete(id)
    this.memoryOnly.delete(id)

    return true
  }

  clear(): void {
    this.revision += 1
    super.clear()
    this.#newest.clear()
    this.#idsAtSharedPositions.clear()
    this.#ages = undefined
    this.memoryOnly.clear()
  }

  #age({ id }: { id: string }): number {
    if (!this.#ages) {
      this.#nextAge = 0
      this.#ages = new Map([...this.keys()].map(known => [
        known,
        this.#nextAge++,
      ]))
    }

    return this.#ages.get(id)!
  }

  #join({
    id,
    position,
    newest,
  }: {
    id: string
    position: number
    newest: boolean
  }): void {
    const holder = this.#newest.get(position)

    if (holder !== undefined) {
      const ids = this.#idsAtSharedPositions.get(position) ?? new Set([holder])
      this.#idsAtSharedPositions.set(
        position,
        ids.add(id),
      )
    }

    if (newest) {
      this.#newest.set(
        position,
        id,
      )
    }
  }

  #leave({
    id,
    position,
  }: {
    id: string
    position: number
  }): void {
    const others = this.#idsAtSharedPositions.get(position)
    others?.delete(id)

    if (others?.size === 1) {
      this.#idsAtSharedPositions.delete(position)
    }

    if (this.#newest.get(position) !== id) {
      return
    }

    if (!others) {
      this.#newest.delete(position)

      return
    }

    const [newest] = [...others].sort((
      a,
      b,
    ) => this.#age({ id: b }) - this.#age({ id: a }))
    this.#newest.set(
      position,
      newest!,
    )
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

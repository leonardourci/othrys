import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { init, parse } from 'es-module-lexer/minimal'
import { pageResource } from './resources.ts'

export async function modulePacker({ root }: { root: string }) {
  await init()
  const imports: Record<string, string> = {}
  const pending = new Map<string, string>()

  const file = ({
    path,
    address,
  }: {
    path: string
    address: string
  }) => {
    const suffix = address.match(/[?#].*$/)?.[0] ?? ''
    const key = `othrys-packed:${createHash('sha256').update(path + suffix)
      .digest('hex')}`

    if (!pending.has(key)) {
      pending.set(
        key,
        path,
      )
    }

    return key
  }

  const rewrite = ({
    text,
    from,
  }: {
    text: string
    from: string
  }): string => {
    let packed = text
    const [references] = parse(text)

    for (const reference of references.toReversed()) {
      const address = reference.n

      if (!address || reference.d === -2) {
        continue
      }

      // Bare specifiers belong to the page's import map, never to node_modules.
      if (!address.startsWith('.') && !address.startsWith('/')) {
        continue
      }

      const path = pageResource({
        root,
        from,
        address,
      })

      if (!path) {
        continue
      }

      const key = file({
        path,
        address,
      })

      const replacement = reference.d >= 0 ? JSON.stringify(key) : key
      packed = packed.slice(
        0,
        reference.s,
      ) + replacement + packed.slice(reference.e)
    }

    return packed
  }

  const finish = () => {
    // New dependencies join the same traversal; assigning names first preserves cycles.
    for (const [
      key,
      path,
    ] of pending) {
      const text = rewrite({
        text: readFileSync(
          path,
          'utf8',
        ),
        from: path,
      })
      imports[key] = `data:text/javascript;base64,${Buffer.from(text).toString('base64')}#${key}`
    }

    return imports
  }

  return {
    rewrite,
    file,
    finish,
  }
}

import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function bundleServer({ output }: { output: string }) {
  execFileSync(
    'pnpm',
    [
      'run',
      'build',
    ],
    { stdio: 'inherit' },
  )
  const root = JSON.parse(await readFile(
    'package.json',
    'utf8',
  ))
  await mkdir(
    output,
    { recursive: true },
  )
  await cp(
    'dist',
    join(
      output,
      'dist',
    ),
    { recursive: true },
  )
  await cp(
    'skills',
    join(
      output,
      'skills',
    ),
    { recursive: true },
  )
  await cp(
    'setup',
    join(
      output,
      'setup',
    ),
    { recursive: true },
  )
  await cp(
    'package.json',
    join(
      output,
      'package.json',
    ),
  )

  const copied = new Set<string>()

  async function dependency({
    name,
    parent,
    optional = false,
  }: {
    name: string
    parent: string
    optional?: boolean
  }) {
    if (copied.has(name)) {
      return
    }

    let source: string

    try {
      source = await realpath(join(
        parent,
        name,
      ))
    } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return
      }

      throw error
    }

    copied.add(name)
    const destination = join(
      output,
      'node_modules',
      name,
    )
    await mkdir(
      dirname(destination),
      { recursive: true },
    )
    await cp(
      source,
      destination,
      {
        recursive: true,
        dereference: true,
      },
    )
    const manifest = JSON.parse(await readFile(
      join(
        source,
        'package.json',
      ),
      'utf8',
    ))
    const modules = join(
      source,
      '..',
      ...name.startsWith('@') ? ['..'] : [],
    )

    for (const child of Object.keys(manifest.dependencies ?? {})) {
      await dependency({
        name: child,
        parent: modules,
      })
    }

    for (const child of Object.keys(manifest.optionalDependencies ?? {})) {
      await dependency({
        name: child,
        parent: modules,
        optional: true,
      })
    }
  }

  for (const name of Object.keys(root.dependencies)) {
    await dependency({
      name,
      parent: 'node_modules',
    })
  }
}

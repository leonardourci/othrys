import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-canary\.(0|[1-9]\d*))?$/

export async function bundleServer({ output }: { output: string }) {
  const releaseVersion = process.env.OTHRYS_DESKTOP_VERSION

  if (releaseVersion !== undefined && !RELEASE_VERSION.test(releaseVersion)) {
    throw new Error('OTHRYS_DESKTOP_VERSION must be a release or canary version')
  }

  const prepared = process.env.OTHRYS_BUILD_DIRECTORY
  const sourceDirectory = prepared || '.'

  if (!prepared) {
    execFileSync(
      'pnpm',
      [
        'run',
        'build',
      ],
      { stdio: 'inherit' },
    )
  }

  const root = JSON.parse(await readFile(
    join(
      sourceDirectory,
      'package.json',
    ),
    'utf8',
  ))
  await mkdir(
    output,
    { recursive: true },
  )
  await cp(
    join(
      sourceDirectory,
      'dist',
    ),
    join(
      output,
      'dist',
    ),
    { recursive: true },
  )

  if (releaseVersion !== undefined) {
    const versionFile = join(
      output,
      'dist/version.json',
    )
    const version = JSON.parse(await readFile(
      versionFile,
      'utf8',
    ))
    await writeFile(
      versionFile,
      JSON.stringify({
        ...version,
        label: `v${releaseVersion}`,
      }),
    )
  }

  await cp(
    join(
      sourceDirectory,
      'skills',
    ),
    join(
      output,
      'skills',
    ),
    { recursive: true },
  )
  await cp(
    join(
      sourceDirectory,
      'package.json',
    ),
    join(
      output,
      'package.json',
    ),
  )

  const copied = new Set<string>()

  async function dependency({
    name,
    parent,
  }: {
    name: string
    parent: string
  }) {
    if (copied.has(name)) {
      return
    }

    const source = await realpath(join(
      parent,
      name,
    ))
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

    // Optional packages stay out: they carry agents' own programs, and Othrys starts the ones the person installed.
    for (const child of Object.keys(manifest.dependencies ?? {})) {
      await dependency({
        name: child,
        parent: modules,
      })
    }
  }

  for (const name of Object.keys(root.dependencies)) {
    await dependency({
      name,
      parent: join(
        sourceDirectory,
        'node_modules',
      ),
    })
  }
}

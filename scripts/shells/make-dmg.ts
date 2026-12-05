import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export function makeDmg({
  app,
  target,
  architecture,
}: {
  app: string
  target: string
  architecture: string
}) {
  const fromAppDmg = createRequire(createRequire(import.meta.url).resolve('appdmg'))
  const fromStore = createRequire(fromAppDmg.resolve('ds-store'))

  for (const module of [
    fromAppDmg.resolve('fs-xattr'),
    fromStore.resolve('macos-alias'),
  ]) {
    execFileSync(
      'npm',
      [
        'rebuild',
        '--prefix',
        dirname(module),
      ],
      { stdio: 'inherit' },
    )
  }

  const specification = `${target}.json`
  writeFileSync(
    specification,
    JSON.stringify({
      title: `Othrys — ${architecture === 'arm64' ? 'Apple Silicon' : 'Intel'}`,
      icon: resolve('shells/desktop/othrys.icns'),
      background: resolve('shells/desktop/dmg-background.png'),
      'icon-size': 96,
      window: {
        size: {
          width: 640,
          height: 420,
        },
      },
      format: 'ULFO',
      contents: [
        {
          x: 170,
          y: 235,
          type: 'file',
          path: resolve(app),
        },
        {
          x: 470,
          y: 235,
          type: 'link',
          path: '/Applications',
        },
      ],
    }),
  )

  try {
    execFileSync(
      'pnpm',
      [
        'exec',
        'appdmg',
        specification,
        target,
      ],
      { stdio: 'inherit' },
    )
  } finally {
    rmSync(
      specification,
      { force: true },
    )
  }
}

import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile, chmod, rename } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const PACKAGE_TIMEOUT_MS = 120_000

export async function packageDeb({
  directory,
  architecture,
}: {
  directory: string
  architecture: string
}) {
  if (architecture !== 'x64' && architecture !== 'arm64') {
    throw new Error('Debian packages require x64 or arm64')
  }

  const manifest = JSON.parse(await readFile(
    join(
      directory,
      'resources/app/package.json',
    ),
    'utf8',
  ))

  if (!/^\d+\.\d+\.\d+(?:-canary\.\d+)?$/.test(manifest.version)) {
    throw new Error('Debian packages require a release or canary version')
  }

  const workspace = await mkdtemp(resolve('apps/desktop/build/deb-'))
  const staging = join(
    workspace,
    'root',
  )
  const stagedArtifact = join(
    workspace,
    'Othrys.deb',
  )

  try {
    await mkdir(staging)
    const app = join(
      staging,
      'opt/othrys',
    )
    await cp(
      directory,
      app,
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    )
    await chmod(
      join(
        app,
        'chrome-sandbox',
      ),
      0o755,
    )
    await writeFile(
      join(
        app,
        'resources/app/package.json',
      ),
      JSON.stringify({
        ...manifest,
        installation: 'deb',
      }),
    )
    await mkdir(join(
      staging,
      'DEBIAN',
    ))
    await writeFile(
      join(
        staging,
        'DEBIAN/control',
      ),
      `Package: othrys-desktop
Version: ${manifest.version.replace(
  '-canary.',
  '~canary.',
)}
Architecture: ${architecture === 'x64' ? 'amd64' : 'arm64'}
Maintainer: Othrys contributors <leonardourci@users.noreply.github.com>
Section: devel
Priority: optional
Depends: libgtk-3-0, libnss3, libasound2 | libasound2t64, libgbm1, libatk-bridge2.0-0, libdrm2, libxss1, libxtst6, libx11-xcb1
Description: Othrys desktop app and bundled local server
`,
    )

    for (const name of [
      'postinst',
      'postrm',
    ]) {
      await cp(
        `scripts/desktop/debian/${name}`,
        join(
          staging,
          'DEBIAN',
          name,
        ),
      )
      await chmod(
        join(
          staging,
          'DEBIAN',
          name,
        ),
        0o755,
      )
    }

    await cp(
      'scripts/desktop/debian/othrys',
      join(
        app,
        'apparmor-profile',
      ),
    )
    const applications = join(
      staging,
      'usr/share/applications',
    )
    const icons = join(
      staging,
      'usr/share/icons/hicolor/scalable/apps',
    )
    await mkdir(
      applications,
      { recursive: true },
    )
    await mkdir(
      icons,
      { recursive: true },
    )
    await cp(
      'apps/web/public/favicon.svg',
      join(
        icons,
        'othrys.svg',
      ),
    )
    await writeFile(
      join(
        applications,
        'othrys.desktop',
      ),
      `[Desktop Entry]
Type=Application
Name=Othrys
Exec=/opt/othrys/Othrys
Icon=othrys
Categories=Development;
Terminal=false
`,
    )
    execFileSync(
      'chmod',
      [
        '-R',
        'u=rwX,go=rX',
        staging,
      ],
      { timeout: PACKAGE_TIMEOUT_MS },
    )
    const artifact = resolve(`apps/desktop/build/Othrys-linux-${architecture}.deb`)
    execFileSync(
      'dpkg-deb',
      [
        '--root-owner-group',
        '-Zzstd',
        '-z6',
        '--build',
        staging,
        stagedArtifact,
      ],
      {
        stdio: 'inherit',
        timeout: PACKAGE_TIMEOUT_MS,
      },
    )
    await rename(
      stagedArtifact,
      artifact,
    )
    console.log(artifact)

    return artifact
  } finally {
    await rm(
      workspace,
      {
        recursive: true,
        force: true,
      },
    )
  }
}

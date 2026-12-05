import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export async function archiveLinux({
  directory,
  architecture,
}: {
  directory: string
  architecture: string
}) {
  const appDir = resolve(directory)
  await writeFile(
    join(
      appDir,
      'AppRun',
    ),
    '#!/bin/sh\ncd "$(dirname "$0")"\nexec ./Othrys "$@"\n',
    { mode: 0o755 },
  )
  await writeFile(
    join(
      appDir,
      'othrys.desktop',
    ),
    `[Desktop Entry]
Type=Application
Name=Othrys
Exec=Othrys
Icon=othrys
Categories=Development;
Terminal=false
`,
  )
  await copyFile(
    'ui/public/favicon.svg',
    join(
      appDir,
      'othrys.svg',
    ),
  )
  const tools = resolve('shells/desktop/build/tools')
  await mkdir(
    tools,
    { recursive: true },
  )
  const arch = architecture === 'x64' ? 'x86_64' : 'aarch64'
  const tool = join(
    tools,
    `appimagetool-${arch}.AppImage`,
  )
  execFileSync(
    'curl',
    [
      '--fail',
      '--location',
      '--output',
      tool,
      `https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-${arch}.AppImage`,
    ],
    { stdio: 'inherit' },
  )
  execFileSync(
    'chmod',
    [
      '+x',
      tool,
    ],
  )
  const artifact = resolve(
    'shells/desktop/build',
    `Othrys-linux-${architecture}.AppImage`,
  )
  execFileSync(
    tool,
    [
      '--appimage-extract-and-run',
      appDir,
      artifact,
    ],
    {
      env: {
        ...process.env,
        ARCH: arch,
      },
      stdio: 'inherit',
    },
  )
  console.log(artifact)
}

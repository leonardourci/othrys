import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { START_PAGE } from '#desktop/profile.ts'
import { buildShellUi } from './build-ui.ts'
import { packager } from '@electron/packager'
import ts from 'typescript'
import { bundleServer } from './bundle-server.ts'
import { archiveDesktop } from './archive-desktop.ts'
import { makeDmg } from './make-dmg.ts'
import { packageDeb } from './package-deb.ts'
import { archiveLinux } from './archive-linux.ts'
import { releaseLine } from '#cli/version.ts'
import { canaryBuildNumber } from '#cli/version-name.ts'

const args = process.argv.slice(2)
const appOnly = args.includes('--app-only')
const architecture = args.find(argument => argument !== '--app-only') ?? process.arch

if ((process.platform !== 'darwin' && process.platform !== 'linux') || (architecture !== 'arm64' && architecture !== 'x64')) {
  throw new Error('Build the desktop app on an arm64 or x64 Mac or Linux machine.')
}

const output = 'apps/desktop/build/app'
await rm(
  output,
  {
    recursive: true,
    force: true,
  },
)
await buildShellUi()
await bundleServer({ output: `${output}/server` })
await mkdir(
  output,
  { recursive: true },
)
await cp(
  'apps/.build/ui',
  join(
    output,
    dirname(START_PAGE),
  ),
  { recursive: true },
)

for (const name of [
  'main',
  'install',
  'updates',
  'profile',
  'permissions',
]) {
  const source = await readFile(
    `apps/desktop/${name}.ts`,
    'utf8',
  )
  const compiled = ts.transpileModule(
    source,
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2024,
        module: ts.ModuleKind.ESNext,
        rewriteRelativeImportExtensions: true,
      },
    },
  )
  await writeFile(
    `${output}/${name}.js`,
    compiled.outputText,
  )
}

const version = JSON.parse(await readFile(
  `${output}/server/dist/version.json`,
  'utf8',
)) as {
  label: string
  commit?: string
}
const buildNumber = canaryBuildNumber({ label: version.label })
const line = buildNumber ? await releaseLine({
  root: process.cwd(),
  commit: version.commit ?? 'HEAD',
}) : undefined
await writeFile(
  `${output}/package.json`,
  JSON.stringify({
    name: 'othrys-desktop',
    productName: 'Othrys',
    version: line ? `${line.major}.${line.minor}.${line.patch}` : version.label.replace(
      /^v/,
      '',
    ),
    type: 'module',
    main: 'main.js',
  }),
)
const paths = await packager({
  dir: output,
  out: 'apps/desktop/build',
  name: 'Othrys',
  platform: process.platform,
  arch: architecture,
  icon: process.platform === 'darwin' ? 'apps/desktop/othrys.icns' : undefined,
  appBundleId: 'app.othrys.desktop',
  buildVersion: buildNumber,
  extendInfo: { NSMicrophoneUsageDescription: 'Othrys uses your microphone to transcribe voice input into your messages.' },
  asar: false,
  overwrite: true,
  prune: false,
})

for (const path of paths) {
  if (process.platform === 'linux') {
    await packageDeb({
      directory: path,
      architecture,
    })
    await archiveLinux({
      directory: path,
      architecture,
    })

    continue
  }

  const app = `${path}/Othrys.app`
  const archive = `${path}/Othrys-mac-${architecture}.zip`
  archiveDesktop({
    app,
    archive,
  })

  if (appOnly) {
    console.log(`${app}\n${archive}`)
    continue
  }

  const dmg = `${path}/Othrys-mac-${architecture}.dmg`
  await rm(
    dmg,
    { force: true },
  )
  makeDmg({
    app,
    target: dmg,
    architecture,
  })
  console.log(`${app}\n${archive}\n${dmg}`)
}

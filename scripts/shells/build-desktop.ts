import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { buildShellUi } from './build-ui.ts'
import { packager } from '@electron/packager'
import ts from 'typescript'
import { bundleServer } from './bundle-server.ts'
import { archiveDesktop } from './archive-desktop.ts'
import { archiveLinux } from './archive-linux.ts'

const architecture = process.arch

if ((process.platform !== 'darwin' && process.platform !== 'linux') || (architecture !== 'arm64' && architecture !== 'x64')) {
  throw new Error('Build the desktop app on an arm64 or x64 Mac or Linux machine.')
}

const output = 'shells/desktop/build/app'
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
  'shells/.build/ui',
  `${output}/ui`,
  { recursive: true },
)

for (const name of [
  'main',
  'install',
]) {
  const source = await readFile(
    `shells/desktop/${name}.ts`,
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

const rootPackage = JSON.parse(await readFile(
  'package.json',
  'utf8',
))
await writeFile(
  `${output}/package.json`,
  JSON.stringify({
    name: 'othrys-desktop',
    productName: 'Othrys',
    version: rootPackage.version,
    type: 'module',
    main: 'main.js',
  }),
)
const paths = await packager({
  dir: output,
  out: 'shells/desktop/build',
  name: 'Othrys',
  platform: process.platform,
  arch: architecture,
  icon: process.platform === 'darwin' ? 'shells/desktop/othrys.icns' : undefined,
  appBundleId: 'app.othrys.desktop',
  asar: false,
  overwrite: true,
  prune: false,
})

for (const path of paths) {
  if (process.platform === 'linux') {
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
  console.log(`${app}\n${archive}`)
}

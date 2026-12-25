import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { TitanError } from '#store/errors.ts'
import type { RemoteStep } from './model.ts'
import { programFor } from './program.ts'

export type InstallStep = Exclude<RemoteStep, 'share'>

const SHELL_SYSTEMS = {
  'Linux x86_64': 'linux-x64',
  'Linux aarch64': 'linux-arm64',
  'Darwin arm64': 'darwin-arm64',
  'Darwin x86_64': 'darwin-x64',
}
const WINDOWS = 'win32-x64'
const PLATFORMS = [
  ...Object.values(SHELL_SYSTEMS),
  WINDOWS,
]

// Without linger, systemd stops a user's programs once that user is signed out, as after an ssh connection.
const SHELL_STEPS = `set -eu
umask 077
folder="$HOME/.othrys-vitals"
file="$folder/new-othrys-vitals"
check() {
  found=$({ sha256sum "$file" || shasum -a 256 "$file"; } 2>/dev/null | cut -c1-64)
  [ "$found" = "$1" ] && return
  rm -f "$file"
  echo 'The checksum of othrys-vitals does not match.' >&2
  exit 1
}
start() {
  trap 'rm -f "$file"' EXIT
  chmod 700 "$file"
  if [ "$(uname)" = Linux ]; then
    export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    loginctl enable-linger >/dev/null 2>&1 || true
  fi
  "$file" install --share </dev/null
}
`

const POWERSHELL_STEPS = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$folder = Join-Path $HOME '.othrys-vitals'
$file = Join-Path $folder 'new-othrys-vitals.exe'
function Test-Copy($sum) {
  if ((Get-FileHash $file).Hash -eq $sum) { return }
  Remove-Item $file
  throw 'The checksum of othrys-vitals does not match.'
}
function Start-Copy {
  try {
    & $file install --share
    if ($LASTEXITCODE) { throw 'othrys-vitals did not start.' }
  } finally { Remove-Item $file }
}
`

export async function readProgram({ platform }: { platform: string }): Promise<Buffer> {
  const program = PLATFORMS.includes(platform) ? programFor({ platform }) : undefined

  if (!program) {
    throw new TitanError({
      message: `this build has no othrys-vitals for ${platform}`,
      code: 'NOT_FOUND',
    })
  }

  return readFile(program)
}

const sumOf = ({ program }: { program: Buffer }) => createHash('sha256').update(program)
  .digest('hex')

const inPowerShell = ({ script }: { script: string }) =>
  `powershell -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${Buffer.from(
    script,
    'utf16le',
  ).toString('base64')}`

const inShell = ({ script }: { script: string }) => `sh -c '${script.replaceAll(
  "'",
  String.raw`'\''`,
)}'`

export const platformCommand = inShell({ script: 'uname -sm' })

export const shellPlatform = ({ uname }: { uname: string }): string =>
  Object.entries(SHELL_SYSTEMS).find(([name]) => name === uname)?.[1] ?? uname

export function stepCommands({
  platform,
  program,
}: {
  platform: string
  program: Buffer
}): Record<InstallStep, string> {
  const sum = sumOf({ program })

  if (platform === WINDOWS) {
    return {
      copy: inPowerShell({
        script: `${POWERSHELL_STEPS}New-Item -ItemType Directory -Force $folder | Out-Null
$copy = [IO.File]::Create($file)
try { [Console]::OpenStandardInput().CopyTo($copy) } finally { $copy.Close() }`,
      }),
      check: inPowerShell({ script: `${POWERSHELL_STEPS}Test-Copy '${sum}'` }),
      start: inPowerShell({ script: `${POWERSHELL_STEPS}Start-Copy` }),
    }
  }

  return {
    copy: inShell({ script: `${SHELL_STEPS}mkdir -p "$folder"; cat > "$file"` }),
    check: inShell({ script: `${SHELL_STEPS}check ${sum}` }),
    start: inShell({ script: `${SHELL_STEPS}start` }),
  }
}

async function sums(): Promise<Map<string, string>> {
  const known = await Promise.all(PLATFORMS.filter(platform => programFor({ platform }))
    .map(async platform => [
      platform,
      sumOf({ program: await readProgram({ platform }) }),
    ] as const))

  return new Map(known)
}

export async function pastedScript({
  from,
  windows,
}: {
  from: string
  windows: boolean
}): Promise<string> {
  const known = await sums()

  if (windows) {
    return `${POWERSHELL_STEPS}New-Item -ItemType Directory -Force $folder | Out-Null
Invoke-WebRequest '${from}/vitals/${WINDOWS}' -OutFile $file -UseBasicParsing
Test-Copy '${known.get(WINDOWS) ?? ''}'
Start-Copy
`
  }

  const cases = Object.entries(SHELL_SYSTEMS).flatMap(([
    uname,
    platform,
  ]) => known.has(platform) ? [`    '${uname}') platform=${platform} sum=${known.get(platform)};;`] : [])

  return `${SHELL_STEPS}install_vitals() {
  case "$(uname -sm)" in
${cases.join('\n')}
    *) echo "This Othrys has no othrys-vitals for $(uname -sm)." >&2; exit 1;;
  esac
  mkdir -p "$folder"
  curl -fsS "${from}/vitals/$platform" -o "$file"
  check "$sum"
  start
}
install_vitals
`
}

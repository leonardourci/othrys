import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { onTestFinished, vi } from 'vitest'
import { editSettings } from './settings-file.ts'
import { fakeTailscale } from './tailscale.ts'
import { fakeVitals, fakeVitalsProgram } from './vitals.ts'

const TAILNET = 'tail1234.ts.net'
const STUDIO = `studio.${TAILNET}`

// Another computer of the owner on Tailscale. The stand-in for ssh runs each command here, in a home folder of its own.
export async function remoteComputer({
  port,
  name = 'homelab',
  os = 'linux',
}: {
  port: number
  name?: string
  os?: 'linux' | 'windows'
}) {
  const vitals = await fakeVitals()
  const program = fakeVitalsProgram()
  const folder = mkdtempSync(join(
    tmpdir(),
    'far-',
  ))
  const at = ({ file }: { file: string }) => join(
    folder,
    file,
  )

  const script = ({
    file,
    lines,
  }: {
    file: string
    lines: string
  }) => {
    writeFileSync(
      at({ file }),
      `#!/bin/sh\n${lines}\n`,
    )
    chmodSync(
      at({ file }),
      0o755,
    )
  }

  const linesOf = ({ file }: { file: string }) => existsSync(at({ file })) ? readFileSync(
    at({ file }),
    'utf8',
  ).trim()
    .split('\n') : []

  for (const part of [
    'home',
    'bin',
    'here',
  ]) {
    mkdirSync(at({ file: part }))
  }

  script({
    file: 'bin/loginctl',
    lines: `echo "$*" >> "${folder}/loginctl"`,
  })
  script({
    file: 'here/ssh',
    lines: `options=
while [ "$1" != -- ]; do options="$options $1"; shift; done
echo "$options $2" >> "${folder}/ssh"
while [ -f "${folder}/held" ]; do sleep 0.05; done
if [ -f "${folder}/refusal" ]; then cat "${folder}/refusal" >&2; exit 255; fi
if [ -f "${folder}/user" ]; then
  case "$options " in
  *" -l $(cat "${folder}/user") "*) ;;
  *) echo 'Permission denied (publickey).' >&2; exit 255;;
  esac
fi
HOME="${folder}/home" PATH="${folder}/bin:$PATH" exec sh -c "$3"`,
  })
  editSettings({
    change: ({ document }) => {
      document.global.allowedHosts = [STUDIO]
    },
  })
  fakeTailscale({
    status: {
      BackendState: 'Running',
      Self: {
        DNSName: `${STUDIO}.`,
        UserID: 1,
      },
      Peer: {
        a: {
          DNSName: `${name}.${TAILNET}.`,
          OS: os,
          Online: true,
          UserID: 1,
        },
      },
    },
    serve: {
      TCP: { 443: { HTTPS: true } },
      Web: { [`${STUDIO}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
    },
  })
  vi.stubEnv(
    'PATH',
    `${at({ file: 'here' })}:${process.env.PATH}`,
  )
  const realFetch = fetch

  // eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
  const reroutedFetch: typeof fetch = (
    input,
    init,
  ) => {
    const url = String(input)
    const answersThere = url.startsWith(`http://${name}.${TAILNET}:4748`) && program.installed() !== undefined

    if (url.includes(`${name}.${TAILNET}`) && !answersThere) {
      return Promise.reject(new TypeError('fetch failed'))
    }

    return realFetch(
      url.replace(
        `http://${name}.${TAILNET}:4748`,
        vitals.address,
      ),
      init,
    )
  }

  vi.stubGlobal(
    'fetch',
    reroutedFetch,
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
    rmSync(
      folder,
      {
        recursive: true,
        force: true,
      },
    )
  })

  return {
    address: `https://${name}.${TAILNET}:4748`,
    program,
    sshCalls: () => linesOf({ file: 'ssh' }),
    lingers: () => linesOf({ file: 'loginctl' }),
    leftCopy: () => existsSync(at({ file: 'home/.othrys-vitals/new-othrys-vitals' })),
    refuseSsh: ({ why }: { why: string }) => writeFileSync(
      at({ file: 'refusal' }),
      why,
    ),
    letInOnly: ({ user }: { user: string }) => writeFileSync(
      at({ file: 'user' }),
      user,
    ),
    holdSsh: () => {
      writeFileSync(
        at({ file: 'held' }),
        '',
      )

      return () => rmSync(at({ file: 'held' }))
    },
    damageCopies: () => script({
      file: 'bin/cat',
      lines: '/bin/cat "$@"; echo damaged',
    }),
    paste: ({ line }: { line: string }) => promisify(execFile)(
      'sh',
      [
        '-c',
        line.replace(
          `https://${STUDIO}`,
          `http://127.0.0.1:${port}`,
        ),
      ],
      {
        env: {
          HOME: at({ file: 'home' }),
          PATH: `${at({ file: 'bin' })}:${process.env.PATH}`,
        },
      },
    ),
  }
}

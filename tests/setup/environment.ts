import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll } from 'vitest'
import { keepFiles } from './keep.ts'

// Commands a test must never reach for real; each fails loudly instead.
const GUARDED = [
  'claude',
  'codex',
  'pi',
  'gh',
  'gh-axi',
  'paseo',
  'firstmate',
  'herdr',
  'tmux',
  'tailscale',
  'othrys',
  'quota-axi',
  'launchctl',
  'systemctl',
  'brew',
]
const CHILD_HEAP_MB = 1024
const WARN_BEFORE_HOOK_TIMEOUT_MS = 45_000
const KEEP = /^(VITEST|__VITEST|CI$|TERM$|FORCE_COLOR$|NO_COLOR$|OTHRYS_KEEP_TEST_FILES$)/

// Short paths leave room for the Unix socket names Othrys makes inside its home.
const root = realpathSync(mkdtempSync('/tmp/pt-'))
const guards = join(
  root,
  'guards',
)
mkdirSync(guards)

for (const command of GUARDED) {
  writeFileSync(
    join(
      guards,
      command,
    ),
    `#!/bin/sh\necho "a test reached the real ${command}" >&2\nexit 79\n`,
    { mode: 0o755 },
  )
}

const realHomeBrowserCache = process.platform === 'darwin'
  ? join(
    homedir(),
    'Library/Caches',
  )
  : process.env.XDG_CACHE_HOME || join(
    homedir(),
    '.cache',
  )
const installedBrowserCache = join(
  realHomeBrowserCache,
  'ms-playwright',
)
const configuredBrowserCache = process.env.PLAYWRIGHT_BROWSERS_PATH
let playwrightBrowsers = installedBrowserCache

if (configuredBrowserCache === '0') {
  playwrightBrowsers = configuredBrowserCache
} else if (configuredBrowserCache) {
  playwrightBrowsers = resolve(
    process.env.INIT_CWD || process.cwd(),
    configuredBrowserCache,
  )
}

const installedPnpm = process.env.PATH?.split(':').map(folder => resolve(
  folder,
  'pnpm',
))
  .find(existsSync)

for (const key of Object.keys(process.env)) {
  if (!KEEP.test(key)) {
    delete process.env[key]
  }
}

Object.assign(
  process.env,
  {
    PATH: `${guards}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: join(
      root,
      'home',
    ),
    TMPDIR: join(
      root,
      'tmp',
    ),
    OTHRYS_HOME: join(
      root,
      'othrys',
    ),
    CLAUDE_CONFIG_DIR: join(
      root,
      'claude',
    ),
    CODEX_HOME: join(
      root,
      'codex',
    ),
    PI_CODING_AGENT_DIR: join(
      root,
      'pi',
    ),
    OTHRYS_GH_AXI: 'false',
    OTHRYS_GH: join(
      import.meta.dirname,
      'fixtures/gh.mjs',
    ),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(
      root,
      'gitconfig',
    ),
    LANG: 'en_US.UTF-8',
    PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsers,
    NODE_OPTIONS: `--max-old-space-size=${CHILD_HEAP_MB}`,
  },
)

if (installedPnpm) {
  process.env.OTHRYS_TEST_PNPM = installedPnpm
}

for (const key of [
  'HOME',
  'TMPDIR',
  'OTHRYS_HOME',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'PI_CODING_AGENT_DIR',
]) {
  mkdirSync(
    process.env[key]!,
    { recursive: true },
  )
}

writeFileSync(
  join(
    process.env.PI_CODING_AGENT_DIR!,
    'auth.json',
  ),
  '{}',
)

const removeRoot = () => rmSync(
  root,
  {
    recursive: true,
    force: true,
  },
)

afterAll(async () => {
  const {
    closeNativeHomes,
    openNativeHomePaths,
  } = await import('#core/native-home.ts')
  const stuck = setTimeout(
    () => console.error(`closeNativeHomes still waiting on ${openNativeHomePaths().join(', ')}; active: ${process.getActiveResourcesInfo().join(' ')}`),
    WARN_BEFORE_HOOK_TIMEOUT_MS,
  )

  try {
    await closeNativeHomes()
  } finally {
    clearTimeout(stuck)
  }

  keepFiles({ from: root })
  removeRoot()
  // The server's exit handler flushes its log into the home after this hook, so a listener added later removes it again.
  process.once(
    'exit',
    removeRoot,
  )
})

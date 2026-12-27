import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { browserCommand } from '#app/server-browser.ts'
import { TitanError } from '#store/errors.ts'
import { guard, WRITE, parse, integer, meta, type Options, type Output } from '#cli/cli-support.ts'
import { recordExitCode } from '#cli/request-context.ts'
import { setupCheckOutput } from './check.ts'
import { foundHere } from './found.ts'
import { runAgentAction } from './agent-run.ts'
import { connectAgent } from '#agents/connect.ts'
import { readHomeServer } from '#app/server-state.ts'
import { fixRemote, remoteState } from './tailscale.ts'
import { requireSetupHome } from './home.ts'
import { setupSkills } from './skills.ts'
import { installOrUpdateQuotaTool } from '#accounts/usage.service.ts'
import { OTHRYS_LAUNCHER, setupService, stableNode } from './service.ts'
import { installShim, serverStarted } from './desktop.ts'
import { findProgram } from '#app/find-program.ts'
import { hookLogins, HOOK_HARNESSES, setupHooks, type HookHarness, type HookLogin } from './hooks.ts'
import { defaultLogin } from '#accounts/dispatch-config.ts'

async function startAtLogin({ port }: { port?: number }): Promise<Output> {
  const userHome = homedir()
  const commands = join(
    userHome,
    '.local/bin',
  )
  let searchPath = process.env.PATH ?? ''
  const hasCommand = findProgram({ command: 'othrys' }) !== undefined

  if (!hasCommand) {
    installShim({
      node: stableNode({
        node: process.execPath,
        searchPath,
      }),
      cli: OTHRYS_LAUNCHER,
      userHome,
    })
    searchPath = [
      searchPath,
      commands,
    ].filter(Boolean).join(delimiter)
  }

  const installed = setupService({
    port,
    searchPath,
  })
  const server = await serverStarted()

  return {
    url: `http://127.0.0.1:${server.port}/`,
    ...installed,
  }
}

export const setup = guard({
  handler: async ({ args }) => {
    const options: Options = {
      ...WRITE,
      harness: { type: 'string' },
      account: { type: 'string' },
      remove: { type: 'boolean' },
      preview: { type: 'boolean' },
      fix: { type: 'boolean' },
      'allow-custom-home': { type: 'boolean' },
      port: { type: 'string' },
    }
    const {
      values,
      positionals,
      titanId,
    } = parse({
      args,
      options,
      positionals: 3,
    })

    if (positionals[0] === 'remote') {
      const server = await readHomeServer()

      if (!server) {
        throw new TitanError({
          code: 'NOT_FOUND',
          message: 'Othrys is not running, so there is no remote address to check',
        })
      }

      if (!values.fix) {
        return remoteState({ port: server.port })
      }

      const fixed = await fixRemote({
        port: server.port,
        titanId,
        meta: meta({ values }),
      })

      if (fixed.problem) {
        recordExitCode({ code: 1 })
      }

      return fixed
    }

    if (positionals[0] === 'check') {
      return setupCheckOutput({ titanId })
    }

    if (positionals[0] === 'found') {
      return { ...await foundHere() }
    }

    if (positionals[0] === 'agent') {
      if (positionals[2] === 'connect') {
        if (values.account !== undefined) {
          throw new TitanError({
            code: 'VALIDATION_ERROR',
            message: '--account selects an install or sign-in action; Connect finds or creates its own account',
          })
        }

        await connectAgent({
          id: positionals[1] ?? '',
          meta: meta({ values }),
        })
      } else {
        await runAgentAction({
          id: positionals[1] ?? '',
          type: positionals[2] ?? '',
          account: values.account as string | undefined,
        })
      }

      return { ...await foundHere() }
    }

    if (positionals[0] === 'quota-axi') {
      await installOrUpdateQuotaTool()

      return { ready: 'quota-axi' }
    }

    if (browserCommand.getStore()) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: 'The page can only check setup and install or update quota-axi. Run other setup changes from a terminal.',
      })
    }

    if (positionals[0] === undefined || [
      'hooks',
      'skills',
    ].includes(positionals[0] ?? '')) {
      requireSetupHome({ allowCustomHome: !!values['allow-custom-home'] })
    }

    if (positionals[0] === 'skills') {
      return setupSkills({
        remove: !!values.remove,
        preview: !!values.preview,
      })
    }

    if (positionals[0] === undefined) {
      if (args.some(a => /^--titan(?:=|$)/.test(a))) {
        throw new TitanError({
          message: 'setup runs every Titan; it takes no --titan',
          code: 'VALIDATION_ERROR',
        })
      }

      const port = integer({
        value: values.port,
        flag: '--port',
      })

      if (values.remove || values.preview) {
        return setupService({
          port,
          remove: !!values.remove,
          preview: !!values.preview,
        })
      }

      return startAtLogin({ port })
    }

    if (positionals[0] !== 'hooks') {
      throw new TitanError({
        message: `unknown setup target: ${positionals[0] ?? '(none)'}`,
        code: 'VALIDATION_ERROR',
        help: ['Run `othrys setup`, `othrys setup check`, `othrys setup found`, `othrys setup remote`, `othrys setup skills`, `othrys setup hooks` or `othrys setup quota-axi`'],
      })
    }

    const harness = values.harness as string | undefined

    if (harness !== undefined && !(HOOK_HARNESSES as readonly string[]).includes(harness)) {
      throw new TitanError({
        message: harness === 'pi' ? 'Pi reports through its own session and takes no hooks' : `unknown harness: ${harness}`,
        code: 'VALIDATION_ERROR',
        help: [`Use one of ${HOOK_HARNESSES.join(', ')}`],
      })
    }

    const logins = hookLogins().filter(login => harness === undefined || login.harness === harness)
    const targets: HookLogin[] = harness !== undefined && logins.length === 0 ? [
      {
        harness: harness as HookHarness,
        folder: defaultLogin({ provider: harness as HookHarness }),
      },
    ] : logins

    if (targets.length === 0) {
      throw new TitanError({
        message: 'no Claude Code or Codex config folder found',
        code: 'NOT_FOUND',
        help: ['Run `othrys setup hooks --harness claude|codex`'],
      })
    }

    const remove = Boolean(values.remove)
    const preview = Boolean(values.preview)
    const hooks = targets.map(login => setupHooks({
      ...login,
      opts: {
        remove,
        preview,
      },
    }))
    const out: Output = { hooks }

    if (preview) {
      out.preview = 'nothing written; rerun without --preview to apply'
    }

    const help: string[] = []

    if (!remove && !preview && targets.some(login => login.harness === 'codex')) {
      help.push('Codex asks you to review and trust new hooks: run `/hooks` in Codex')
    }

    help.push(remove ? 'Run `othrys setup hooks` to install them again' : 'New sessions appear on the Titan; run `othrys` to see it')
    out.help = help

    return out
  },
})

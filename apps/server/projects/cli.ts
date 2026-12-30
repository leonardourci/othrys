import { childRepositories, attachProjectGroup, projectGroupCommand } from './group-cli.ts'
import { checkProjectsRevision, keepProject } from './ownership.ts'
import { lockFileInstall } from './install.ts'
import { attachProject, detachProject, githubLinks, projectEntry, recordProjectChanges } from './settings.ts'
import type { Meta } from '#cli/command-meta.ts'
import { readSettingsFile, updateSettingsFile } from '#settings/file.ts'
import { requestCwd } from '#cli/request-context.ts'
import { CLONE_TIMEOUT_MS } from './limits.ts'
import { runFile } from '#app/run-process.ts'
import { isAbsolute, resolve } from 'node:path'
import { commit, guard, meta, parse, required, WRITE, type Output } from '#cli/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan } from '#store/store.ts'
import { findProject, projectFolder, projectName, projectRows } from './read.ts'
import { parseLanding, parseMerger } from '#tasks/delivery/rule.ts'

async function projectCommand({ args }: { args: string[] }): Promise<Output> {
  if (args[0] === 'group') {
    return projectGroupCommand({ args })
  }

  const {
    values,
    positionals,
    titanId,
  } = parse({
    args,
    options: {
      ...WRITE,
      clone: { type: 'string' },
      into: { type: 'string' },
      'command-name': { type: 'string' },
      command: { type: 'string' },
      'brings-own-folder': { type: 'string' },
      copy: { type: 'string' },
      install: { type: 'string' },
      landing: { type: 'string' },
      merge: { type: 'string' },
    },
    positionals: 2,
  })
  const [
    action,
    ref,
  ] = positionals
  const m = meta({ values })
  const current = loadTitan({ titanId }).state

  const settings = values['command-name'] !== undefined || values.command !== undefined || values['brings-own-folder'] !== undefined
  const landing = values.landing === undefined
    ? undefined
    : parseLanding({ value: String(values.landing) })
  const merge = values.merge === undefined
    ? undefined
    : parseMerger({ value: String(values.merge) })
  const rules = landing !== undefined || merge !== undefined

  if (rules && action !== 'set' && action !== 'add') {
    throw new TitanError({
      message: 'Landing rules need project add <path> or project set <name|path>',
      code: 'VALIDATION_ERROR',
    })
  }

  if ((settings || values.copy !== undefined || values.install !== undefined) && action !== 'set') {
    throw new TitanError({
      message: 'Command settings need project set <name|path>',
      code: 'VALIDATION_ERROR',
    })
  }

  if (action === 'keep') {
    return keepProject({
      titanId,
      ref: required({
        value: ref,
        what: 'repository path',
      }),
      meta: m,
    })
  }

  if (action === 'show') {
    const project = findProject({
      state: current,
      ref: required({
        value: ref,
        what: 'project name or path',
      }),
    })
    const shownState = loadTitan({ titanId }).state
    const shownProject = findProject({
      state: shownState,
      ref: project.name,
    })
    const attachment = projectRows({
      state: shownState,
      projects: [shownProject],
    })[0]

    return {
      project: shownProject.name,
      attachment,
      install: readSettingsFile().document.projects[shownProject.name]?.install ?? 'none: installs what the lock file asks for',
      lockFileInstall: shownProject.path && lockFileInstall({ folder: shownProject.path }),
    }
  }

  if (action === 'list' && !ref && !values.clone && !values.into) {
    const listedState = loadTitan({ titanId }).state
    const projects = projectRows({ state: listedState })

    const listed: Output = {
      titanId,
      revision: listedState.projectsRevision ?? 0,
      projects: projects.length ? projects : 'none: no projects attached',
    }

    if (projects.length === 0) {
      listed.help = ['Attach a project to this Titan in the UI']
    }

    return listed
  }

  if (action !== 'add' && action !== 'remove' && action !== 'set') {
    throw new TitanError({
      message: 'Use project add <path>, project add --clone <url> --into <folder>, project list, project show <name|path>, project keep <path>, project set <name|path> or project remove <name|path>',
      code: 'VALIDATION_ERROR',
    })
  }

  if ((values.clone && (action !== 'add' || ref || !values.into)) || (values.into && !values.clone)) {
    throw new TitanError({
      message: 'Use project add --clone <url> --into <folder>; the destination is required',
      code: 'VALIDATION_ERROR',
    })
  }

  if (m.id && Object.hasOwn(
    current.eventIds,
    m.id,
  )) {
    return await commit({
      titanId,
      meta: m,
      intent: {
        type: 'titan.project',
        card: '$projects',
      },
      decide: () => ({ skipped: 'duplicate' }),
    })
  }

  if (action === 'set') {
    const project = findProject({
      state: current,
      ref: required({
        value: ref,
        what: 'project',
      }),
    })

    const commands = values.copy !== undefined || values.install !== undefined

    if (values.clone || values.into || (!settings && !rules && !commands)) {
      throw new TitanError({
        message: 'Use project set <name|path> --command-name <name> --command <shell> [--brings-own-folder true|false], --copy <shell>, --install <shell> or --landing pr|branch --merge owner|titan',
        code: 'VALIDATION_ERROR',
      })
    }

    if (values['brings-own-folder'] !== undefined && ![
      'true',
      'false',
    ].includes(String(values['brings-own-folder']))) {
      throw new TitanError({
        message: '--brings-own-folder must be true or false',
        code: 'VALIDATION_ERROR',
      })
    }

    checkProjectsRevision({
      state: current,
      meta: m,
    })

    return await projectReceipt({
      titanId,
      name: project.name,
      meta: m,
      saved: updateSettingsFile({
        meta: m,
        ifRevision: m.ifRevision,
        update: ({ document }) => {
          const before = document.projects[project.name]

          if (!before) {
            throw new TitanError({
              message: 'project not found',
              code: 'NOT_FOUND',
            })
          }

          const command = String(values.command ?? before.startCommand?.command ?? '').trim()
          const commandName = String(values['command-name'] ?? before.startCommand?.name ?? '').trim()

          if (command && !commandName) {
            throw new TitanError({
              message: 'Give the project command a name with --command-name',
              code: 'VALIDATION_ERROR',
            })
          }

          const after = { ...before }

          if (landing !== undefined) {
            after.landing = landing
          }

          if (merge !== undefined) {
            after.merge = merge
          }

          if (values.copy !== undefined) {
            const copy = String(values.copy).trim()
            delete after.copy

            if (copy) {
              after.copy = copy
            }
          }

          if (values.install !== undefined) {
            const install = String(values.install).trim()
            delete after.install

            if (install) {
              after.install = install
            }
          }

          if (settings) {
            delete after.startCommand

            if (command) {
              after.startCommand = {
                name: commandName,
                command,
                bringsOwnFolder: values['brings-own-folder'] === undefined ? before.startCommand?.bringsOwnFolder ?? false : values['brings-own-folder'] === 'true',
              }
            }
          }

          document.projects[project.name] = after

          return document
        },
      }),
    })
  }

  if (m.actor === 'web' && action === 'add' && !isAbsolute(String(values.into ?? ref ?? ''))) {
    throw new TitanError({
      message: 'Enter an absolute laptop folder path',
      code: 'VALIDATION_ERROR',
    })
  }

  if (action === 'remove') {
    const { name } = findProject({
      state: current,
      ref: required({
        value: ref,
        what: 'project name or path',
      }),
    })
    checkProjectsRevision({
      state: current,
      meta: m,
    })

    return await projectReceipt({
      titanId,
      name,
      meta: m,
      saved: updateSettingsFile({
        meta: m,
        ifRevision: m.ifRevision,
        update: ({ document }) => detachProject({
          document,
          titanIds: [titanId],
          name,
        }),
      }),
    })
  }

  let path: string

  if (values.clone) {
    const destination = resolve(
      requestCwd(),
      required({
        value: values.into as string | undefined,
        what: '--into <folder>',
      }),
    )

    try {
      await runFile({
        command: 'git',
        args: [
          'clone',
          '--',
          String(values.clone),
          destination,
        ],
        options: {
          timeout: CLONE_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
          },
        },
      })
    } catch {
      throw new TitanError({
        message: `git clone failed into ${destination}; check the URL, access and destination before retrying`,
        code: 'CLONE_FAILED',
      })
    }

    path = projectFolder({ path: destination })
  } else {
    path = projectFolder({
      path: required({
        value: ref,
        what: 'project path',
      }),
    })
  }

  if (action === 'add') {
    const repositories = childRepositories({ path })

    if (repositories.length) {
      return attachProjectGroup({
        titanId,
        paths: repositories,
        landing,
        merge,
        name: projectName({ path }),
        groupId: path,
        meta: m,
        attach: true,
      })
    }
  }

  checkProjectsRevision({
    state: current,
    meta: m,
  })
  const github = await githubLinks({ path })
  const saved = updateSettingsFile({
    meta: m,
    ifRevision: m.ifRevision,
    update: ({ document }) => attachProject({
      document,
      titanId,
      path,
      change: {
        ...landing === undefined ? {} : { landing },
        ...merge === undefined ? {} : { merge },
        ...github.length && !projectEntry({
          document,
          path,
        })?.[1].github ? { github } : {},
      },
    }),
  })

  return await projectReceipt({
    titanId,
    name: projectEntry({
      document: saved.after,
      path,
    })![0],
    meta: m,
    saved,
  })
}

async function projectReceipt({
  titanId,
  name,
  meta: change,
  saved,
}: {
  titanId: string
  name: string
  meta: Meta
  saved: ReturnType<typeof updateSettingsFile>
}): Promise<Output> {
  await recordProjectChanges({
    ...saved,
    meta: change,
  })
  const { state } = loadTitan({ titanId })
  const shown = state.projects?.find(p => p.name === name)

  return {
    event: saved.changed.length ? 'saved' : 'none: unchanged',
    project: shown ?? 'none: detached from this Titan',
    revision: state.projectsRevision,
  }
}

export const project = guard({ handler: projectCommand })

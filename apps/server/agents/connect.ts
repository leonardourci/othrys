import { homedir } from 'node:os'
import { join } from 'node:path'
import { findProgram } from '#app/find-program.ts'
import { accountsChanged } from '#accounts/usage.service.ts'
import type { Meta } from '#cli/command-meta.ts'
import { readSettingsFile, updateSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome, privateDir } from '#store/storage.ts'
import { openAcp } from './acp-connection.ts'
import { AGENT_CATALOG, catalogAccount } from './catalog.ts'

const connecting = new Map<string, Promise<void>>()

async function connect({
  id,
  meta,
}: {
  id: string
  meta: Meta
}): Promise<void> {
  const definition = AGENT_CATALOG.find(agent => agent.id === id && agent.transport === 'acp')

  if (!definition) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `No ACP connection is known for ${id}`,
      help: ['Run `othrys agents` to see the available connections'],
    })
  }

  if (catalogAccount({
    definition,
    agents: readSettingsFile().document.global.agents,
  })) {
    return
  }

  if (!findProgram({ command: definition.command })) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${definition.label} is not installed on this computer`,
      help: [`Run \`othrys setup agent ${id} install\` first`],
    })
  }

  try {
    const probe = await openAcp({
      cwd: homedir(),
      env: process.env,
      command: definition.launch,
      update() {},
    })
    await probe.close()
  } catch (error) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: `${definition.label} could not connect over ACP v1: ${error instanceof Error ? error.message : String(error)}`,
    })
  }

  updateSettingsFile({
    meta,
    ifRevision: meta.ifRevision,
    update: ({ document }) => {
      const agents = document.global.agents

      if (catalogAccount({
        definition,
        agents,
      })) {
        return document
      }

      let name = definition.id

      for (let number = 2; Object.hasOwn(
        agents,
        name,
      ); number++) {
        name = `${definition.id}-${number}`
      }

      privateDir({
        dir: join(
          othrysHome(),
          'agents',
          name,
        ),
        durable: true,
      })
      agents[name] = {
        label: definition.label,
        transport: 'acp',
        command: [...definition.launch],
        models: ['default'],
      }

      return document
    },
  })
  accountsChanged()
}

export function connectAgent({
  id,
  meta,
}: {
  id: string
  meta: Meta
}): Promise<void> {
  const current = connecting.get(id)

  if (current) {
    return current
  }

  const started = connect({
    id,
    meta,
  }).finally(() => connecting.delete(id))
  connecting.set(
    id,
    started,
  )

  return started
}

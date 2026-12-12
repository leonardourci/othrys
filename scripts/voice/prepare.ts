import { appendFile, mkdir } from 'node:fs/promises'
import { readBuildVersion, runningVersion, writeBuildVersion } from '#cli/version.ts'
import { findCanaryArtifacts } from '#upgrade/artifacts.ts'
import { VOICE_CANARY_WORKFLOW, voiceCanaryArtifactName } from '#voice/asset-source.ts'

const [
  operation,
  directory = 'voice-server/target/othrys-build',
] = process.argv.slice(2)

if (operation === 'prepare') {
  if (!runningVersion.commit || !runningVersion.voiceProgram) {
    throw new Error('The exact voice build inputs are unavailable')
  }

  await mkdir(
    directory,
    { recursive: true },
  )
  writeBuildVersion({
    out: directory,
    version: runningVersion,
  })
} else if (operation === 'reuse') {
  const version = readBuildVersion({ out: directory })

  if (!version?.commit || !version.voiceProgram) {
    throw new Error('Prepare the voice build record first')
  }

  const name = voiceCanaryArtifactName({
    fingerprint: version.voiceProgram,
    platform: process.platform,
    architecture: process.arch,
  })
  const source = await findCanaryArtifacts({
    names: [
      name,
      `${name}-manifest`,
    ],
    workflow: VOICE_CANARY_WORKFLOW,
  })
  const available = typeof source !== 'string'

  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `available=${available}\nfingerprint=${version.voiceProgram}\n`,
    )
  }

  console.log(available ? 'Reusing the existing voice program build.' : 'These voice inputs need a program build.')
} else {
  throw new Error('Usage: prepare.ts <prepare|reuse> [record directory]')
}

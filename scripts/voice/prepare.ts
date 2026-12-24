import { appendFile, mkdir } from 'node:fs/promises'
import { readBuildVersion, runningVersion, writeBuildVersion } from '#cli/version.ts'
import { findCanaryArtifacts } from '#upgrade/artifacts.ts'
import { VOICE_CANARY_WORKFLOW, VOICE_TARGETS, voiceCanaryArtifactName } from '#voice/asset-source.ts'

const RUNNERS: Record<string, string> = {
  'darwin-arm64': 'macos-15',
  'darwin-x64': 'macos-15-intel',
  'linux-x64': 'ubuntu-24.04',
  'linux-arm64': 'ubuntu-24.04-arm',
  'win32-x64': 'windows-2025',
}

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
} else if (operation === 'missing' || operation === 'reuse') {
  const version = readBuildVersion({ out: directory })
  const fingerprint = version?.voiceProgram

  if (!version?.commit || !fingerprint) {
    throw new Error('Prepare the voice build record first')
  }

  const isAvailable = async ({
    platform,
    architecture,
  }: {
    platform: string
    architecture: string
  }) => {
    const name = voiceCanaryArtifactName({
      fingerprint,
      platform,
      architecture,
    })
    const source = await findCanaryArtifacts({
      names: [
        name,
        `${name}-manifest`,
      ],
      workflow: VOICE_CANARY_WORKFLOW,
    })

    return typeof source !== 'string'
  }

  const report = async ({ outputs }: { outputs: string }) => {
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(
        process.env.GITHUB_OUTPUT,
        outputs,
      )
    }
  }

  if (operation === 'missing') {
    const available = await Promise.all(VOICE_TARGETS.map(isAvailable))
    const runners = VOICE_TARGETS
      .filter((
        _target,
        index,
      ) => !available[index])
      .map(({
        platform,
        architecture,
      }) => RUNNERS[`${platform}-${architecture}`])
    await report({ outputs: `fingerprint=${fingerprint}\nrunners=${JSON.stringify(runners)}\n` })
    console.log(runners.length ? `These voice programs need a build: ${runners.join(', ')}` : 'Every voice program for these inputs exists.')
  } else {
    const available = await isAvailable({
      platform: process.platform,
      architecture: process.arch,
    })
    await report({ outputs: `available=${available}\n` })
    console.log(available ? 'Reusing the existing voice program build.' : 'These voice inputs need a program build.')
  }
} else {
  throw new Error('Usage: prepare.ts <prepare|missing|reuse> [record directory]')
}

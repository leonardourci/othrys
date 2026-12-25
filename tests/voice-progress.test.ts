// Runs for: apps/server/cli/version-name.ts, apps/server/programs, apps/server/voice, apps/voice-server, apps/web/src/voice, scripts/voice-server
import { expect, test } from 'vitest'
import { downloadProgress, type VoiceStatus } from '../apps/web/src/voice/voice-api.ts'

const model = {
  id: 'm',
  name: 'Model',
  filename: 'm.bin',
  bytes: 200,
  installed: false,
}

const status = ({
  installed,
  programBytes,
  modelBytes,
}: {
  installed: boolean
  programBytes: number
  modelBytes: number
}): VoiceStatus => ({
  phase: 'downloading',
  server: {
    installed,
    available: true,
    phase: installed ? 'ready' : 'downloading',
    bytes: 100,
    downloadedBytes: programBytes,
  },
  model,
  models: [model],
  downloadedBytes: modelBytes,
  totalBytes: 200,
})

test(
  'combined progress keeps the program bytes once the program is installed and the model downloads',
  () => {
    const program = downloadProgress({
      status: status({
        installed: false,
        programBytes: 60,
        modelBytes: 0,
      }),
      withProgram: true,
    })
    const model = downloadProgress({
      status: status({
        installed: true,
        programBytes: 100,
        modelBytes: 20,
      }),
      withProgram: true,
    })

    expect(program).toEqual({
      downloaded: 60,
      total: 300,
    })
    expect(model).toEqual({
      downloaded: 120,
      total: 300,
    })
  },
)

test(
  'a program that was already installed adds nothing to the progress',
  () => {
    expect(downloadProgress({
      status: status({
        installed: true,
        programBytes: 100,
        modelBytes: 50,
      }),
      withProgram: false,
    })).toEqual({
      downloaded: 50,
      total: 200,
    })
  },
)

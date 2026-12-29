import { useCallback, useEffect, useRef, useState } from 'react'
import { useCovered } from '#web-shared/covered.tsx'
import { log } from '#web-app/log.ts'
import { connectionKind } from '#web-app/page-timing.ts'
import { useScreenAwake } from './screen-awake.ts'
import { TranscriptionError, download, failure, holdModel, transcribe, voiceStatus, type ModelHold } from './transcribe.ts'
import type { VoiceStatus } from '#voice/model.ts'
import { markUnfinished } from '#web-shared/unfinished.ts'

export type VoicePhase =
  | 'idle' | 'opening' | 'recording' | 'paused' | 'transcribing'
  | 'downloading' | 'denied' | 'no-microphone' | 'unavailable' | 'model-missing' | 'failed'

const VOICE_ERRORS = [
  'denied',
  'no-microphone',
  'unavailable',
  'failed',
] as const
const VOICE_BUSY = [
  'opening',
  'downloading',
  'transcribing',
] as const
const SMALLEST_CLIP_WITH_SOUND_BYTES = 200
const VOICE_UNFINISHED: readonly VoicePhase[] = [
  'opening',
  'recording',
  'paused',
  'transcribing',
]

export const isVoiceError = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_ERRORS as readonly string[]).includes(phase)

export const isVoiceBusy = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_BUSY as readonly string[]).includes(phase)

export const isCapturing = ({ phase }: { phase: VoicePhase }) => phase === 'recording' || phase === 'paused'

export const showsRecorder = ({ phase }: { phase: VoicePhase }) => phase === 'opening' || isCapturing({ phase })

export const canRetry = ({ phase }: { phase: VoicePhase }) => phase === 'unavailable' || phase === 'failed'

const microphoneFailure = ({ error }: { error: unknown }): VoicePhase =>
  error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    ? 'denied'
    : 'no-microphone'

const activeVoiceInputs = new Set<object>()
const DOWNLOAD_POLL_MS = 1000
const DOWNLOAD_STALL_MS = 60_000

const closeMicrophone = ({ stream }: { stream: MediaStream }) =>
  stream.getTracks().forEach(track => track.stop())

const MICROPHONE_WITHOUT_ECHO_CANCELLATION = { audio: { echoCancellation: false } }

let devicesListed = false

const listDevicesToStartAudio = () => {
  if (devicesListed || !navigator.mediaDevices) {
    return
  }

  devicesListed = true
  navigator.mediaDevices.enumerateDevices().catch(() => undefined)
}

async function startRecording(): Promise<MediaRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia(MICROPHONE_WITHOUT_ECHO_CANCELLATION)

  try {
    const recorder = new MediaRecorder(stream)
    recorder.start()

    return recorder
  } catch (error) {
    closeMicrophone({ stream })

    throw error
  }
}

export type VoiceSurface = 'message' | 'comment' | 'selection'

const logDictation = ({
  surface,
  name,
  since,
  status,
}: {
  surface: VoiceSurface
  name: 'open' | 'text'
  since: number
  status?: VoicePhase
}) => log({
  operation: 'page.dictation',
  surface,
  name,
  status,
  connection: connectionKind(),
  ms: performance.now() - since,
})

export function useVoiceInput<Saved>({
  surface,
  save,
  deliver,
  notify,
}: {
  surface: VoiceSurface
  save(): Saved
  deliver({
    text,
    saved,
  }: {
    text: string
    saved: Saved
  }): void
  notify({ text }: { text: string }): void
}) {
  const [
    phase,
    setPhase,
  ] = useState<VoicePhase>('idle')
  useScreenAwake({ active: isCapturing({ phase }) || phase === 'transcribing' })
  const phaseRef = useRef<VoicePhase>('idle')
  const [owner] = useState(() => ({}))
  const attempt = useRef(0)
  const closed = useRef(false)
  const recording = useRef<MediaRecorder | null>(null)
  const model = useRef<ModelHold | null>(null)
  const [
    unanswered,
    setUnanswered,
  ] = useState(false)
  const [
    offer,
    setOffer,
  ] = useState<VoiceStatus | null>(null)
  const [
    progress,
    setProgress,
  ] = useState<{
    downloaded: number
    total: number
  } | null>(null)
  const kept = useRef<{
    audio: Blob
    saved: Saved
  } | null>(null)
  const latest = useRef({
    save,
    deliver,
    notify,
  })
  latest.current = {
    save,
    deliver,
    notify,
  }

  const move = useCallback(
    ({ to }: { to: VoicePhase }) => {
      phaseRef.current = to
      setPhase(to)

      if (closed.current || to === 'idle' || isVoiceError({ phase: to })) {
        activeVoiceInputs.delete(owner)
      } else {
        activeVoiceInputs.add(owner)
      }

      markUnfinished({
        owner,
        finished: kept.current === null && !VOICE_UNFINISHED.includes(to),
      })
    },
    [owner],
  )

  const letGo = useCallback(
    ({ discard }: { discard: boolean }) => {
      model.current?.release({ discard })
      model.current = null
      setUnanswered(false)
    },
    [],
  )

  const release = useCallback(
    () => {
      if (recording.current) {
        closeMicrophone(recording.current)
      }

      recording.current = null
    },
    [],
  )

  const transcribeClip = useCallback(
    async ({
      audio,
      saved,
      id,
    }: {
      audio: Blob
      saved: Saved
      id: number
    }) => {
      kept.current = {
        audio,
        saved,
      }
      move({ to: 'transcribing' })
      const since = performance.now()

      try {
        const text = await transcribe({ audio })

        if (id !== attempt.current) {
          return
        }

        logDictation({
          surface,
          name: 'text',
          since,
        })
        kept.current = null
        move({ to: 'idle' })

        if (text.trim()) {
          latest.current.deliver({
            text,
            saved,
          })
        }
      } catch (error) {
        if (id !== attempt.current) {
          return
        }

        if (closed.current) {
          kept.current = null
          move({ to: 'idle' })
          latest.current.notify({ text: 'Couldn’t transcribe the recording you closed.' })

          return
        }

        const reason = failure({ error })

        if (reason === 'model-missing') {
          const status = await voiceStatus().catch(() => null)

          if (status && id === attempt.current) {
            setOffer(status)
          }
        }

        if (id === attempt.current) {
          move({ to: reason })
        }
      }
    },
    [
      move,
      surface,
    ],
  )

  const stop = useCallback(
    () => {
      if (isCapturing({ phase: phaseRef.current })) {
        letGo({ discard: false })
        move({ to: 'transcribing' })
        recording.current?.stop()
      }
    },
    [
      letGo,
      move,
    ],
  )

  const discard = useCallback(
    () => {
      attempt.current += 1
      kept.current = null
      letGo({ discard: true })
      setOffer(null)
      setProgress(null)

      if (recording.current && recording.current.state !== 'inactive') {
        recording.current.stop()
      }

      release()
      move({ to: 'idle' })
    },
    [
      letGo,
      move,
      release,
    ],
  )

  const keepModel = useCallback(
    () => {
      setUnanswered(false)
      model.current = holdModel({
        answered: ({ warm }) => {
          setUnanswered(false)

          if (warm.phase !== 'missing') {
            return
          }

          if (phaseRef.current === 'opening') {
            discard()
            move({ to: warm.status.capabilities?.download === false ? 'unavailable' : 'model-missing' })
          } else {
            stop()
          }

          setOffer(warm.status)
        },
        unanswered: () => setUnanswered(true),
      })
    },
    [
      discard,
      move,
      stop,
    ],
  )

  const start = useCallback(
    async () => {
      if (phaseRef.current !== 'idle' || activeVoiceInputs.size > 0) {
        return
      }

      attempt.current += 1
      const id = attempt.current
      const since = performance.now()
      const starting = startRecording()
      const saved = latest.current.save()
      move({ to: 'opening' })
      keepModel()
      let recorder: MediaRecorder

      try {
        recorder = await starting
      } catch (error) {
        if (id === attempt.current) {
          const problem = microphoneFailure({ error })
          logDictation({
            surface,
            name: 'open',
            since,
            status: problem,
          })
          letGo({ discard: true })
          move({ to: problem })
        }

        return
      }

      if (id !== attempt.current) {
        closeMicrophone(recorder)

        return
      }

      const chunks: Blob[] = []
      recording.current = recorder
      recorder.ondataavailable = ({ data }) => chunks.push(data)

      recorder.onerror = () => {
        if (id === attempt.current) {
          discard()
          move({ to: 'failed' })
        }
      }

      recorder.onstop = () => {
        if (id !== attempt.current) {
          return
        }

        const audio = new Blob(
          chunks,
          { type: recorder.mimeType },
        )

        if (audio.size < SMALLEST_CLIP_WITH_SOUND_BYTES) {
          discard()

          return
        }

        release()
        letGo({ discard: false })
        void transcribeClip({
          audio,
          saved,
          id,
        })
      }

      logDictation({
        surface,
        name: 'open',
        since,
      })
      move({ to: 'recording' })
    },
    [
      discard,
      keepModel,
      letGo,
      move,
      release,
      surface,
      transcribeClip,
    ],
  )

  const pause = useCallback(
    () => {
      if (phaseRef.current === 'recording' && recording.current?.state === 'recording') {
        recording.current.pause()
        letGo({ discard: false })
        move({ to: 'paused' })
      }
    },
    [
      letGo,
      move,
    ],
  )

  const resume = useCallback(
    () => {
      if (phaseRef.current === 'paused' && recording.current?.state === 'paused') {
        recording.current.resume()
        move({ to: 'recording' })
        keepModel()
      }
    },
    [
      keepModel,
      move,
    ],
  )

  const downloadModel = useCallback(
    async () => {
      if (phaseRef.current !== 'model-missing') {
        return
      }

      attempt.current += 1
      const id = attempt.current
      move({ to: 'downloading' })

      try {
        await download()

        let furthest = -1
        let progressedAt = Date.now()

        for (;;) {
          const status = await voiceStatus()

          if (id !== attempt.current) {
            return
          }

          if (status.phase === 'error') {
            throw new Error(status.error)
          }

          if (status.model.installed) {
            break
          }

          if (status.downloadedBytes > furthest) {
            furthest = status.downloadedBytes
            progressedAt = Date.now()
          } else if (Date.now() - progressedAt > DOWNLOAD_STALL_MS) {
            throw new TranscriptionError({
              failure: 'unavailable',
              message: 'The model download stopped making progress.',
            })
          }

          setProgress({
            downloaded: status.downloadedBytes,
            total: status.totalBytes,
          })
          await new Promise(resolve => setTimeout(
            resolve,
            DOWNLOAD_POLL_MS,
          ))
        }
      } catch (error) {
        if (id === attempt.current) {
          move({ to: failure({ error }) })
        }

        return
      }

      setOffer(null)
      setProgress(null)
      const clip = kept.current

      if (clip) {
        void transcribeClip({
          ...clip,
          id,
        })
      } else {
        move({ to: 'idle' })
      }
    },
    [
      move,
      transcribeClip,
    ],
  )

  const retry = useCallback(
    () => {
      const clip = kept.current

      if (clip && activeVoiceInputs.size === 0 && canRetry({ phase: phaseRef.current })) {
        attempt.current += 1
        void transcribeClip({
          ...clip,
          id: attempt.current,
        })
      }
    },
    [transcribeClip],
  )

  const toggle = useCallback(
    () => {
      if (isCapturing({ phase: phaseRef.current })) {
        stop()
      } else if (phaseRef.current === 'idle') {
        void start()
      }
    },
    [
      start,
      stop,
    ],
  )

  useEffect(
    listDevicesToStartAudio,
    [],
  )

  const covered = useCovered()
  useEffect(
    () => {
      if (!covered) {
        return
      }

      if (isCapturing({ phase: phaseRef.current })) {
        stop()
      } else if (!kept.current && phaseRef.current !== 'transcribing') {
        discard()
      }
    },
    [
      covered,
      discard,
      stop,
    ],
  )
  useEffect(
    () => {
      closed.current = false

      return () => {
        closed.current = true
        activeVoiceInputs.delete(owner)

        if (isCapturing({ phase: phaseRef.current })) {
          stop()
        } else if (phaseRef.current !== 'transcribing') {
          discard()
        }
      }
    },
    [
      discard,
      owner,
      stop,
    ],
  )

  return {
    phase,
    unanswered,
    stream: recording.current?.stream,
    start,
    pause,
    resume,
    stop,
    toggle,
    discard,
    retry,
    offer,
    progress,
    retryable: kept.current !== null,
    download: downloadModel,
  }
}

export type Voice = ReturnType<typeof useVoiceInput>

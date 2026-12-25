import { useCallback, useEffect, useRef, useState } from 'react'
import { useCovered } from '#web-shared/covered.tsx'
import { TranscriptionError, download, failure, release as releaseLease, renew, transcribe, voiceStatus, warm } from './transcribe.ts'
import { downloadProgress, isUsable, type VoiceStatus } from './voice-api.ts'
import { markUnfinished } from '#web-shared/unfinished.ts'

export type VoicePhase =
  | 'idle' | 'opening' | 'recording' | 'paused' | 'stopping' | 'transcribing' | 'starting'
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
  'stopping',
  'transcribing',
  'starting',
] as const
const VOICE_RECORDING: readonly VoicePhase[] = [
  'opening',
  'recording',
  'paused',
  'stopping',
]

export const isVoiceError = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_ERRORS as readonly string[]).includes(phase)

export const isVoiceBusy = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_BUSY as readonly string[]).includes(phase)

export const isCapturing = ({ phase }: { phase: VoicePhase }) => phase === 'recording' || phase === 'paused'

const isFinishing = ({ phase }: { phase: VoicePhase }) =>
  phase === 'stopping' || phase === 'transcribing' || phase === 'starting'

export const canRetry = ({ phase }: { phase: VoicePhase }) => phase === 'unavailable' || phase === 'failed'

const microphoneFailure = ({ error }: { error: unknown }): VoicePhase =>
  error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    ? 'denied'
    : 'no-microphone'

const activeVoiceInputs = new Set<object>()
const LEASE_RENEWAL_MS = 20_000
const DOWNLOAD_POLL_MS = 1000
const DOWNLOAD_STALL_MS = 60_000

type Recording = {
  recorder: MediaRecorder
  stream: MediaStream
}

export function useVoiceInput<Saved>({
  save,
  deliver,
  notify,
}: {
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
  const phaseRef = useRef<VoicePhase>('idle')
  const [owner] = useState(() => ({}))
  const attempt = useRef(0)
  const closed = useRef(false)
  const resumeAttempt = useRef(0)
  const recording = useRef<Recording | null>(null)
  const lease = useRef<{
    id: string
    renewer?: ReturnType<typeof setInterval>
  } | null>(null)
  const warming = useRef(false)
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
  const offerRef = useRef<VoiceStatus | null>(null)
  offerRef.current = offer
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
        finished: kept.current === null && !VOICE_RECORDING.includes(to),
      })
    },
    [owner],
  )

  const letGo = useCallback(
    ({ discard }: { discard: boolean }) => {
      const held = lease.current
      lease.current = null

      if (held) {
        clearInterval(held.renewer)
        void releaseLease({
          lease: held.id,
          discard,
        }).catch(() => undefined)
      }
    },
    [],
  )

  const keepLease = useCallback(
    ({ id }: { id: string }) => {
      letGo({ discard: false })
      lease.current = {
        id,
        renewer: setInterval(
          () => void renew({ lease: id }).catch(() => undefined),
          LEASE_RENEWAL_MS,
        ),
      }
    },
    [letGo],
  )

  const release = useCallback(
    () => {
      recording.current?.stream.getTracks().forEach(track => track.stop())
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
      move({ to: warming.current ? 'starting' : 'transcribing' })

      try {
        const text = await transcribe({ audio })

        if (id !== attempt.current) {
          return
        }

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

          if (id === attempt.current) {
            setOffer(status)
          }
        }

        if (id === attempt.current) {
          move({ to: reason })
        }
      }
    },
    [move],
  )

  const start = useCallback(
    async () => {
      if (phaseRef.current !== 'idle' || activeVoiceInputs.size > 0) {
        return
      }

      attempt.current += 1
      const id = attempt.current
      const saved = latest.current.save()
      move({ to: 'opening' })
      let stream: MediaStream

      try {
        const warmed = await warm()

        if (id !== attempt.current) {
          void releaseLease({
            lease: warmed.lease,
            discard: true,
          }).catch(() => undefined)

          return
        }

        warming.current = warmed.phase === 'loading'

        if (warmed.phase === 'missing') {
          void releaseLease({
            lease: warmed.lease,
            discard: true,
          }).catch(() => undefined)
          setOffer(warmed.status)
          move({ to: warmed.status.server?.available === false ? 'unavailable' : 'model-missing' })

          return
        }

        keepLease({ id: warmed.lease })
      } catch (error) {
        if (id === attempt.current) {
          move({ to: failure({ error }) })
        }

        return
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch (error) {
        if (id === attempt.current) {
          letGo({ discard: true })
          move({ to: microphoneFailure({ error }) })
        }

        return
      }

      if (id !== attempt.current) {
        stream.getTracks().forEach(track => track.stop())

        return
      }

      let recorder: MediaRecorder

      try {
        recorder = new MediaRecorder(stream)
      } catch (error) {
        stream.getTracks().forEach(track => track.stop())
        letGo({ discard: true })
        move({ to: microphoneFailure({ error }) })

        return
      }

      const chunks: Blob[] = []
      recording.current = {
        recorder,
        stream,
      }
      recorder.ondataavailable = ({ data }) => chunks.push(data)

      recorder.onerror = () => {
        if (id !== attempt.current) {
          return
        }

        attempt.current += 1
        release()
        letGo({ discard: true })
        move({ to: 'failed' })
      }

      recorder.onstop = () => {
        if (id === attempt.current) {
          release()
          letGo({ discard: false })
          void transcribeClip({
            audio: new Blob(
              chunks,
              { type: recorder.mimeType },
            ),
            saved,
            id,
          })
        }
      }

      try {
        recorder.start()
      } catch (error) {
        release()
        letGo({ discard: true })
        move({ to: microphoneFailure({ error }) })

        return
      }

      move({ to: 'recording' })
    },
    [
      keepLease,
      letGo,
      move,
      release,
      transcribeClip,
    ],
  )

  const pause = useCallback(
    () => {
      const recorder = recording.current?.recorder

      if (phaseRef.current === 'recording' && recorder?.state === 'recording') {
        recorder.pause()
        resumeAttempt.current += 1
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
    async () => {
      const recorder = recording.current?.recorder

      if (phaseRef.current !== 'paused' || recorder?.state !== 'paused') {
        return
      }

      recorder.resume()
      move({ to: 'recording' })
      const id = attempt.current
      const resumeId = ++resumeAttempt.current
      const isRecording = () => phaseRef.current === 'recording'
      const warmed = await warm().catch(() => undefined)

      if (!warmed) {
        return
      }

      if (id === attempt.current && resumeId === resumeAttempt.current && isRecording()) {
        warming.current = warmed.phase === 'loading'
        keepLease({ id: warmed.lease })
      } else {
        void releaseLease({
          lease: warmed.lease,
          discard: false,
        }).catch(() => undefined)
      }
    },
    [
      keepLease,
      move,
    ],
  )

  const stop = useCallback(
    () => {
      const active = recording.current

      if (isCapturing({ phase: phaseRef.current }) && active) {
        letGo({ discard: false })
        move({ to: 'stopping' })
        active.recorder.stop()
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
      const active = recording.current

      if (active && active.recorder.state !== 'inactive') {
        active.recorder.stop()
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

  const downloadModel = useCallback(
    async () => {
      if (phaseRef.current !== 'model-missing') {
        return
      }

      attempt.current += 1
      const id = attempt.current
      const withProgram = offerRef.current?.server?.installed === false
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

          const problem = status.server?.error ?? (status.phase === 'error' ? status.error : undefined)

          if (problem) {
            throw new Error(problem)
          }

          if (isUsable({ status })) {
            break
          }

          const fetched = downloadProgress({
            status,
            withProgram,
          })

          if (fetched.downloaded > furthest) {
            furthest = fetched.downloaded
            progressedAt = Date.now()
          } else if (Date.now() - progressedAt > DOWNLOAD_STALL_MS) {
            throw new TranscriptionError({
              failure: 'unavailable',
              message: 'The model download stopped making progress.',
            })
          }

          setProgress(fetched)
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

  const covered = useCovered()
  useEffect(
    () => {
      if (!covered) {
        return
      }

      if (isCapturing({ phase: phaseRef.current })) {
        stop()
      } else if (!kept.current && phaseRef.current !== 'stopping') {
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
        } else if (!isFinishing({ phase: phaseRef.current })) {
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

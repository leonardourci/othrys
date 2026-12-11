import { useCallback, useEffect, useRef, useState } from 'react'
import { TranscriptionError, transcribe } from './transcribe.ts'

export type VoicePhase =
  | 'idle' | 'opening' | 'recording' | 'stopping' | 'transcribing' | 'starting'
  | 'denied' | 'no-microphone' | 'unavailable' | 'model-missing' | 'failed'

export const VOICE_ERRORS = [
  'denied',
  'no-microphone',
  'unavailable',
  'failed',
] as const
export const VOICE_BUSY = [
  'opening',
  'stopping',
  'transcribing',
  'starting',
] as const

export const isVoiceError = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_ERRORS as readonly string[]).includes(phase)

export const isVoiceBusy = ({ phase }: { phase: VoicePhase }) =>
  (VOICE_BUSY as readonly string[]).includes(phase)

// Retrying makes sense only when the recording is kept; a blocked or missing microphone needs the owner to act.
export const canRetry = ({ phase }: { phase: VoicePhase }) => phase === 'unavailable' || phase === 'model-missing' || phase === 'failed'

const microphoneFailure = ({ error }: { error: unknown }): VoicePhase =>
  error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    ? 'denied'
    : 'no-microphone'

const transcriptionFailure = ({ error }: { error: unknown }): VoicePhase =>
  error instanceof TranscriptionError ? error.failure : 'failed'

type Recording = {
  recorder: MediaRecorder
  stream: MediaStream
}

// Records one clip at a time and hands the transcribed text, with what `save` captured when recording began (the
// cursor), to `deliver`. Escape and `discard` drop the clip; text that returns after that is never delivered.
export function useVoiceInput<Saved>({
  save,
  deliver,
}: {
  save(): Saved
  deliver({
    text,
    saved,
  }: {
    text: string
    saved: Saved
  }): void
}) {
  const [
    phase,
    setPhase,
  ] = useState<VoicePhase>('idle')
  const phaseRef = useRef<VoicePhase>('idle')
  const attempt = useRef(0)
  const recording = useRef<Recording | null>(null)
  const kept = useRef<{
    audio: Blob
    saved: Saved
  } | null>(null)
  const latest = useRef({
    save,
    deliver,
  })
  latest.current = {
    save,
    deliver,
  }

  const move = useCallback(
    ({ to }: { to: VoicePhase }) => {
      phaseRef.current = to
      setPhase(to)
    },
    [],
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
      move({ to: 'transcribing' })

      try {
        const text = await transcribe({
          audio,
          starting: () => {
            if (id === attempt.current) {
              move({ to: 'starting' })
            }
          },
        })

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
        if (id === attempt.current) {
          move({ to: transcriptionFailure({ error }) })
        }
      }
    },
    [move],
  )

  const start = useCallback(
    async () => {
      if (phaseRef.current !== 'idle') {
        return
      }

      attempt.current += 1
      const id = attempt.current
      const saved = latest.current.save()
      // Claim the control while the browser asks for the microphone so a second press cannot start another clip.
      move({ to: 'opening' })
      let stream: MediaStream

      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch (error) {
        if (id === attempt.current) {
          move({ to: microphoneFailure({ error }) })
        }

        return
      }

      if (id !== attempt.current) {
        stream.getTracks().forEach(track => track.stop())

        return
      }

      const recorder = new MediaRecorder(stream)
      const chunks: Blob[] = []
      recording.current = {
        recorder,
        stream,
      }
      recorder.ondataavailable = ({ data }) => chunks.push(data)

      recorder.onstop = () => {
        release()

        if (id === attempt.current) {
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

      recorder.start()
      move({ to: 'recording' })
    },
    [
      move,
      release,
      transcribeClip,
    ],
  )

  const stop = useCallback(
    () => {
      const active = recording.current

      if (phaseRef.current === 'recording' && active) {
        move({ to: 'stopping' })
        active.recorder.stop()
      }
    },
    [move],
  )

  const discard = useCallback(
    () => {
      attempt.current += 1
      kept.current = null
      const active = recording.current

      if (active?.recorder.state === 'recording') {
        active.recorder.stop()
      }

      release()
      move({ to: 'idle' })
    },
    [
      move,
      release,
    ],
  )

  const retry = useCallback(
    () => {
      const clip = kept.current

      if (clip && canRetry({ phase: phaseRef.current })) {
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
      if (phaseRef.current === 'recording') {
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
    () => discard,
    [discard],
  )

  return {
    phase,
    start,
    stop,
    toggle,
    discard,
    retry,
  }
}

export type Voice = ReturnType<typeof useVoiceInput>

import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { platform } from '#web-shared/platform.ts'
import { FloatingPanel } from '#web-shared/ui/floating-panel.tsx'
import { useAnchoredPanel } from '#web-shared/ui/use-anchored-panel.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ProgressRing } from '#web-shared/ui/progress-ring.tsx'
import { Button, ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import type { VoiceStatus } from '#voice/model.ts'
import { canRetry, isVoiceBusy, isVoiceError, showsRecorder, type Voice, type VoicePhase } from './voice-input.ts'
import { VOICE_SHORTCUT_LABEL } from './voice-shortcut.ts'
import { VoiceWaveform } from './voice-waveform.tsx'

const WORKING: Partial<Record<VoicePhase, string>> = {
  opening: 'Waiting for microphone…',
  downloading: 'Downloading speech model…',
  transcribing: 'Transcribing…',
}

const RECORDING_ALONE = 'Audio service unavailable. Your recording is kept.'

const FAILURES: Partial<Record<VoicePhase, string>> = {
  'no-microphone': 'No microphone is available here.',
  unavailable: 'Audio service unavailable.',
  failed: 'Couldn’t transcribe this recording.',
}

function microphoneBlocked() {
  const blocked = 'Microphone access is blocked.'

  switch (platform()) {
    case 'mac-desktop': return `${blocked} Allow Othrys in System Settings → Privacy & Security → Microphone, then restart Othrys.`
    case 'android': return `${blocked} Allow the microphone in Settings → Apps → Othrys → Permissions, then try again.`
    case 'desktop': return `${blocked} Allow Othrys in your system’s microphone permissions, then try again.`
    default: return `${blocked} Allow it in your browser’s site settings, then try again.`
  }
}

function failureMessage({ voice }: { voice: Voice }) {
  if (voice.phase === 'denied') {
    return microphoneBlocked()
  }

  if (voice.phase === 'unavailable' && voice.offer?.error) {
    return voice.offer.error
  }

  return FAILURES[voice.phase]
}

function VoiceNotice({
  panel,
  children,
}: {
  panel: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  return (
    <FloatingPanel
      ref={panel}
      popover="manual"
      role="alert"
      className="voice-failure flex max-h-popover-height w-floating-panel flex-col gap-1.5 rounded-lg p-2.5 text-meta wrap-anywhere whitespace-normal"
    >{children}
    </FloatingPanel>
  )
}

const byteSize = ({ bytes }: { bytes: number }) =>
  bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB` : `${(bytes / 1_000_000).toFixed(1)} MB`

function offerText({ offer }: { offer: VoiceStatus | null }) {
  const model = offer
    ? `up to ${byteSize({ bytes: offer.model.bytes })} for the model, ${offer.model.name}${offer.model.license ? ` (${offer.model.license})` : ''}, reused when already present`
    : 'a speech model'

  return `Voice input needs a one-time download: ${model}. It runs on your server.`
}

function ModelOffer({
  voice,
  disabled,
}: {
  voice: Voice
  disabled: boolean
}) {
  const { offer } = voice

  return (
    <>
      <span>{offerText({ offer })}</span>
      <span className="flex gap-1.5">
        <Button disabled={disabled} className="min-h-6.5 px-2 text-meta" onClick={() => void voice.download()}>Download</Button>
        <Button className="min-h-6.5 px-2 text-meta" onClick={voice.discard}>Not now</Button>
      </span>
    </>
  )
}

const clock = ({ seconds }: { seconds: number }) =>
  `${String(Math.floor(seconds / 60)).padStart(
    2,
    '0',
  )}:${String(seconds % 60).padStart(
    2,
    '0',
  )}`

function RecordingTimer({ running }: { running: boolean }) {
  const elapsed = useRef(0)
  const [
    seconds,
    setSeconds,
  ] = useState(0)

  useEffect(
    () => {
      if (!running) {
        return
      }

      const started = Date.now()
      const timer = setInterval(
        () => setSeconds(Math.floor((elapsed.current + Date.now() - started) / 1000)),
        1000,
      )

      return () => {
        clearInterval(timer)
        elapsed.current += Date.now() - started
        setSeconds(Math.floor(elapsed.current / 1000))
      }
    },
    [running],
  )

  return <span className={`voice-time text-meta tabular-nums ${running ? 'text-red' : 'text-muted'}`}>{clock({ seconds })}</span>
}

const HIDDEN_ON_TOUCH_ONLY_PHONE = 'max-phone:not-any-pointer-fine:hidden'

const PILL = 'voice-pill flex shrink-0 items-center gap-2 rounded-full bg-gold-wash pr-1 max-phone:gap-1.5'

function FailureNote({
  disabled,
  voice,
  message,
}: {
  voice: Voice
  message: string
  disabled: boolean
}) {
  return (
    <>
      <span className="text-red">{message}</span>
      <span className="flex gap-1.5">
        {canRetry({ phase: voice.phase }) && voice.retryable && <Button disabled={disabled} className="min-h-6.5 px-2 text-meta" onClick={voice.retry}>Retry</Button>}
        <Button className="min-h-6.5 px-2 text-meta" onClick={voice.discard}>Dismiss</Button>
      </span>
    </>
  )
}

function discardWhenReleasedOutside({
  button,
  discard,
}: {
  button: Element
  discard(): void
}) {
  const {
    left,
    right,
    top,
    bottom,
  } = button.getBoundingClientRect()

  window.addEventListener(
    'pointerup',
    ({
      clientX,
      clientY,
    }) => {
      const inside = clientX >= left && clientX <= right && clientY >= top && clientY <= bottom

      if (!inside) {
        discard()
      }
    },
    { once: true },
  )
}

export function VoiceControl({
  voice,
  label = 'Dictate',
  className = '',
  chip = false,
  small = false,
}: {
  voice: Voice
  label?: string
  chip?: boolean
  small?: boolean
  className?: string
}) {
  const readOnly = useContext(ReadOnlyFields)
  const anchor = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const startedOnPress = useRef(false)
  const { phase } = voice
  const progress = voice.progress
  const percentage = progress?.total ? progress.downloaded / progress.total * 100 : 0
  const downloaded = progress?.total ? ` ${Math.round(percentage)}%` : ''
  const size = small ? 'size-6.5 min-h-6.5' : 'size-(--spacing-composer-control) min-h-(--spacing-composer-control)'
  const height = small ? 'h-6.5' : 'h-(--spacing-composer-control)'
  const buttonSize = chip ? `${height} min-h-6.5 gap-1.25 rounded-md px-2 py-0.5 text-meta` : `${size} rounded-full p-0`
  const microphone = <Icon name="mic" size={ICON_SIZE.toolbar} />
  const working = phase === 'downloading' ? `${WORKING.downloading}${downloaded}` : WORKING[phase]
  const failure = failureMessage({ voice })
  const recorder = showsRecorder({ phase })
  const recordingAlone = recorder && voice.unanswered
  const noticeOpen = Boolean(failure) || phase === 'model-missing' || recordingAlone

  useAnchoredPanel({
    anchor,
    panel,
    open: noticeOpen,
  })

  if (recorder) {
    const paused = phase === 'paused'
    const pauseLabel = paused ? 'Continue recording' : 'Pause recording'
    const untilRecording = phase === 'opening' ? 'invisible' : ''

    return (
      <span ref={anchor} className={`voice-control ${PILL} ${height} pl-1 ${className}`} data-voice={phase}>
        {recordingAlone && <VoiceNotice panel={panel}>{RECORDING_ALONE}</VoiceNotice>}
        {phase === 'opening' && <span role="status" className="sr-only">{WORKING.opening}</span>}
        <Button
          className={`${height} min-h-6.5 justify-center gap-1 rounded-full px-1.5 py-0 text-muted`}
          aria-label="Cancel"
          title={noticeOpen ? undefined : 'Cancel and discard · Esc'}
          onPointerDown={event => event.preventDefault()}
          onClick={voice.discard}
        >
          <Icon name="close" size={ICON_SIZE.control} />
          <kbd className={HIDDEN_ON_TOUCH_ONLY_PHONE}>Esc</kbd>
        </Button>
        <VoiceWaveform stream={phase === 'recording' ? voice.stream : undefined} />
        <RecordingTimer running={phase === 'recording'} />
        <Button
          className={`${height} min-h-6.5 justify-center rounded-full px-1.5 py-0 ${paused ? 'text-red' : 'text-muted'} ${untilRecording}`}
          aria-label={pauseLabel}
          title={noticeOpen ? undefined : pauseLabel}
          onPointerDown={event => event.preventDefault()}
          onClick={paused ? voice.resume : voice.pause}
        >
          <Icon name={paused ? 'mic' : 'pause'} size={ICON_SIZE.control} />
        </Button>
        <Button
          className={`${height} min-h-6.5 justify-center gap-1 rounded-full px-1.5 py-0 text-red ${untilRecording}`}
          aria-label="Stop and keep"
          title={noticeOpen ? undefined : `Stop and keep text · ${VOICE_SHORTCUT_LABEL}`}
          onPointerDown={event => event.preventDefault()}
          onClick={voice.stop}
        >
          <span className="block size-2.5 rounded-xs bg-current" />
          <kbd className={HIDDEN_ON_TOUCH_ONLY_PHONE}>{VOICE_SHORTCUT_LABEL}</kbd>
        </Button>
      </span>
    )
  }

  if (phase === 'downloading') {
    return (
      <span className={`voice-control ${className}`} data-voice={phase}>
        <Button
          className={`${buttonSize} justify-center text-muted`}
          aria-label={label}
          title={working}
          disabled
        >
          <ProgressRing value={percentage} label="Downloading voice input">
            {microphone}
          </ProgressRing>
          {chip && <kbd>{VOICE_SHORTCUT_LABEL}</kbd>}
        </Button>
      </span>
    )
  }

  if (isVoiceBusy({ phase })) {
    return (
      <span className={`voice-control ${PILL} ${height} pr-3 pl-3 text-meta text-gold max-phone:pl-2 ${className}`} data-voice={phase} role="status">
        <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line border-t-gold motion-reduce:animate-none" aria-hidden="true" />
        <span className="max-phone:sr-only">{working}</span>
      </span>
    )
  }

  const failed = isVoiceError({ phase })

  const start = () => {
    if (failed) {
      voice.discard()
    }

    voice.toggle()
  }

  const title = noticeOpen ? undefined : `${label} · ${VOICE_SHORTCUT_LABEL}`

  return (
    <span ref={anchor} className={`voice-control relative flex items-center gap-1.25 ${className}`} data-voice={phase}>
      {noticeOpen && (
        <VoiceNotice panel={panel}>
          {phase === 'model-missing' && <ModelOffer voice={voice} disabled={readOnly} />}
          {failure && <FailureNote voice={voice} message={failure} disabled={readOnly} />}
        </VoiceNotice>
      )}
      <Button
        className={`${buttonSize} justify-center ${failed ? 'text-red' : 'text-muted'}`}
        disabled={readOnly}
        aria-label={label}
        title={title}
        onPointerDown={event => {
          event.preventDefault()
          startedOnPress.current = event.pointerType === 'mouse' && event.button === 0 && !readOnly

          if (startedOnPress.current) {
            discardWhenReleasedOutside({
              button: event.currentTarget,
              discard: voice.discard,
            })
            start()
          }
        }}
        onClick={event => {
          const fromKeyboard = event.detail === 0

          if (fromKeyboard || !startedOnPress.current) {
            start()
          }
        }}
      >
        {microphone}
        {chip && !failed && <kbd>{VOICE_SHORTCUT_LABEL}</kbd>}
      </Button>
    </span>
  )
}

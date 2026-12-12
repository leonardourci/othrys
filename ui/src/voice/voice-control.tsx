import { useEffect, useState } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ProgressRing } from '#web-shared/ui/progress-ring.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import type { VoiceStatus } from './voice-api.ts'
import { canRetry, isVoiceBusy, isVoiceError, type Voice, type VoicePhase } from './voice-input.ts'
import { VOICE_SHORTCUT_LABEL } from './voice-shortcut.ts'

const WORKING: Partial<Record<VoicePhase, string>> = {
  opening: 'Waiting for microphone…',
  downloading: 'Downloading speech model…',
  stopping: 'Stopping…',
  transcribing: 'Transcribing…',
  starting: 'Starting audio service…',
}

const FAILURES: Partial<Record<VoicePhase, string>> = {
  denied: 'Microphone access is blocked. Allow it in your browser’s site settings, then try again.',
  'no-microphone': 'No microphone is available here.',
  unavailable: 'Audio service unavailable.',
  failed: 'Couldn’t transcribe this recording.',
}

const BARS = [
  0,
  1,
  2,
  3,
  4,
  5,
  6,
]

const byteSize = ({ bytes }: { bytes: number }) =>
  bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB` : `${(bytes / 1_000_000).toFixed(1)} MB`

// One consent for everything first use needs: the voice program when missing, and the model unless it is there.
function offerText({ offer }: { offer: VoiceStatus | null }) {
  const program = offer?.server && !offer.server.installed
    ? `the voice program (${byteSize({ bytes: offer.server.bytes })}${offer.server.license ? `, ${offer.server.license}` : ''}) and `
    : ''
  const model = offer
    ? `up to ${byteSize({ bytes: offer.model.bytes })} for the model, ${offer.model.name}${offer.model.license ? ` (${offer.model.license})` : ''}, reused when already present`
    : 'a speech model'

  return `Voice input needs a one-time download: ${program}${model}. It runs on your server.`
}

function ModelOffer({ voice }: { voice: Voice }) {
  const { offer } = voice

  return (
    <div
      className="voice-failure absolute right-0 bottom-full z-6 mb-2 flex w-max max-w-64 flex-col gap-1.5 rounded-lg border border-line bg-surface p-2.5 text-meta text-ink shadow-actions"
      role="alert"
    >
      <span>{offerText({ offer })}</span>
      <span className="flex gap-1.5">
        <Button className="min-h-6.5 px-2 text-meta" onClick={() => void voice.download()}>Download</Button>
        <Button className="min-h-6.5 px-2 text-meta" onClick={voice.discard}>Not now</Button>
      </span>
    </div>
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

function RecordingTimer() {
  const [
    seconds,
    setSeconds,
  ] = useState(0)

  useEffect(
    () => {
      const timer = setInterval(
        () => setSeconds(elapsed => elapsed + 1),
        1000,
      )

      return () => clearInterval(timer)
    },
    [],
  )

  return <span className="voice-time text-meta text-red tabular-nums">{clock({ seconds })}</span>
}

function Waveform() {
  return (
    <span className="voice-wave flex h-4.5 items-center gap-0.75 text-red" aria-hidden="true">
      {BARS.map(bar => (
        <i
          key={bar}
          className="block h-full w-0.5 animate-voice-wave rounded-xs bg-current motion-reduce:animate-none max-phone:[&:nth-child(n+5)]:hidden"
        />
      ))}
    </span>
  )
}

const PILL = 'voice-pill flex shrink-0 items-center gap-2 rounded-full bg-gold-wash pl-3 pr-1 max-phone:gap-1.5 max-phone:pl-2'

function FailureNote({
  voice,
  message,
}: {
  voice: Voice
  message: string
}) {
  return (
    <div
      className="voice-failure absolute right-0 bottom-full z-6 mb-2 flex w-max max-w-64 flex-col gap-1.5 rounded-lg border border-line bg-surface p-2.5 text-meta text-red shadow-actions"
      role="alert"
    >
      <span>{message}</span>
      <span className="flex gap-1.5">
        {canRetry({ phase: voice.phase }) && voice.retryable && <Button className="min-h-6.5 px-2 text-meta" onClick={voice.retry}>Retry</Button>}
        <Button className="min-h-6.5 px-2 text-meta" onClick={voice.discard}>Dismiss</Button>
      </span>
    </div>
  )
}

// The mic beside Send, or beside Comment and Quote. Recording turns it into a pill with a waveform, a timer and Stop;
// processing and failures stay on this control and never open a row of their own.
export function VoiceControl({
  voice,
  label = 'Dictate',
  className = '',
  chip = false,
  small = false,
}: {
  voice: Voice
  label?: string
  // Spell the shortcut out beside the idle mic, where neighbouring actions do the same.
  chip?: boolean
  // For toolbars that are tighter than the composer.
  small?: boolean
  className?: string
}) {
  const { phase } = voice
  const progress = voice.progress
  const percentage = progress?.total ? progress.downloaded / progress.total * 100 : 0
  const downloaded = progress?.total ? ` ${Math.round(percentage)}%` : ''
  const size = small ? 'size-6.5 min-h-6.5' : 'size-(--spacing-composer-control) min-h-(--spacing-composer-control)'
  const height = small ? 'h-6.5' : 'h-(--spacing-composer-control)'
  const working = phase === 'downloading' ? `${WORKING.downloading}${downloaded}` : WORKING[phase]
  const failure = phase === 'unavailable' && voice.offer?.server?.error ? voice.offer.server.error : FAILURES[phase]

  if (phase === 'recording') {
    return (
      <span className={`voice-control ${PILL} ${height} ${className}`} data-voice={phase}>
        <Waveform />
        <RecordingTimer />
        <Button
          className={`${size} justify-center rounded-full p-0 text-red`}
          aria-label="Stop recording"
          title={`Stop · ${VOICE_SHORTCUT_LABEL} · Esc discards`}
          onPointerDown={event => event.preventDefault()}
          onClick={voice.stop}
        >
          <span className="block size-2.5 rounded-xs bg-current" />
        </Button>
      </span>
    )
  }

  if (phase === 'downloading') {
    return (
      <span className={`voice-control ${className}`} data-voice={phase}>
        <ProgressRing value={percentage} label="Downloading voice input">
          <Button
            className={`${size} justify-center rounded-full p-0 text-muted`}
            aria-label={label}
            title={working}
            disabled
          >
            <Icon name="mic" size={ICON_SIZE.toolbar} />
          </Button>
        </ProgressRing>
      </span>
    )
  }

  if (isVoiceBusy({ phase })) {
    return (
      <span className={`voice-control ${PILL} ${height} pr-3 text-meta text-gold ${className}`} data-voice={phase} role="status">
        <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line border-t-gold motion-reduce:animate-none" aria-hidden="true" />
        <span className="max-phone:sr-only">{working}</span>
      </span>
    )
  }

  const failed = isVoiceError({ phase })

  return (
    <span className={`voice-control relative flex items-center gap-1.25 ${className}`} data-voice={phase}>
      {phase === 'model-missing' && <ModelOffer voice={voice} />}
      {failure && <FailureNote voice={voice} message={failure} />}
      <Button
        className={`${size} justify-center rounded-full p-0 ${failed ? 'text-red' : 'text-muted'}`}
        aria-label={label}
        title={`${label} · ${VOICE_SHORTCUT_LABEL}`}
        onPointerDown={event => event.preventDefault()}
        onClick={() => {
          if (failed) {
            voice.discard()
          }

          voice.toggle()
        }}
      >
        <Icon name="mic" size={ICON_SIZE.toolbar} />
      </Button>
      {chip && !failed && <kbd>{VOICE_SHORTCUT_LABEL}</kbd>}
    </span>
  )
}

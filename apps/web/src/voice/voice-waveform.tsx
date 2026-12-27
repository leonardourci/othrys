import { useEffect, useRef } from 'react'
import { useMotionDuration } from '#web-shared/motion.ts'
import { applyRuntimeStyle, runtimeStyle } from '#web-shared/ui/runtime-style.ts'

const SILENCE_DB = -60
const LOUD_VOICE_DB = -20
const ATTACK = 0.3
const RELEASE = 0.18
const UPDATE_INTERVAL_MS = 50
const SETTLED_LEVEL = 0.005
const BASELINE_SCALE = 0.1
const BASELINE_STYLE = { transform: `scaleY(${BASELINE_SCALE})` }
const SAMPLE_SIZE = 1024
const BAR_WEIGHTS = [
  0.4,
  0.6,
  0.8,
  1,
  0.8,
  0.6,
  0.4,
]

export function VoiceWaveform({ stream }: { stream?: MediaStream }) {
  const element = useRef<HTMLSpanElement>(null)
  const motion = useMotionDuration()

  useEffect(
    () => {
      const bars = element.current?.querySelectorAll('i')

      if (!stream || !motion || !bars) {
        return
      }

      let context: AudioContext | undefined
      let source: MediaStreamAudioSourceNode | undefined
      let sampling: ReturnType<typeof setInterval> | undefined
      let disposed = false

      const dispose = () => {
        if (disposed) {
          return
        }

        disposed = true
        clearInterval(sampling)
        source?.disconnect()
        context?.close().catch(error => console.warn(
          'Could not close the recording waveform audio context.',
          error,
        ))

        for (const bar of bars) {
          applyRuntimeStyle({
            element: bar,
            values: BASELINE_STYLE,
          })
        }
      }

      try {
        context = new AudioContext()
        const analyser = context.createAnalyser()
        analyser.fftSize = SAMPLE_SIZE
        source = context.createMediaStreamSource(stream)
        source.connect(analyser)
        const samples = new Float32Array(SAMPLE_SIZE)
        let level = 0

        const draw = () => {
          analyser.getFloatTimeDomainData(samples)
          let energy = 0

          for (const sample of samples) {
            energy += sample * sample
          }

          const rootMeanSquare = Math.sqrt(energy / samples.length)
          const decibels = 20 * Math.log10(rootMeanSquare)
          const target = Math.min(
            1,
            Math.max(
              0,
              (decibels - SILENCE_DB) / (LOUD_VOICE_DB - SILENCE_DB),
            ),
          )
          const smoothing = target > level ? ATTACK : RELEASE
          level += (target - level) * smoothing

          if (target === 0 && level < SETTLED_LEVEL) {
            level = 0
          }

          for (const [
            index,
            weight,
          ] of BAR_WEIGHTS.entries()) {
            const bar = bars[index]

            if (bar) {
              const scale = BASELINE_SCALE + level * weight * (1 - BASELINE_SCALE)
              applyRuntimeStyle({
                element: bar,
                values: { transform: `scaleY(${scale})` },
              })
            }
          }
        }

        context.resume().then(() => {
          if (!disposed) {
            sampling = setInterval(
              draw,
              UPDATE_INTERVAL_MS,
            )
          }
        })
          .catch(error => {
            if (!disposed) {
              console.warn(
                'Could not start the recording waveform.',
                error,
              )
              dispose()
            }
          })
      } catch (error) {
        console.warn(
          'Could not set up the recording waveform.',
          error,
        )
        dispose()

        return
      }

      return dispose
    },
    [
      motion,
      stream,
    ],
  )

  return (
    <span ref={element} className={`voice-wave flex h-4.5 items-center gap-0.75 ${stream ? 'text-red' : 'text-muted'}`} aria-hidden="true">
      {BAR_WEIGHTS.map((
        _weight,
        index,
      ) => (
        <i
          key={index}
          className="block h-full w-0.5 rounded-xs bg-current max-phone:[&:nth-child(n+5)]:hidden"
          style={runtimeStyle(BASELINE_STYLE)}
        />
      ))}
    </span>
  )
}

import { memo, useId } from 'react'
import type { SkyTime } from '#hypnos/sky-time.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useMotionDuration } from '#web-shared/motion.ts'

const ORBIT_LEFT = 24
const ORBIT_WIDTH = 59
const ORBIT_DEPTH = 50

export const PaperWater = memo(function PaperWater() {
  const grain = useId()

  return (
    <svg
      className="hypnos-water"
      viewBox="0 0 1000 160"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={grain}
          width="19"
          height="17"
          patternUnits="userSpaceOnUse"
        >
          <path d="M2 4h1m8-2h1M5 12h1m10 2h1" className="hypnos-grain" />
        </pattern>
      </defs>
      <path d="M0 40 210 20 510 40 780 8 1000 26V160H0Z" className="hypnos-water-back" />
      <path d="m0 40 210-20 35 18-35-8Zm510 0L780 8l-31 17Z" className="hypnos-fold-light" />
      <path d="M0 78 130 61 390 86 680 45 1000 64V160H0Z" className="hypnos-paper-shadow" />
      <path d="M0 75 130 58 390 83 680 42 1000 61V160H0Z" className="hypnos-water-middle" />
      <path d="m130 58 260 25-26 9Zm550-16 320 19-74 10Z" className="hypnos-fold-light" />
      <path d="M0 120 250 86 535 122 790 88 1000 107V160H0Z" className="hypnos-paper-shadow" />
      <path d="M0 117 250 83 535 119 790 85 1000 104V160H0Z" className="hypnos-water-front" />
      <path d="m0 117 250-34-39 18Zm535 2L790 85l38 14Z" className="hypnos-fold-light" />
      <path d="m250 83 285 36-87 11Zm540 2 210 19v12Z" className="hypnos-fold-shade" />
      <path d="M0 40 210 20 510 40 780 8 1000 26V160H0Z" fill={`url(#${grain})`} />
    </svg>
  )
})

export const SkyStars = memo(function SkyStars() {
  const stars = useId()

  return (
    <svg
      className="hypnos-background-stars"
      viewBox="0 0 1000 600"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={stars}
          width="180"
          height="150"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="19" cy="27" r="0.7" />
          <circle cx="83" cy="14" r="0.5" />
          <circle cx="157" cy="48" r="1" />
          <circle cx="51" cy="103" r="0.5" />
          <circle cx="129" cy="119" r="0.7" />
        </pattern>
      </defs>
      <rect width="1000" height="600" fill={`url(#${stars})`} />
    </svg>
  )
})

export const PaperClouds = memo(function PaperClouds() {
  return (
    <svg className="hypnos-clouds" viewBox="0 -12 600 104" aria-hidden="true">
      <g className="hypnos-cloud-paper">
        <ellipse
          cx="118"
          cy="43"
          rx="62"
          ry="19"
        />
        <circle cx="83" cy="32" r="19" />
        <circle cx="116" cy="24" r="29" />
        <circle cx="150" cy="35" r="22" />
        <ellipse
          cx="459"
          cy="39"
          rx="56"
          ry="18"
        />
        <circle cx="431" cy="29" r="19" />
        <circle cx="458" cy="22" r="25" />
        <circle cx="489" cy="31" r="21" />
      </g>
      <path d="m83 32 33-37 5 48ZM431 29l27-32 7 42Z" className="hypnos-fold-light" />
      <path d="m116 24 34 11-29 8Zm342-2 31 9-24 8Z" className="hypnos-fold-shade" />
    </svg>
  )
})

export function PaperCelestial({ appearance }: { appearance: SkyTime }) {
  const motion = useMotionDuration()
  const progress = motion === 0 ? 0.5 : appearance.progress
  const left = `${ORBIT_LEFT + progress * ORBIT_WIDTH}%`
  const dip = `${Math.abs(progress - 0.5) * ORBIT_DEPTH}%`

  return (
    <svg
      className="hypnos-celestial"
      viewBox="0 0 90 90"
      aria-hidden="true"
      style={runtimeStyle({
        left,
        transform: `translate(-50%, ${dip})`,
      })}
    >
      {appearance.body === 'sun' ? (
        <>
          <path d="m45 9 18 5 13 13 5 18-5 18-13 13-18 5-18-5-13-13-5-18 5-18 13-13Z" className="hypnos-sun-paper" />
          <path d="m45 9 0 36-31-18 13-13Z" className="hypnos-fold-light" />
          <path d="m45 45 31 18-13 13-18 5Z" className="hypnos-fold-shade" />
          <path d="m45 45 0 36-18-5-13-13Z" className="hypnos-fold-light" />
        </>
      ) : (
        <>
          <path d="M49 10a35 35 0 1 0 31 49A35 35 0 0 1 49 10Z" className="hypnos-moon-paper" />
          <path d="M49 10a35 35 0 0 0-29 14L42 48Z" className="hypnos-fold-light" />
          <path d="m42 48-22-24a35 35 0 0 0 3 46Z" className="hypnos-fold-shade" />
          <path d="m42 48-19 22a35 35 0 0 0 57-11Z" className="hypnos-fold-light" />
        </>
      )}
    </svg>
  )
}

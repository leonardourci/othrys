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
      <path d="M0 16 260 12 560 18 780 13 1000 17V160H0Z" className="hypnos-horizon" />
      <path d="M0 38 190 34 410 40 670 35 850 39 1000 36V160H0Z" className="hypnos-water-back" />
      <path d="m0 38 190-4 220 6-216 1Zm670-3 180 4 150-3-148 8Z" className="hypnos-fold-light" />
      <path d="M0 76 220 81 490 75 730 82 1000 77V160H0Z" className="hypnos-paper-shadow" />
      <path d="M0 73 220 78 490 72 730 79 1000 74V160H0Z" className="hypnos-water-middle" />
      <path d="m0 73 220 5 270-6-267 12Zm490-1 240 7 270-5-270 10Z" className="hypnos-fold-light" />
      <path d="M0 119 170 113 430 119 720 112 1000 118V160H0Z" className="hypnos-paper-shadow" />
      <path d="M0 116 170 110 430 116 720 109 1000 115V160H0Z" className="hypnos-water-front" />
      <path d="m0 116 170-6 260 6-258 1Zm430 0 290-7 280 6-279 1Z" className="hypnos-fold-light" />
      <path d="m0 122 172-5 258 6 291-7 279 5v3l-279-3-291 7-258-6-172 6Z" className="hypnos-fold-shade" />
      <path d="M0 38 190 34 410 40 670 35 850 39 1000 36V160H0Z" fill={`url(#${grain})`} />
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
      <path d="M56 43q0 19 62 19t62-19L56 43ZM403 39q0 18 56 18t56-18Z" className="hypnos-fold-shade" />
    </svg>
  )
})

export function PaperCelestial({ appearance }: { appearance: SkyTime }) {
  const motion = useMotionDuration()
  const progress = motion === 0 ? 0.5 : appearance.progress
  const sun = appearance.body === 'sun'
  const edge = 5
  const span = 90
  const climb = .25
  const dip = progress < climb ? 1 - progress / climb : Math.max(
    0,
    (progress - (1 - climb)) / climb,
  )
  const across = Math.max(
    0,
    Math.min(
      1,
      (progress - climb) / (1 - 2 * climb),
    ),
  )
  const horizontal = sun ? edge + across * span : ORBIT_LEFT + progress * ORBIT_WIDTH
  const left = sun ? `clamp(calc(var(--hypnos-body-size) / 2 + var(--spacing) * 2), ${horizontal}%, calc(100% - var(--hypnos-body-size) / 2 - var(--spacing) * 2))` : `${horizontal}%`
  const top = sun ? `calc(var(--hypnos-orbit-top) + ${dip} * (100% - var(--spacing-hypnos-water) - var(--hypnos-body-size) / 2 + var(--spacing) * 3.5 - var(--hypnos-orbit-top)))` : undefined
  const transform = sun ? 'translateX(-50%)' : `translate(-50%, ${Math.abs(progress - .5) * ORBIT_DEPTH}%)`

  return (
    <svg
      className="hypnos-celestial"
      viewBox="0 0 90 90"
      aria-hidden="true"
      style={runtimeStyle({
        left,
        top,
        transform,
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

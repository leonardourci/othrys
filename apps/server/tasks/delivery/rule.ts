import type { TitanState } from '#store/model.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from '#tasks/model.ts'
import { LANDINGS, MERGERS, cardLanding, type Landing, type LandingRule, type Merger } from './model.ts'
import { projectsFor } from '#projects/read.ts'

export function landingWording({ rule }: { rule: LandingRule }): string {
  if (rule.landing === 'branch') {
    return 'a branch'
  }

  return `a pull request merged by ${rule.merge}`
}

export const READINESS_INSTRUCTIONS = "Before you report work as done or ready, finish what the brief and your project's instructions require, and check the final result. For code, that means required checks pass on its latest commit. For anything else, it means evidence of the end state: a link, screenshot or output. After later changes, redo the affected checks and refresh the description and evidence."

// The owner's rule for this task when one was recorded, otherwise its project's.
export function taskLanding({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): LandingRule | undefined {
  return cardLanding({
    card,
    projects: projectsFor({ state }),
  })
}

export function parseLanding({ value }: { value: string }): Landing {
  if (!(LANDINGS as readonly string[]).includes(value)) {
    throw new TitanError({
      message: `--landing must be ${LANDINGS.join(' or ')}`,
      code: 'VALIDATION_ERROR',
    })
  }

  return value as Landing
}

export function parseMerger({ value }: { value: string }): Merger {
  if (!(MERGERS as readonly string[]).includes(value)) {
    throw new TitanError({
      message: `--merge must be ${MERGERS.join(' or ')}`,
      code: 'VALIDATION_ERROR',
    })
  }

  return value as Merger
}

function landingLine({
  rule,
  base,
}: {
  rule: LandingRule
  base?: string
}): string {
  if (rule.landing === 'branch') {
    return `Landing: commit your work on your branch in this copy, then report it with \`othrys task status done "<summary>" --about <kind>\`. Do not push or open a pull request; ${rule.merge === 'titan' ? 'Titan' : 'the owner'} lands the branch${base ? ` onto \`${base}\`` : ''} as a fast-forward, so keep it rebased on its base.`
  }

  const merger = {
    owner: 'the owner merges it',
    titan: 'Titan merges it once every check is green',
    auto: 'Othrys merges it by itself once every check is green',
  }[rule.merge]

  return `Landing: commit on your branch, push with \`git push -u origin HEAD:refs/heads/<your-branch>\` to track its own remote branch, open a pull request${base ? ` against \`${base}\`` : ''} as a draft if the readiness requirements above are not yet met, and mark it ready after meeting those requirements. Othrys discovers it from this task's branch; ${merger}. Never merge it yourself. Othrys sends you failed checks and new review comments to fix.`
}

export function taskStops({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): string[] {
  const stops: string[] = []
  const rule = taskLanding({
    state,
    card,
  })

  if (rule) {
    stops.push(landingLine({
      rule,
      base: card.base,
    }))
  }

  return stops
}

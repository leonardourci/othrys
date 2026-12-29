import { shellArgument } from '#chat/message-reference.ts'

const SUMMARY_REFERENCE = /^hypnos:([\da-f-]{36}):(\d+)(?::(.+))?$/i
const SUMMARY_LINK = /^\/titan\/([\w.-]+)\/\?hypnos=([\da-f-]{36})$/i

export const summaryPath = ({
  titanId,
  period = 'latest',
}: {
  titanId: string
  period?: string
}) => `/titan/${encodeURIComponent(titanId)}/?hypnos=${encodeURIComponent(period)}`

export function summaryDestination({ href }: { href: string }) {
  const match = SUMMARY_LINK.exec(href)

  if (match) {
    return {
      titanId: match[1]!,
      period: match[2]!,
    }
  }
}

export function summaryReference({
  period,
  revision,
  task,
}: {
  period: string
  revision: number
  task?: string
}) {
  return `hypnos:${period}:${revision}${task ? `:${task}` : ''}`
}

export function summaryTarget({ reference }: { reference?: string }) {
  const match = reference && SUMMARY_REFERENCE.exec(reference)

  if (match) {
    return {
      period: match[1]!,
      revision: Number(match[2]),
      task: match[3],
    }
  }
}

export function summaryComment({
  reference,
  titanId,
}: {
  reference?: string
  titanId?: string
}) {
  const target = summaryTarget({ reference })

  if (!target || !titanId) {
    return
  }

  const {
    period,
    revision,
    task,
  } = target
  const path = summaryPath({
    titanId,
    period,
  })
  const label = revision ? 'Hypnos summary' : 'Hypnos activity'
  const command = `othrys hypnos --summary --period ${period} --titan ${shellArgument({ value: titanId })}`

  return {
    link: `[${label}](${path})`,
    lookup: `Hypnos reference: ${reference}\nRead this period${task ? ` (task ${task})` : ''}: \`${command}\``,
  }
}

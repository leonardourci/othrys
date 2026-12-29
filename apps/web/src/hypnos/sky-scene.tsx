import type { ReactNode } from 'react'
import type { SkyTime } from '#hypnos/sky-time.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { clock } from '#web-shared/time.ts'
import { PaperCelestial, PaperClouds, PaperWater, SkyStars } from './sky-art.tsx'

export interface SkyTask {
  id: string
  titanId: string
  title: string
  titan: string
  icon: string
  state: string
}

function TaskStar({
  task,
  open,
}: {
  task: SkyTask
  open({ task }: { task: SkyTask }): void
}) {
  return (
    <li className="hypnos-task">
      <Button className="hypnos-task-button" aria-label={`Open task ${task.title}; ${task.state}; ${task.titan}`} onClick={() => open({ task })}>
        <span className="hypnos-task-point" aria-hidden="true" />
        <span className="hypnos-task-title">{task.title}</span>
        <span className="hypnos-task-state"><Icon name={task.icon} size={ICON_SIZE.badge} />{task.titan} · {task.state}</span>
      </Button>
    </li>
  )
}

export function SkyScene({
  appearance,
  since,
  timeZone,
  tasks,
  composer,
  returning,
  returnFromAway,
  openTask,
  openRules,
  openSummary,
}: {
  appearance: SkyTime
  since: string
  timeZone: string
  tasks: readonly SkyTask[]
  composer: ReactNode
  returning: boolean
  returnFromAway(): void
  openTask({ task }: { task: SkyTask }): void
  openRules(): void
  openSummary?(): void
}) {
  const sinceTime = clock({
    at: since,
    timezone: timeZone,
  })

  return (
    <section className="hypnos-scene" data-sky={appearance.phase} aria-label="Hypnos">
      <SkyStars />
      <PaperClouds />
      <PaperCelestial appearance={appearance} />
      <PaperWater />
      <header className="hypnos-sky-heading">
        <div>
          <h1><Icon name="hypnos-sign" size={ICON_SIZE.heading} />Hypnos</h1>
          <p>Since <time dateTime={since}>{sinceTime}</time></p>
          <Button className="hypnos-away-label" onClick={openRules}><Icon name="hypnos-away" size={ICON_SIZE.control} />Away · All Titans</Button>
          {openSummary && <Button className="hypnos-summary-link" onClick={openSummary}><Icon name="summary" size={ICON_SIZE.badge} />Summary</Button>}
        </div>
        <Button className="hypnos-return" disabled={returning} onClick={returnFromAway}><Icon name="hypnos-back" size={ICON_SIZE.control} />{returning ? 'Checking…' : 'I’m back'}</Button>
      </header>
      {tasks.length ? <ul className="hypnos-task-grid" aria-label="Running tasks">{tasks.map(task => <TaskStar key={`${task.titanId}:${task.id}`} task={task} open={openTask} />)}</ul>
        : <p className="hypnos-empty">Nothing is running</p>}
      <div className="hypnos-sky-composer">{composer}</div>
    </section>
  )
}

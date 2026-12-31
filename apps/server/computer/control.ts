import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Meta } from '#cli/command-meta.ts'
import { agentRequest } from '#cli/request-context.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { tellWorker } from '#messages/tell-worker.ts'
import { TitanError } from '#store/errors.ts'
import { loadTitan } from '#store/store.ts'
import type { ComputerService } from './computer.service.ts'
import { driverBytes, driverInstalled, driverOutdated, driverRunsHere, driverVersion, installDriver, type Permissions } from './driver.ts'
import { forgetGreeting } from './guide.ts'
import { browsersWithProfiles } from './profiles.ts'
import { runningComputer } from './running.ts'
import { agentProfiles, computerOnSomewhere, neverOpenEntries } from './settings.ts'
import type { TaskAction } from './task-actions.ts'

const ASK_AGAIN_MS = 2_000
const OWNER_TAKES_MS = 30 * 60_000

type SetUpStep = 'downloading' | 'asking'

interface SetUp {
  step: SetUpStep
  bytes: number
}

let underWay: SetUp | undefined
let failure: string | undefined

const serviceHere = () => {
  const { service } = runningComputer

  if (!driverRunsHere() || !service) {
    throw new TitanError({
      code: 'UNAVAILABLE',
      message: 'Agents can control windows only on a Mac for now',
    })
  }

  return service
}

const bothAllowed = ({ permissions }: { permissions?: Permissions }) =>
  permissions !== undefined && permissions.accessibility && permissions.screenRecording

const stateOf = ({ permissions }: { permissions?: Permissions }) => {
  if (!driverRunsHere()) {
    return 'unsupported'
  }

  if (underWay) {
    return underWay.step
  }

  if (!driverInstalled()) {
    return 'missing'
  }

  if (!computerOnSomewhere()) {
    return 'off'
  }

  return bothAllowed({ permissions }) ? 'ready' : 'not-allowed'
}

export const usesNow = () => runningComputer.service?.uses() ?? []

export type ComputerStatus = Awaited<ReturnType<typeof computerStatus>>

export async function computerStatus() {
  // KEEP: Only a running driver knows what the Mac allows, and none runs while every switch is off.
  const mayRun = driverRunsHere() && driverInstalled() && computerOnSomewhere()
  const service = mayRun ? serviceHere() : undefined
  let permissions: Permissions | undefined
  let problem: string | undefined

  try {
    permissions = await service?.permissions()
    problem = bothAllowed({ permissions }) ? undefined : failure
  } catch (error) {
    problem = error instanceof TitanError ? error.message : 'The driver does not start'
  }

  return {
    state: stateOf({ permissions }),
    failure: problem,
    driver: {
      version: driverVersion,
      bytes: driverBytes,
      downloaded: underWay?.bytes,
    },
    permissions,
    neverOpen: neverOpenEntries(),
    browsers: browsersWithProfiles(),
    agentProfiles: agentProfiles(),
    uses: usesNow(),
  }
}

// KEEP: The driver's own window leads through both switches. macOS may quit and reopen the driver meanwhile, so only its answer counts.
async function askUntilAllowed({ service }: { service: ComputerService }): Promise<void> {
  await service.askOwner()
  const deadline = Date.now() + OWNER_TAKES_MS

  while (computerOnSomewhere() && !bothAllowed({ permissions: await service.permissions() })) {
    if (Date.now() > deadline) {
      throw new TitanError({
        code: 'UNAVAILABLE',
        message: 'The two switches in System Settings are not on yet. Press again to open them',
      })
    }

    await delay(ASK_AGAIN_MS)
  }

  // KEEP: A driver that ran while the Mac allowed it gets every window's title empty until it starts again. The loop also ends when the owner switched every Titan off, and then nothing starts it.
  if (computerOnSomewhere()) {
    await service.startAgain()
  }
}

export function setUpComputer({ mayAsk = true }: { mayAsk?: boolean } = {}): void {
  const service = serviceHere()

  if (underWay) {
    return
  }

  const progress: SetUp = {
    step: 'downloading',
    bytes: 0,
  }
  const started = performance.now()
  underWay = progress
  failure = undefined

  const setUp = async () => {
    try {
      if (!driverInstalled()) {
        await installDriver({
          progress: ({ bytes }) => {
            progress.bytes = bytes
          },
        })
        forgetGreeting()

        // KEEP: The owner may have switched it off again during the download.
        if (!computerOnSomewhere()) {
          return
        }
      }

      progress.step = 'asking'

      if (mayAsk && !bothAllowed({ permissions: await service.permissions() })) {
        await askUntilAllowed({ service })
      }

      log({
        operation: 'computer.set-up',
        name: driverVersion,
        ms: performance.now() - started,
      })
    } catch (error) {
      failure = error instanceof TitanError ? error.message : 'Computer use could not be set up'
      log({
        operation: 'computer.set-up',
        level: 'error',
        name: progress.step,
        error,
        ms: performance.now() - started,
      })
    } finally {
      underWay = undefined
    }
  }

  void setUp()
}

export function keepDriverCurrent(): void {
  if (driverRunsHere() && driverOutdated() && computerOnSomewhere()) {
    setUpComputer({ mayAsk: false })
  }
}

interface Asked {
  titanId: string
  task: string
  meta: Meta
}

const DONE_BY: Record<TaskAction, keyof Pick<ComputerService, 'stop' | 'goOn' | 'takeOver' | 'showWindow' | 'giveBack' | 'takeYesBack'>> = {
  stop: 'stop',
  'go-on': 'goOn',
  'take-over': 'takeOver',
  show: 'showWindow',
  'give-back': 'giveBack',
  'take-yes-back': 'takeYesBack',
}

// KEEP: Othrys says these itself: in the owner's name they would count as their words.
const TOLD_AFTER: Partial<Record<TaskAction, string>> = {
  'go-on': 'The owner lets you use the computer again. Select the app and look before you act.',
  'give-back': 'The owner gave the window back to you. They may have changed it: select the app and look before you go on.',
}

export async function actOnTask({
  action,
  titanId,
  task,
  meta,
}: Asked & { action: TaskAction }): Promise<void> {
  if (action !== 'stop' && agentRequest()) {
    throw new TitanError({
      code: 'FORBIDDEN',
      message: 'Only the owner decides this about the computer',
      help: ['Ask the owner; the buttons are on the task'],
    })
  }

  const service = serviceHere()
  const done = await service[DONE_BY[action]]({
    titanId,
    task,
    meta,
  })

  if (!done) {
    throw new TitanError({
      code: 'CONFLICT',
      message: `${task} does not use the computer in a way that ${action} changes`,
      help: ['Run `othrys computer` to see what each task does'],
    })
  }

  const news = TOLD_AFTER[action]
  const card = loadTitan({ titanId }).state.cards[task]

  if (news && card) {
    await tellWorker({
      titanId,
      card,
      text: news,
      id: randomUUID(),
      operation: 'computer.tell',
    })
  }
}

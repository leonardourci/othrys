import type { MachineProgram } from '#machines/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { useProgram } from './use-program.ts'

function offerText({ program }: { program?: MachineProgram }): string {
  if (!program) {
    return 'Nothing answers at the address in machines.here of settings.json.'
  }

  if (program.installed) {
    return 'othrys-vitals is installed here but does not answer.'
  }

  return program.offered
    ? 'Installs othrys-vitals, a small program that watches heat, cores, memory and disk from now on.'
    : 'Watching heat, cores, memory and disk needs othrys-vitals, and this Othrys has none for this computer.'
}

export function InstallOffer({
  command,
  program,
  changed,
}: {
  command: Command
  program?: MachineProgram
  changed(): Promise<void>
}) {
  const {
    running,
    problem,
    run,
  } = useProgram({
    command,
    changed,
  })
  const label = program?.installed ? 'Start it again' : 'Install'

  return (
    <section className="install-offer grid justify-items-center gap-1 px-2.5 py-6 text-center" aria-label="This machine">
      <Icon name="laptop" size={ICON_SIZE.control} />
      <h4 className="font-bold">See how this machine is doing</h4>
      <p className="text-muted">{offerText({ program })}</p>
      {program?.offered && (
        <Button
          className="mt-2"
          variant="primary"
          disabled={running !== undefined}
          onClick={() => void run({ step: 'install' })}
        >{running ? 'Installing…' : label}
        </Button>
      )}
      {problem && <p className="max-w-prose text-red" role="alert">{problem}</p>}
    </section>
  )
}

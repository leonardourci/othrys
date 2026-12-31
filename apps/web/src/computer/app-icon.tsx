import type { ComputerUse } from '#computer/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { iconSource } from './addresses.ts'

export function AppIcon({ use }: { use: ComputerUse }) {
  return use.icon ? (
    <img
      alt=""
      className="size-5 shrink-0"
      src={iconSource({
        titanId: use.titanId,
        icon: use.icon,
      })}
    />
  ) : <Icon name="client" size={ICON_SIZE.control} />
}

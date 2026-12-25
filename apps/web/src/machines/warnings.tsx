import type { MachineReading } from '#machines/model.ts'
import { DiskLine } from './disk-line.tsx'
import { HotLine } from './hot-line.tsx'
import { isHot } from './readings.ts'

export function Warnings({ reading }: { reading: MachineReading }) {
  const { disk } = reading

  return (
    <>
      {isHot({ reading }) && <HotLine reading={reading} />}
      {disk?.nearlyFullSince && <DiskLine disk={disk} since={disk.nearlyFullSince} />}
    </>
  )
}

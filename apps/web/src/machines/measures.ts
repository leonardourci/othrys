import type { MachineReading } from '#machines/model.ts'
import { memoryGb } from './readings.ts'
import type { Measure } from './chart.tsx'

const HEAT: Measure = {
  label: 'Heat',
  color: 'text-gold-line',
  scale: {
    min: 30,
    max: 100,
    ticks: [
      50,
      75,
      100,
    ],
    unit: '°',
  },
  valueOf: ({ point }) => point.heat.mostCelsius ?? point.heat.celsius,
  marksHeat: true,
}

const upTo = ({ max }: { max: number }) => ({
  min: 0,
  max,
  ticks: [
    0,
    Math.round(max / 2),
    max,
  ],
})

export interface MachineMeasures {
  heat: Measure
  cores: Measure
  memory?: Measure
}

export function measuresOf({
  cores,
  memory,
}: Pick<MachineReading, 'cores' | 'memory'>): MachineMeasures {
  const measures: MachineMeasures = {
    heat: HEAT,
    cores: {
      label: cores.unit === 'threads' ? 'Threads in use' : 'Cores in use',
      color: 'text-blue',
      scale: upTo({ max: cores.total }),
      valueOf: ({ point }) => point.cores.inUse,
    },
  }

  if (memory) {
    measures.memory = {
      label: 'Memory in use',
      color: 'text-teal',
      scale: upTo({ max: Math.round(memoryGb({ bytes: memory.totalBytes })) }),
      valueOf: ({ point }) => point.memory && memoryGb({ bytes: point.memory.usedBytes }),
    }
  }

  return measures
}

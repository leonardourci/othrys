import type { Titan } from '../othrys.ts'

export const nameTitan = ({
  titan,
  name,
}: {
  titan: Titan
  name: string
}) => titan.owner({
  args: [
    'titan',
    'set',
    '--name',
    name,
  ],
})

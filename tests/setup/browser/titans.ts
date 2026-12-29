import type { Titan } from '../othrys.ts'

const FRONT = -1

// The bar folds the Titans at its end into one badge, and a file that has made many would fold a later test's own.
export const nameAtFrontOfBar = ({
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
    `--position=${FRONT}`,
  ],
})

import { join } from 'node:path'

const FIXTURES = join(
  import.meta.dirname,
  'fixtures',
)

export const FAKE_GH = join(
  FIXTURES,
  'gh.mjs',
)

export const fakeGithubTools = ({ ghAxi }: { ghAxi: string }) => ({
  OTHRYS_GH: FAKE_GH,
  OTHRYS_GH_AXI: join(
    FIXTURES,
    ghAxi,
  ),
})

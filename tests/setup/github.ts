import { join } from 'node:path'

const FIXTURES = join(
  import.meta.dirname,
  'fixtures',
)

export const FAKE_GH = join(
  FIXTURES,
  'gh.mjs',
)

export const fakeGithubTools = ({ answers }: { answers: string }) => ({
  OTHRYS_GH: FAKE_GH,
  OTHRYS_FAKE_GH_ANSWERS: join(
    FIXTURES,
    answers,
  ),
})

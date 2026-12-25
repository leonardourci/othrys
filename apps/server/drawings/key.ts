import { createHmac, timingSafeEqual } from 'node:crypto'

// KEEP: a page runs its own scripts and can read its address, so the address opens this page only and never holds the token.
export const keyFor = ({
  token,
  opens,
}: {
  token: string
  opens: string[]
}) => createHmac(
  'sha256',
  token,
).update(JSON.stringify(opens))
  .digest('base64url')

export function opensWith({
  token,
  opens,
  key,
}: {
  token: string
  opens: string[]
  key: string | null
}): boolean {
  const expected = Buffer.from(keyFor({
    token,
    opens,
  }))
  const given = Buffer.from(key ?? '')

  return given.length === expected.length && timingSafeEqual(
    given,
    expected,
  )
}

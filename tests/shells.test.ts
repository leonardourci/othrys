import { expect, test } from 'vitest'
import { connectionRequest } from '../ui/src/shell/connection.ts'

test(
  'the shell preserves a selected server path and drops query strings and fragments',
  () => {
    const custom = new URL(connectionRequest({ address: '  http://192.0.2.1:4747/titan/example/?token=secret#chat  ' }))
    expect(custom.protocol).toBe('othrys:')
    expect(custom.host).toBe('connect')
    expect(custom.searchParams.get('server')).toBe('http://192.0.2.1:4747/titan/example/')
  },
)

test.each([
  'javascript:alert(1)',
  'file:///etc/passwd',
  'https://user:secret@example.com',
  'not a server',
  'https://localhost/',
])(
  'the shell refuses an unsafe or invalid server address: %s',
  // eslint-disable-next-line othrys/object-params
  address => expect(() => connectionRequest({ address })).toThrow(),
)

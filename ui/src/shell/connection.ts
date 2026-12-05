export function connectionRequest({ address }: { address: string }) {
  const server = new URL(address.trim())

  if (![
    'http:',
    'https:',
  ].includes(server.protocol) || server.username || server.password) {
    throw new Error('Enter an http:// or https:// server address without a username or password.')
  }

  if (server.origin === 'https://localhost') {
    throw new Error('Use your server’s hostname or IP address; https://localhost is reserved by the app.')
  }

  server.hash = ''
  server.search = ''

  return `othrys://connect?server=${encodeURIComponent(server.href)}`
}

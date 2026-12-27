const TAILSCALE_NAME = /\.ts\.net$/

function hostOf({ server }: { server: string | null }): string {
  try {
    return new URL(server ?? '').hostname || 'The computer'
  } catch {
    return 'The computer'
  }
}

export function connectionFailure({
  problem,
  server,
  online,
}: {
  problem: string | null
  server: string | null
  online: boolean
}): string | undefined {
  if (!online) {
    return 'This device has no connection. Check Wi-Fi or mobile data, then try again.'
  }

  const host = hostOf({ server })
  const onTailscale = TAILSCALE_NAME.test(host)

  switch (problem) {
    case 'name':
      return onTailscale
        ? `This device does not know ${host}. Open Tailscale on this device and connect it.`
        : `This device does not know ${host}. Check the address.`
    case 'silent':
      return onTailscale
        ? `${host} does not answer. That computer may be asleep or switched off, or Tailscale is not connected there.`
        : `${host} does not answer. That computer may be asleep or switched off.`
    case 'stopped':
      return `${host} answers, but Othrys is not running there. Start Othrys on that computer.`
    case 'refused':
      return `Othrys does not allow the name ${host}. Open Settings › Access in Othrys on that computer.`
    case 'certificate':
      return `${host} has no valid certificate. Check the address.`
    default:
      return undefined
  }
}

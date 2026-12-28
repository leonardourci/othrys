export function platform() {
  const agent = navigator.userAgent

  if (agent.includes('Electron/')) {
    return agent.includes('Macintosh') ? 'mac-desktop' : 'desktop'
  }

  if (agent.includes('Android') && agent.includes('; wv)')) {
    return 'android'
  }

  return 'browser'
}

export function notificationPlatformHelp(): string | undefined {
  if (androidNotifications()) {
    return undefined
  }

  if (platform() !== 'browser') {
    return 'Open your HTTPS Othrys address in a browser to enable notifications.'
  }

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)

  if (ios && !matchMedia('(display-mode: standalone)').matches) {
    return 'Add Othrys to your Home Screen, open it there, then enable notifications.'
  }

  return undefined
}

export function androidNotifications() {
  const host = window as Window & { othrysNotifications?: { postMessage?: unknown } }

  return platform() === 'android' && false && typeof host.othrysNotifications?.postMessage === 'function'
}

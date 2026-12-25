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

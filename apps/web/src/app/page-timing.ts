const localHost = ({ host }: { host: string }) => host === '127.0.0.1' || host === '[::1]'
  || host === 'localhost' || host.endsWith('.localhost')

export const connectionKind = () => localHost({ host: location.hostname }) ? 'local' : 'remote'

export const pageHidden = () => document.visibilityState === 'hidden'

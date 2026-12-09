type NativeSurfaceState = {
  title: string
  message: string
  token?: string
  action?: string
  label?: string
}

declare global {
  interface Window {
    othrysNativeSurface?: NativeSurfaceState | null
  }
}

export {}

import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'app.othrys.mobile',
  appName: 'Othrys',
  webDir: '../.build/ui',
  android: { allowMixedContent: false },
}

export default config

import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.tbe.personalos',
  appName: 'tbe',
  webDir: 'dist',
  ios: {
    contentInset: 'never',
    backgroundColor: '#081020',
    allowsLinkPreview: false,
    preferredContentMode: 'mobile',
    scrollEnabled: true,
  },
}

export default config

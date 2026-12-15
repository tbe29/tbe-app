import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerMyLifeServiceWorker } from './services/pwa/pwaService'
import {
  applyAppearancePreferences,
  readAppearancePreferences,
} from './services/appearancePreferences'

applyAppearancePreferences(readAppearancePreferences())

if (import.meta.env.PROD) {
  void registerMyLifeServiceWorker()
}

const rootElement = document.getElementById('root')!

if (import.meta.env.DEV && __MYLIFE_ENABLE_TEST_HARNESS__) {
  void import('./testFixtures/mountTestApp').then(({ mountPhase4TestApp }) => {
    mountPhase4TestApp(rootElement)
  })
} else {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

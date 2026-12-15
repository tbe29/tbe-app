import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { registerMyLifeServiceWorker } from './services/pwa/pwaService'
import { applyAppearancePreferences, readAppearancePreferences } from './services/appearancePreferences'

applyAppearancePreferences(readAppearancePreferences())

if (import.meta.env.PROD) {
  void registerMyLifeServiceWorker()
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MyLifeRoot } from '../App'
import { Phase4TestVaultProvider } from './Phase4TestVaultProvider'

export function mountPhase4TestApp(rootElement: HTMLElement): void {
  createRoot(rootElement).render(
    <StrictMode>
      <Phase4TestVaultProvider>
        <MyLifeRoot />
      </Phase4TestVaultProvider>
    </StrictMode>
  )
}

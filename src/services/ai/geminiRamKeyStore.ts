/**
 * MyLife – Personal OS | Lightweight Dependency-Free RAM-Only Gemini Fallback Key Store
 *
 * Kept completely separate from `aiChatService` / Quest pipelines so `App.tsx`
 * can clear the transient RAM key on Vault lock without pulling heavy AI modules
 * into the main entry bundle.
 */

let ramFallbackKey = ''
const listeners = new Set<() => void>()

export function notifyGeminiConfigListeners(): void {
  for (const fn of listeners) fn()
}

export function subscribeGeminiProxyConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getRamGeminiFallbackKey(): string {
  return ramFallbackKey
}

export function hasRamGeminiFallbackKey(): boolean {
  return ramFallbackKey.trim().length > 0
}

export function setRamGeminiFallbackKey(rawKey: string): void {
  ramFallbackKey = rawKey.trim()
  notifyGeminiConfigListeners()
}

export function clearRamGeminiFallbackKey(): void {
  if (!ramFallbackKey) return
  ramFallbackKey = ''
  notifyGeminiConfigListeners()
}

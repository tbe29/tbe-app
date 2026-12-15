export async function loadPersonalProfile() { return { id: 'profile', displayName: 'Aoi Fixture', avatarDataUrl: '', updatedAt: '2026-12-10T00:00:00.000Z' } }
export async function savePersonalProfile(_repo: unknown, _key: unknown, profile: { displayName: string; avatarDataUrl?: string }) { return { id: 'profile', ...profile, updatedAt: new Date().toISOString() } }

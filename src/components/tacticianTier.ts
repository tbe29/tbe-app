/**
 * MyLife – Personal OS | TFT Tactician Tier Mapping (Standard / Legendary / Mythic / Prestige)
 */

export type TacticianTierId = 'standard' | 'legendary' | 'mythic' | 'prestige'

export interface TacticianTierMeta {
  readonly id: TacticianTierId
  readonly label: 'Standard' | 'Legendary' | 'Mythic' | 'Prestige'
  readonly viLabel: string
  readonly minLevel: number
  readonly color: string
  readonly glow: string
}

export function getTacticianTier(level: number): TacticianTierMeta {
  if (level >= 20) {
    return {
      id: 'prestige',
      label: 'Prestige',
      viLabel: 'Hàng Hiệu',
      minLevel: 20,
      color: '#f59e0b',
      glow: 'rgba(245, 158, 11, 0.48)',
    }
  }
  if (level >= 10) {
    return {
      id: 'mythic',
      label: 'Mythic',
      viLabel: 'Thần Thoại',
      minLevel: 10,
      color: '#c026d3',
      glow: 'rgba(192, 38, 211, 0.45)',
    }
  }
  if (level >= 5) {
    return {
      id: 'legendary',
      label: 'Legendary',
      viLabel: 'Huyền Thoại',
      minLevel: 5,
      color: '#2563eb',
      glow: 'rgba(37, 99, 235, 0.46)',
    }
  }
  return {
    id: 'standard',
    label: 'Standard',
    viLabel: 'Khởi Đầu',
    minLevel: 1,
    color: '#22c55e',
    glow: 'rgba(34, 197, 94, 0.42)',
  }
}

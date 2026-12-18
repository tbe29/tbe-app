/**
 * MyLife – Personal OS | TFT Hextech Vector Icon & Tier Emblem System
 *
 * Tuân thủ chuẩn ui-ux-pro-max:
 * - 100% vector SVG (không dùng emoji làm biểu tượng cấu trúc).
 * - Cấp độ Linh Thú (Standard / Legendary / Mythic / Prestige) theo bộ ngọc TFT.
 * - Biểu tượng Lõi Nâng Cấp (Bạc / Vàng / Kim Cương) theo nhánh Study / TFT / Life.
 * - Tất cả icon trang trí đều gắn `aria-hidden="true"`, chỉ biểu tượng đứng độc lập có nhãn.
 */

import type { QuestCategory } from '../domain/quest'
import type { QuestAugmentTier } from '../features/quest/questAugmentService'
import type { TacticianTierId } from './tacticianTier'

/**
 * 4 viên ngọc cấp độ Linh Thú chuẩn TFT:
 * - Standard: Ngọc lục bảo xanh lá
 * - Legendary: Tinh thể tam giác xanh dương
 * - Mythic: Sao 4 cánh tím rực
 * - Prestige: Ngôi sao 5 cánh vàng cam rực rỡ
 */
export function TacticianTierGem({
  tier,
  size = 20,
  className = '',
}: {
  tier: TacticianTierId
  size?: number
  className?: string
}) {
  const uid = `gem-${tier}`
  if (tier === 'standard') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className={`tft-tier-gem tft-tier-gem-standard ${className}`.trim()}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${uid}-bg`} x1="18%" y1="8%" x2="82%" y2="92%">
            <stop offset="0%" stopColor="#86efac" />
            <stop offset="48%" stopColor="#22c55e" />
            <stop offset="100%" stopColor="#15803d" />
          </linearGradient>
        </defs>
        <path
          d="M16 3C11 3 6.5 6.8 6 12.2L16 29L26 12.2C25.5 6.8 21 3 16 3Z"
          fill={`url(#${uid}-bg)`}
          stroke="#dcfce7"
          strokeWidth="1.2"
        />
        <path d="M16 8.5L11.5 13L16 21.5L20.5 13L16 8.5Z" fill="#bbf7d0" fillOpacity="0.65" />
      </svg>
    )
  }

  if (tier === 'legendary') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className={`tft-tier-gem tft-tier-gem-legendary ${className}`.trim()}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${uid}-bg`} x1="12%" y1="6%" x2="88%" y2="94%">
            <stop offset="0%" stopColor="#7dd3fc" />
            <stop offset="45%" stopColor="#2563eb" />
            <stop offset="100%" stopColor="#1d4ed8" />
          </linearGradient>
        </defs>
        <path
          d="M4.5 9.5C8.5 7 12.5 8.5 16 9.5C19.5 8.5 23.5 7 27.5 9.5C26 15.5 21 22.5 16 29C11 22.5 6 15.5 4.5 9.5Z"
          fill={`url(#${uid}-bg)`}
          stroke="#bae6fd"
          strokeWidth="1.2"
        />
        <path d="M10.5 12L16 14L21.5 12L16 22L10.5 12Z" fill="#e0f2fe" fillOpacity="0.72" />
      </svg>
    )
  }

  if (tier === 'mythic') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className={`tft-tier-gem tft-tier-gem-mythic ${className}`.trim()}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${uid}-bg`} x1="10%" y1="10%" x2="90%" y2="90%">
            <stop offset="0%" stopColor="#f0abfc" />
            <stop offset="50%" stopColor="#a855f7" />
            <stop offset="100%" stopColor="#7e22ce" />
          </linearGradient>
        </defs>
        <path
          d="M5 5L16 9.5L27 5L22.5 16L27 27L16 22.5L5 27L9.5 16L5 5Z"
          fill={`url(#${uid}-bg)`}
          stroke="#fae8ff"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path
          d="M16 9.5L19.8 16L16 22.5L12.2 16L16 9.5Z"
          fill="#fdf4ff"
          fillOpacity="0.82"
        />
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={`tft-tier-gem tft-tier-gem-prestige ${className}`.trim()}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="15%" y1="5%" x2="85%" y2="95%">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="45%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#dc2626" />
        </linearGradient>
      </defs>
      <path
        d="M16 2.5L20.1 10.7L29.2 12L22.6 18.4L24.2 27.5L16 23.2L7.8 27.5L9.4 18.4L2.8 12L11.9 10.7L16 2.5Z"
        fill={`url(#${uid}-bg)`}
        stroke="#fef9c3"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M16 8L18.4 12.8L23.6 13.6L19.8 17.3L20.7 22.4L16 20L11.3 22.4L12.2 17.3L8.4 13.6L13.6 12.8L16 8Z"
        fill="#fef9c3"
        fillOpacity="0.85"
      />
    </svg>
  )
}

/**
 * Biểu tượng Lõi Nâng Cấp chuẩn TFT 3 bậc:
 * - Bạc (Silver): ánh bạc thép xanh lạnh, đường nét sắc sảo.
 * - Vàng (Gold): vàng kim Hextech ấm rực.
 * - Kim Cương (Prismatic): lõi trắng ánh cầu vồng tím-lam phát sáng.
 */
export function AugmentTierEmblem({
  tier,
  category,
  size = 44,
}: {
  tier: QuestAugmentTier
  category: QuestCategory
  size?: number
}) {
  const gradId = `aug-emblem-${tier}-${category}`
  const ringStops =
    tier === 'silver'
      ? { a: '#e2e8f0', b: '#94a3b8', c: '#475569' }
      : tier === 'gold'
        ? { a: '#fef08a', b: '#e0b85c', c: '#9a6b24' }
        : { a: '#ffffff', b: '#c084fc', c: '#22d3ee' }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`tft-augment-emblem tft-augment-emblem-${tier}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={ringStops.a} />
          <stop offset="52%" stopColor={ringStops.b} />
          <stop offset="100%" stopColor={ringStops.c} />
        </linearGradient>
      </defs>

      {/* Outer stylized TFT swirl arc */}
      <path
        d="M12 10.5A18.5 18.5 0 0 0 11 36.8M36 10.5A18.5 18.5 0 0 1 37 36.8"
        fill="none"
        stroke={`url(#${gradId})`}
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      {/* Bottom pedestal arc */}
      <path
        d="M13 38.5C19.5 42 28.5 42 35 38.5"
        fill="none"
        stroke={`url(#${gradId})`}
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* Inner category crest */}
      {category === 'study' && (
        <g fill={`url(#${gradId})`}>
          <path d="M24 12L34 17.5L24 23L14 17.5L24 12Z" />
          <path
            d="M16 21.5V29.2C18.8 31.4 21.5 32.5 24 32.5C26.5 32.5 29.2 31.4 32 29.2V21.5L24 25.8L16 21.5Z"
            fillOpacity="0.88"
          />
          <circle cx="35.5" cy="12" r="1.8" />
        </g>
      )}

      {category === 'tft' && (
        <g fill={`url(#${gradId})`}>
          <path d="M24 9.5L27.5 19.5L35 16L29.5 31.5H18.5L13 16L20.5 19.5L24 9.5Z" />
          <rect x="17.5" y="33.2" width="13" height="2.6" rx="1.3" />
          <circle cx="24" cy="24.5" r="2.2" fill="#09111f" fillOpacity="0.65" />
        </g>
      )}

      {category === 'life' && (
        <g fill={`url(#${gradId})`}>
          <path d="M24 34.5C24 34.5 12.5 27.6 12.5 19.4C12.5 15.6 15.5 13 18.8 13C21 13 22.9 14.2 24 16C25.1 14.2 27 13 29.2 13C32.5 13 35.5 15.6 35.5 19.4C35.5 27.6 24 34.5 24 34.5Z" />
          <path
            d="M24 18.8V26.2M20.3 22.5H27.7"
            stroke="#09111f"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </g>
      )}

      {/* Corner sparkle for Prismatic tier */}
      {tier === 'prismatic' && (
        <path
          d="M38 7L39 10L42 11L39 12L38 15L37 12L34 11L37 10L38 7Z"
          fill="#ffffff"
        />
      )}
    </svg>
  )
}

/**
 * Biểu tượng UI đồng bộ (1.75px stroke, bo tròn, chuẩn ui-ux-pro-max không dùng emoji)
 */
export function UiIcon({
  name,
  size = 18,
  className = '',
}: {
  name:
    | 'lock'
    | 'sun'
    | 'moon'
    | 'user'
    | 'shield'
    | 'reroll'
    | 'check'
    | 'close'
    | 'chevron-down'
    | 'chevron-right'
    | 'chevron-left'
    | 'arrow-left'
    | 'sparkles'
    | 'book'
    | 'crown'
    | 'leaf'
    | 'trophy'
    | 'wallet'
    | 'tasks'
    | 'habit'
    | 'target'
    | 'journal'
    | 'calendar'
    | 'sliders'
    | 'download'
    | 'chart'
  size?: number
  className?: string
}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: `ui-svg-icon ${className}`.trim(),
    'aria-hidden': true as const,
  }

  switch (name) {
    case 'lock':
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2.5" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      )
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2.5 12h2M19.5 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      )
    case 'moon':
      return (
        <svg {...common}>
          <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.5 6.5 0 0 0 11 11Z" />
        </svg>
      )
    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
        </svg>
      )
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3l7.5 3.2v5.8c0 4.6-3.1 7.9-7.5 9.2-4.4-1.3-7.5-4.6-7.5-9.2V6.2L12 3Z" />
          <path d="M12 8.5v5.5M9.5 11.2h5" />
        </svg>
      )
    case 'reroll':
      return (
        <svg {...common}>
          <path d="M20 11a8 8 0 0 0-14.2-4.8L4 8" />
          <path d="M4 4v4h4" />
          <path d="M4 13a8 8 0 0 0 14.2 4.8L20 16" />
          <path d="M20 20v-4h-4" />
        </svg>
      )
    case 'check':
      return (
        <svg {...common}>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )
    case 'close':
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      )
    case 'chevron-down':
      return (
        <svg {...common}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      )
    case 'chevron-right':
      return (
        <svg {...common}>
          <path d="M9 6l6 6-6 6" />
        </svg>
      )
    case 'chevron-left':
      return (
        <svg {...common}>
          <path d="M15 6l-6 6 6 6" />
        </svg>
      )
    case 'arrow-left':
      return (
        <svg {...common}>
          <path d="M19 12H5" />
          <path d="M11 6l-6 6 6 6" />
        </svg>
      )
    case 'wallet':
      return (
        <svg {...common}>
          <rect x="3" y="6" width="18" height="13" rx="2.5" />
          <path d="M16 12.5h5" />
          <circle cx="16.5" cy="12.5" r="0.8" fill="currentColor" />
        </svg>
      )
    case 'tasks':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="2.5" />
          <path d="M8.5 12l2.2 2.2L15.8 9" />
        </svg>
      )
    case 'habit':
      return (
        <svg {...common}>
          <path d="M17 2l4 4-4 4" />
          <path d="M3 11V9a3 3 0 0 1 3-3h15" />
          <path d="M7 22l-4-4 4-4" />
          <path d="M21 13v2a3 3 0 0 1-3 3H3" />
        </svg>
      )
    case 'target':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4.5" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" />
        </svg>
      )
    case 'journal':
      return (
        <svg {...common}>
          <path d="M6 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
          <path d="M9 8h6M9 12h6M9 16h4" />
        </svg>
      )
    case 'calendar':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M8 3v4M16 3v4M3 10h18" />
        </svg>
      )
    case 'sliders':
      return (
        <svg {...common}>
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="9" cy="7" r="2" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <circle cx="15" cy="12" r="2" />
          <line x1="4" y1="17" x2="20" y2="17" />
          <circle cx="10" cy="17" r="2" />
        </svg>
      )
    case 'download':
      return (
        <svg {...common}>
          <path d="M12 4v11" />
          <path d="M7.5 11.5L12 16l4.5-4.5" />
          <path d="M4 20h16" />
        </svg>
      )
    case 'chart':
      return (
        <svg {...common}>
          <path d="M4 19h16" />
          <path d="M7 16v-5" />
          <path d="M12 16V7" />
          <path d="M17 16v-8" />
        </svg>
      )
    case 'sparkles':
      return (
        <svg {...common}>
          <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" />
          <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" />
        </svg>
      )
    case 'book':
      return (
        <svg {...common}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z" />
          <path d="M8 7.5h8M8 11.5h6" />
        </svg>
      )
    case 'crown':
      return (
        <svg {...common}>
          <path d="M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4L3 18Z" />
        </svg>
      )
    case 'leaf':
      return (
        <svg {...common}>
          <path d="M19 4C11 4 5 9.5 5 17.5V20h2.5C15.5 20 20 14 20 5.5V4h-1Z" />
          <path d="M5 20c3-4 6.5-7 11-9.5" />
        </svg>
      )
    case 'trophy':
      return (
        <svg {...common}>
          <path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" />
          <path d="M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3" />
          <path d="M12 14v4M8.5 20h7" />
        </svg>
      )
  }
}

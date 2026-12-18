/**
 * MyLife – Personal OS | Unified Ambient Backdrop
 *
 * Hỗ trợ 3 chế độ nền chạy 100% cục bộ / offline PWA:
 * 1. 'hextech' (mặc định): Arcane Hextech Night Sky / Anime Daylight Sky.
 * 2. 'collage': Anime Graphic Collage (xanh navy + viền nét đứt vàng + lưới ô ly nghiêng
 *    + chữ nền lặp + góc ngắm cyan + hoa anh đào & sao sáng anime).
 * 3. 'custom': Ảnh nền tự chọn của người dùng, hiển thị chuẩn khung dọc 430px trên PC
 *    kèm lớp phản chiếu mờ dịu ở hai bên viền và full-screen trên iPhone.
 */

import {
  isValidWallpaperDataUrl,
  sanitizeCollageWatermark,
  type BackgroundMode,
} from '../services/backgroundPreferences'

export interface ArcaneHextechBackdropProps {
  mode?: BackgroundMode
  wallpaperDataUrl?: string | null
  collageWord?: string | null
}

function AnimeCollageBackdrop({ collageWord }: { collageWord?: string | null }) {
  const word = sanitizeCollageWatermark(collageWord)
  const repeatLine = `${word}  ·  ${word}  ·  ${word}`

  return (
    <div className="arcane-bg-root collage-bg-root" aria-hidden="true">
      {/* Outer PC desktop ambient navy tone matching the collage poster */}
      <div className="collage-bg-outer" />

      {/* Centered 430px phone-ratio collage poster stage (full-screen on mobile) */}
      <div className="wallpaper-stage-frame collage-stage-frame">
        <div className="collage-stage-canvas">
          <svg
            className="collage-bg-svg"
            viewBox="0 0 430 932"
            preserveAspectRatio="xMidYMid slice"
          >
            <defs>
              <pattern
                id="collage-graph-grid"
                width="26"
                height="26"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 26 0 L 0 0 0 26"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                />
              </pattern>

              <pattern
                id="collage-halftone"
                width="14"
                height="14"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="3" cy="3" r="1.2" fill="currentColor" opacity="0.22" />
              </pattern>

              <clipPath id="collage-tilted-band-clip">
                <polygon points="-40,152 470,256 470,796 -40,692" />
              </clipPath>
            </defs>

            {/* Subtle anime halftone dots in navy top & bottom corners */}
            <rect
              width="430"
              height="932"
              fill="url(#collage-halftone)"
              className="collage-halftone-layer"
            />

            {/* Tilted central graph-paper magazine band */}
            <g clipPath="url(#collage-tilted-band-clip)">
              <rect
                x="-40"
                y="110"
                width="520"
                height="720"
                className="collage-band-fill"
              />
              <g transform="rotate(11.5 215 470)">
                <rect
                  x="-120"
                  y="40"
                  width="670"
                  height="840"
                  fill="url(#collage-graph-grid)"
                  className="collage-grid-lines"
                />
                {/* Repeated bold & outlined diagonal magazine typography */}
                <g className="collage-typo-group">
                  <text x="-48" y="246" className="collage-typo-solid">
                    {repeatLine}
                  </text>
                  <text x="-84" y="316" className="collage-typo-outline">
                    {repeatLine}
                  </text>
                  <text x="-28" y="388" className="collage-typo-solid">
                    {repeatLine}
                  </text>
                  <text x="-96" y="460" className="collage-typo-outline">
                    {repeatLine}
                  </text>
                  <text x="-42" y="532" className="collage-typo-solid">
                    {repeatLine}
                  </text>
                  <text x="-78" y="604" className="collage-typo-outline">
                    {repeatLine}
                  </text>
                  <text x="-22" y="676" className="collage-typo-solid">
                    {repeatLine}
                  </text>
                </g>
              </g>
            </g>

            {/* Signature golden-yellow dashed diagonal bars (top & bottom of tilted band) */}
            <line
              x1="-30"
              y1="142"
              x2="465"
              y2="244"
              className="collage-yellow-dash"
            />
            <line
              x1="-30"
              y1="704"
              x2="465"
              y2="806"
              className="collage-yellow-dash"
            />

            {/* Accent diagonal mini-stripe in top-right header zone */}
            <line
              x1="196"
              y1="168"
              x2="452"
              y2="220"
              className="collage-yellow-dash-thin"
            />

            {/* Signature Cyan Anime Viewfinder Corner Brackets */}
            <g className="collage-cyan-brackets" fill="none" strokeLinecap="round" strokeLinejoin="round">
              <path d="M 38 264 L 38 232 L 70 238" />
              <path d="M 358 296 L 390 302 L 384 334" />
              <path d="M 46 610 L 40 642 L 72 648" />
              <path d="M 354 670 L 386 676 L 386 644" />
            </g>

            {/* Subtle anime sparkle stars & crimson blossom accents */}
            <g className="collage-accents">
              <path
                className="arcane-star arcane-star-a collage-sparkle"
                d="M66 94L68.5 101.5L76 104L68.5 106.5L66 114L63.5 106.5L56 104L63.5 101.5Z"
              />
              <path
                className="arcane-star arcane-star-b collage-sparkle"
                d="M366 122L368 128L374 130L368 132L366 138L364 132L358 130L364 128Z"
              />
              <path
                className="arcane-star arcane-star-c collage-sparkle"
                d="M352 848L354.2 854.2L360.5 856.5L354.2 858.8L352 865L349.8 858.8L343.5 856.5L349.8 854.2Z"
              />
              {/* Soft Sakura petal dots */}
              <circle cx="52" cy="816" r="10" className="collage-sakura-petal" />
              <circle cx="64" cy="824" r="6" className="collage-sakura-petal" />
              <circle cx="378" cy="170" r="5" className="collage-sakura-petal" />
            </g>
          </svg>
        </div>

        {/* User-controlled dim & edge readability veil */}
        <div className="wallpaper-stage-scrim collage-stage-scrim" />
      </div>
    </div>
  )
}

function CustomWallpaperBackdrop({ dataUrl }: { dataUrl: string }) {
  return (
    <div className="arcane-bg-root wallpaper-bg-root" aria-hidden="true">
      {/* Soft blurred ambient mirror filling desktop wide margins without stretching */}
      <div className="wallpaper-ambient-mirror">
        <img
          className="wallpaper-ambient-img"
          src={dataUrl}
          alt=""
          decoding="async"
        />
        <div className="wallpaper-ambient-veil" />
      </div>

      {/* Crisp portrait-matched wallpaper stage centered inside the 430px app shell */}
      <div className="wallpaper-stage-frame">
        <img
          className="wallpaper-stage-img"
          src={dataUrl}
          alt=""
          decoding="async"
        />
        <div className="wallpaper-stage-scrim" />
      </div>
    </div>
  )
}

export function ArcaneHextechBackdrop({
  mode = 'hextech',
  wallpaperDataUrl = null,
  collageWord = null,
}: ArcaneHextechBackdropProps = {}) {
  if (mode === 'custom' && isValidWallpaperDataUrl(wallpaperDataUrl)) {
    return <CustomWallpaperBackdrop dataUrl={wallpaperDataUrl} />
  }

  if (mode === 'collage') {
    return <AnimeCollageBackdrop collageWord={collageWord} />
  }

  return (
    <div className="arcane-bg-root" aria-hidden="true">
      {/* Soft nebula / daylight sky atmospheric glows */}
      <div className="arcane-bg-aurora arcane-bg-aurora-cyan" />
      <div className="arcane-bg-aurora arcane-bg-aurora-violet" />
      <div className="arcane-bg-aurora arcane-bg-aurora-gold" />

      {/* Subtle Hextech Carousel Hexagonal Constellation Grid & Celestial Rings */}
      <svg
        className="arcane-bg-hex-svg"
        viewBox="0 0 430 932"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <pattern
            id="arcane-hex-lattice"
            width="56"
            height="48.5"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M14 0L42 0L56 24.25L42 48.5L14 48.5L0 24.25Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.75"
            />
            <circle cx="14" cy="0" r="1.15" fill="currentColor" opacity="0.65" />
            <circle cx="42" cy="48.5" r="1.15" fill="currentColor" opacity="0.55" />
          </pattern>
          <radialGradient id="arcane-hex-mask-grad" cx="50%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#ffffff" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0.06" />
          </radialGradient>
          <mask id="arcane-hex-fade">
            <rect width="430" height="932" fill="url(#arcane-hex-mask-grad)" />
          </mask>
        </defs>

        {/* Hexagonal floor/sky lattice faded gracefully outward */}
        <rect
          width="430"
          height="932"
          fill="url(#arcane-hex-lattice)"
          mask="url(#arcane-hex-fade)"
          className="arcane-hex-pattern-layer"
        />

        {/* Piltover / Arcane delicate celestial rings in upper sky */}
        <g className="arcane-celestial-rings" fill="none">
          <circle cx="348" cy="118" r="126" stroke="currentColor" strokeWidth="0.7" strokeDasharray="4 6" opacity="0.42" />
          <circle cx="348" cy="118" r="88" stroke="currentColor" strokeWidth="0.85" opacity="0.34" />
          <circle cx="72" cy="760" r="142" stroke="currentColor" strokeWidth="0.65" strokeDasharray="3 8" opacity="0.28" />
        </g>

        {/* Crisp 4-point Anime Starlight Sparkles */}
        <g className="arcane-anime-stars">
          <path
            className="arcane-star arcane-star-a"
            d="M74 96L76.2 102.5L82.5 104.5L76.2 106.5L74 113L71.8 106.5L65.5 104.5L71.8 102.5Z"
          />
          <path
            className="arcane-star arcane-star-b"
            d="M352 174L353.8 179.2L359 181L353.8 182.8L352 188L350.2 182.8L345 181L350.2 179.2Z"
          />
          <path
            className="arcane-star arcane-star-c"
            d="M204 62L205.5 66.5L210 68L205.5 69.5L204 74L202.5 69.5L198 68L202.5 66.5Z"
          />
          <path
            className="arcane-star arcane-star-a"
            d="M376 520L378 525.5L383.5 527.5L378 529.5L376 535L374 529.5L368.5 527.5L374 525.5Z"
          />
          <path
            className="arcane-star arcane-star-b"
            d="M54 612L55.6 616.5L60 618L55.6 619.5L54 624L52.4 619.5L48 618L52.4 616.5Z"
          />
          <circle className="arcane-star-dot arcane-star-c" cx="128" cy="146" r="1.5" />
          <circle className="arcane-star-dot arcane-star-a" cx="298" cy="88" r="1.3" />
          <circle className="arcane-star-dot arcane-star-b" cx="46" cy="310" r="1.4" />
          <circle className="arcane-star-dot arcane-star-c" cx="388" cy="340" r="1.6" />
          <circle className="arcane-star-dot arcane-star-a" cx="272" cy="690" r="1.5" />
          <circle className="arcane-star-dot arcane-star-b" cx="116" cy="790" r="1.3" />
        </g>
      </svg>

      {/* Ultra-light drifting Arcane magic motes (GPU transform/opacity only) */}
      <div className="arcane-motes-layer">
        <span className="arcane-mote arcane-mote-1" />
        <span className="arcane-mote arcane-mote-2" />
        <span className="arcane-mote arcane-mote-3" />
        <span className="arcane-mote arcane-mote-4" />
        <span className="arcane-mote arcane-mote-5" />
        <span className="arcane-mote arcane-mote-6" />
      </div>
    </div>
  )
}

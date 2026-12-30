/**
 * tbe / MyLife – Personal OS | 2-Step TFT Augment Selection Modal
 *
 * Trải nghiệm Chọn Lõi 2 bước gọn sạch, tối ưu vuốt chạm 1 tay trên iPhone:
 * - Bước 1 (Chọn Chủ Đề): 3 thẻ chủ đề lớn mang phong cách Lõi TFT (Học tập · TFT · Đời sống).
 * - Bước 2 (Chọn Lõi): Lật mượt sang 3 Lõi gọn gàng đúng chủ đề & đúng bậc (Bạc / Vàng / Kim Cương),
 *   kèm nút `← Đổi chủ đề`, đổi lại miễn phí 1 lượt/lá (0₫) và âm thanh Web Audio TFT/LMHT.
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { AugmentTierEmblem, UiIcon } from '../../components/TftVisualIcons'
import type { QuestCategory } from '../../domain/quest'
import { playSoundEffect } from '../../services/soundEngine'
import {
  evaluateEdgeSwipeMove,
  evaluateEdgeSwipeRelease,
  isStandalonePwaDisplay,
  isTouchInLeftEdgeZone,
  type EdgeSwipeAxisLock,
} from '../../utils/edgeSwipeBack'
import {
  createSameTierAugmentRound,
  QUEST_AUGMENT_TIER_META,
  rerollQuestAugmentSlot,
  type AugmentStageCode,
  type QuestAugmentBoard,
  type QuestAugmentCard,
  type QuestAugmentTier,
  type QuestAugmentVaultContext,
} from './questAugmentService'

const CATEGORY_LABEL: Record<QuestCategory, string> = {
  study: 'Học tập',
  tft: 'TFT',
  life: 'Đời sống',
}

interface TopicCardSpec {
  readonly id: QuestCategory
  readonly label: string
  readonly badge: string
  readonly subtitleByTier: Readonly<Record<QuestAugmentTier, string>>
}

const TOPIC_CARDS: readonly [TopicCardSpec, TopicCardSpec, TopicCardSpec] = [
  {
    id: 'study',
    label: 'Học tập',
    badge: 'Tri thức',
    subtitleByTier: {
      silver: 'Ôn ngắn & ghi ý chính (20p)',
      gold: 'Phiên học tập trung (35p)',
      prismatic: 'Học sâu & chinh phục bài lớn (60p)',
    },
  },
  {
    id: 'tft',
    label: 'TFT',
    badge: 'Chiến thuật',
    subtitleByTier: {
      silver: 'Xem meta, giải đấu & đội hình',
      gold: 'Chơi 2 game tập trung thực chiến',
      prismatic: 'Thử thách Top 1 & leo bậc rank',
    },
  },
  {
    id: 'life',
    label: 'Đời sống',
    badge: 'Kỷ luật',
    subtitleByTier: {
      silver: 'Gọn nhẹ & nạp năng lượng (15p)',
      gold: 'Thể thao, việc chính & thói quen',
      prismatic: 'Cột mốc lớn & bứt phá 60p',
    },
  },
]

type SlotIdx = 0 | 1 | 2
type DeckOrder = readonly [SlotIdx, SlotIdx, SlotIdx]

function useIsCompactDeckViewport(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia('(max-width: 719px)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mq = window.matchMedia('(max-width: 719px)')
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  return compact
}

export interface TftAugmentModalProps {
  readonly open: boolean
  readonly stageCode: AugmentStageCode
  readonly tier: QuestAugmentTier
  readonly context: QuestAugmentVaultContext
  readonly busy: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSelectCard: (card: QuestAugmentCard) => Promise<boolean>
}

export function TftAugmentModal({
  open,
  stageCode,
  tier,
  context,
  busy,
  error,
  onClose,
  onSelectCard,
}: TftAugmentModalProps) {
  const isCompactDeck = useIsCompactDeckViewport()
  const [selectedTopic, setSelectedTopic] = useState<QuestCategory | null>(null)
  const [board, setBoard] = useState<QuestAugmentBoard | null>(null)
  const [flippingSlot, setFlippingSlot] = useState<SlotIdx | null>(null)
  const [lockingOptionId, setLockingOptionId] = useState<string | null>(null)

  // Stacked Card Deck state (iPhone / compact view)
  const [deckOrder, setDeckOrder] = useState<DeckOrder>([0, 1, 2])
  const [dragX, setDragX] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [flyDir, setFlyDir] = useState<'left' | 'right' | null>(null)
  const dragStartRef = useRef<{
    x: number
    y: number
    time: number
    pointerId: number
    axisLocked: 'none' | 'x' | 'y'
  } | null>(null)

  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const modalStageRef = useRef<HTMLDivElement | null>(null)
  const modalEdgeSwipeRef = useRef<{
    startX: number
    startY: number
    startTime: number
    stageWidth: number
    axisLock: EdgeSwipeAxisLock
  } | null>(null)
  const flipTimerRef = useRef<number | null>(null)
  const flyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    const rafId = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && lockingOptionId === null) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, lockingOptionId, onClose])

  useEffect(() => {
    return () => {
      if (flipTimerRef.current !== null) window.clearTimeout(flipTimerRef.current)
      if (flyTimerRef.current !== null) window.clearTimeout(flyTimerRef.current)
    }
  }, [])

  if (!open) return null

  const tierMeta = QUEST_AUGMENT_TIER_META[tier]
  const isInteracting = busy || lockingOptionId !== null

  const handleChooseTopic = (topicId: QuestCategory) => {
    if (isInteracting) return
    playSoundEffect('topicSelect')
    setFlippingSlot(null)
    setDeckOrder([0, 1, 2])
    setDragX(0)
    setFlyDir(null)
    setSelectedTopic(topicId)
    setBoard(
      createSameTierAugmentRound({
        tier,
        stageCode,
        focus: { topic: topicId },
        context,
      })
    )
  }

  const handleBackToTopics = () => {
    if (isInteracting) return
    setFlippingSlot(null)
    setDragX(0)
    setFlyDir(null)
    setSelectedTopic(null)
    setBoard(null)
  }

  const handleModalTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (isInteracting || event.touches.length !== 1) {
      modalEdgeSwipeRef.current = null
      return
    }
    const target = event.target as HTMLElement | null
    // Keep horizontal card deck swipes dedicated to card cycling on Step 2
    if (target?.closest('.tft-deck-stage, input, textarea, select')) {
      modalEdgeSwipeRef.current = null
      return
    }
    const touch = event.touches[0]
    const rect = modalStageRef.current?.getBoundingClientRect()
    const shellLeftOffset = rect ? Math.max(0, rect.left) : 0
    const stageWidth = rect && rect.width > 0 ? rect.width : 360
    if (
      !isTouchInLeftEdgeZone(touch.clientX, {
        shellLeftOffset,
        isStandalonePwa: isStandalonePwaDisplay(
          typeof window !== 'undefined' ? window : null
        ),
      })
    ) {
      modalEdgeSwipeRef.current = null
      return
    }
    modalEdgeSwipeRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: performance.now(),
      stageWidth,
      axisLock: 'pending',
    }
  }

  const handleModalTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const g = modalEdgeSwipeRef.current
    if (!g || isInteracting || event.touches.length !== 1) return
    const touch = event.touches[0]
    const res = evaluateEdgeSwipeMove({
      startX: g.startX,
      startY: g.startY,
      currentX: touch.clientX,
      currentY: touch.clientY,
      shellWidth: g.stageWidth,
      currentLock: g.axisLock,
    })
    g.axisLock = res.axisLock
    const stageEl = modalStageRef.current
    if (res.axisLock === 'rejected') {
      modalEdgeSwipeRef.current = null
      if (stageEl) {
        stageEl.style.transition = ''
        stageEl.style.transform = ''
      }
      return
    }
    if (res.axisLock === 'horizontal' && stageEl) {
      stageEl.style.transition = 'none'
      stageEl.style.transform = `translate3d(${res.translateX}px, 0, 0)`
    }
  }

  const handleModalTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const g = modalEdgeSwipeRef.current
    modalEdgeSwipeRef.current = null
    const stageEl = modalStageRef.current
    if (!g || g.axisLock !== 'horizontal' || event.changedTouches.length === 0) {
      if (stageEl) {
        stageEl.style.transition = ''
        stageEl.style.transform = ''
      }
      return
    }
    const endTouch = event.changedTouches[0]
    const release = evaluateEdgeSwipeRelease({
      startX: g.startX,
      endX: endTouch.clientX,
      elapsedMs: performance.now() - g.startTime,
      shellWidth: g.stageWidth,
      axisLock: g.axisLock,
    })
    if (stageEl) {
      stageEl.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
      stageEl.style.transform = 'translate3d(0px, 0, 0)'
      window.setTimeout(() => {
        if (stageEl) {
          stageEl.style.transition = ''
          stageEl.style.transform = ''
        }
      }, 225)
    }
    if (release.committed) {
      if (selectedTopic !== null) {
        handleBackToTopics()
      } else {
        onClose()
      }
    }
  }

  const handleRerollSlot = (slotIndex: SlotIdx) => {
    if (isInteracting || !board) return
    const slot = board.slots[slotIndex]
    if (!slot || slot.rerollsRemaining <= 0) return

    playSoundEffect('reroll')
    if (flipTimerRef.current !== null) {
      window.clearTimeout(flipTimerRef.current)
    }
    setFlippingSlot(slotIndex)
    setBoard((prev) => (prev ? rerollQuestAugmentSlot(prev, slotIndex).board : prev))
    flipTimerRef.current = window.setTimeout(() => {
      setFlippingSlot((curr) => (curr === slotIndex ? null : curr))
    }, 360)
  }

  const handleSelectCard = async (card: QuestAugmentCard) => {
    if (isInteracting) return
    playSoundEffect('augmentLock', { tier: card.tier })
    setLockingOptionId(card.optionId)
    const ok = await onSelectCard(card)
    if (!ok) {
      setLockingOptionId(null)
    }
  }

  // Rotate top card to bottom of the stack (`left` = next card; `right` = previous card)
  const cycleDeck = (direction: 'left' | 'right') => {
    if (isInteracting || flyDir !== null) return
    playSoundEffect('cardSwipe')
    if (flyTimerRef.current !== null) window.clearTimeout(flyTimerRef.current)
    setFlyDir(direction)
    setDragX(0)
    setIsDragging(false)
    flyTimerRef.current = window.setTimeout(() => {
      setDeckOrder((prev) =>
        direction === 'left'
          ? [prev[1], prev[2], prev[0]]
          : [prev[2], prev[0], prev[1]]
      )
      setFlyDir(null)
    }, 185)
  }

  const bringSlotToFront = (targetSlot: SlotIdx) => {
    if (isInteracting || flyDir !== null || deckOrder[0] === targetSlot) return
    playSoundEffect('cardSwipe')
    const rest = ([0, 1, 2] as const).filter((idx) => idx !== targetSlot)
    setDeckOrder([targetSlot, rest[0], rest[1]])
  }

  const handleDeckPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (isInteracting || flyDir !== null) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, input, a')) return
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      time: performance.now(),
      pointerId: event.pointerId,
      axisLocked: 'none',
    }
    setIsDragging(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointer events in tests may not support capture
    }
  }

  const handleDeckPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current
    if (!start || !isDragging) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y

    if (start.axisLocked === 'none' && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      start.axisLocked = Math.abs(dx) >= Math.abs(dy) * 0.9 ? 'x' : 'y'
    }
    if (start.axisLocked === 'y') return

    setDragX(Math.max(-190, Math.min(190, dx)))
  }

  const finishDeckDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current
    dragStartRef.current = null
    if (!start) return
    try {
      event.currentTarget.releasePointerCapture(start.pointerId)
    } catch {
      // Ignore if not captured
    }
    const dx = event.clientX - start.x
    const elapsedMs = Math.max(16, performance.now() - start.time)
    const velocityPxPerMs = Math.abs(dx) / elapsedMs
    setIsDragging(false)

    if (start.axisLocked !== 'y' && (Math.abs(dx) >= 38 || (Math.abs(dx) >= 22 && velocityPxPerMs > 0.34))) {
      cycleDeck(dx < 0 ? 'left' : 'right')
    } else {
      setDragX(0)
    }
  }

  const topSlotIdx = deckOrder[0]
  const topSlot = board ? board.slots[topSlotIdx] : null
  const topCard = topSlot ? topSlot.current : null

  const modalNode = (
    <div
      className={`tft-modal-backdrop tft-modal-tier-${tier}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="tft-augment-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isInteracting) {
          onClose()
        }
      }}
    >
      <div
        ref={modalStageRef}
        className={
          isCompactDeck
            ? 'tft-modal-stage tft-modal-stage-deck'
            : 'tft-modal-stage'
        }
        onTouchStart={handleModalTouchStart}
        onTouchMove={handleModalTouchMove}
        onTouchEnd={handleModalTouchEnd}
        onTouchCancel={() => {
          modalEdgeSwipeRef.current = null
          if (modalStageRef.current) {
            modalStageRef.current.style.transition = ''
            modalStageRef.current.style.transform = ''
          }
        }}
      >
        <header className="tft-modal-header">
          <div className="tft-modal-title-group">
            <span className={`tft-stage-kicker tft-stage-kicker-${tier}`}>
              GIAI ĐOẠN {stageCode} · {tierMeta.label.toUpperCase()}
            </span>
            <h2 id="tft-augment-modal-title" className="tft-modal-title">
              {selectedTopic === null
                ? 'Chọn Chủ Đề Lõi'
                : `Chọn 1 Lõi ${CATEGORY_LABEL[selectedTopic]}`}
            </h2>
          </div>

          <div className="tft-modal-header-actions">
            {selectedTopic !== null && (
              <button
                type="button"
                className="tft-topic-back-btn"
                onClick={handleBackToTopics}
                disabled={isInteracting}
                aria-label="Quay lại chọn chủ đề"
              >
                <UiIcon name="arrow-left" size={15} />
                <span>Chủ đề</span>
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              className="tft-modal-close-btn"
              onClick={onClose}
              disabled={isInteracting}
              aria-label="Đóng cửa sổ chọn Lõi"
            >
              <UiIcon name="close" size={20} />
            </button>
          </div>
        </header>

        <div className="tft-hex-divider" aria-hidden="true">
          <span className="tft-hex-divider-line" />
          <span className={`tft-hex-divider-diamond tft-hex-divider-${tier}`} />
          <span className="tft-hex-divider-line" />
        </div>

        {error && (
          <div className="vault-error-banner" role="alert">
            {error}
          </div>
        )}

        {/* STEP 1: 3 Augment-Style Topic Cards (Học tập · TFT · Đời sống) */}
        {selectedTopic === null || !board ? (
          <div
            className={
              isCompactDeck
                ? 'tft-topic-cards-stack tft-step-enter'
                : 'tft-topic-cards-grid tft-step-enter'
            }
            role="list"
            aria-label="Chọn 1 trong 3 chủ đề để mở Lõi tương ứng"
          >
            {TOPIC_CARDS.map((topicCard) => (
              <button
                key={topicCard.id}
                type="button"
                role="listitem"
                className={[
                  'tft-augment-card',
                  'tft-topic-choice-card',
                  `tft-augment-card-${tier}`,
                ].join(' ')}
                onClick={() => handleChooseTopic(topicCard.id)}
                disabled={isInteracting}
              >
                <div className="tft-topic-choice-emblem">
                  <AugmentTierEmblem
                    tier={tier}
                    category={topicCard.id}
                    size={isCompactDeck ? 46 : 56}
                  />
                </div>
                <div className="tft-topic-choice-body">
                  <div className="tft-topic-choice-head">
                    <span className="tft-topic-choice-title">{topicCard.label}</span>
                    <span className={`tft-tier-badge tft-tier-badge-${tier}`}>
                      {topicCard.badge}
                    </span>
                  </div>
                  <p className="tft-topic-choice-desc">
                    {topicCard.subtitleByTier[tier]}
                  </p>
                </div>
                <span className="tft-topic-choice-arrow" aria-hidden="true">
                  <UiIcon name="chevron-right" size={18} />
                </span>
              </button>
            ))}
          </div>
        ) : isCompactDeck && topSlot && topCard ? (
          /* STEP 2 (iPhone / Mobile): Tactile Stacked 3-Card Deck + Fixed Thumb Controls */
          <div className="tft-deck-wrapper tft-step-enter">
            <div
              className="tft-deck-stage"
              role="region"
              aria-label={`Xấp thẻ bài 3 Lõi ${CATEGORY_LABEL[selectedTopic]} (${topSlotIdx + 1}/3). Vuốt ngang hoặc bấm mũi tên để chuyển thẻ.`}
              onPointerDown={handleDeckPointerDown}
              onPointerMove={handleDeckPointerMove}
              onPointerUp={finishDeckDrag}
              onPointerCancel={finishDeckDrag}
            >
              {[...deckOrder].reverse().map((slotIdx) => {
                const slot = board.slots[slotIdx]
                const card = slot.current
                const depth = deckOrder.indexOf(slotIdx)
                const isFront = depth === 0
                const isFlipping = isFront && flippingSlot === slotIdx
                const isLocking = isFront && lockingOptionId === card.optionId
                const dragStyle: (CSSProperties & { '--holo-shift'?: string }) | undefined =
                  isFront && isDragging && dragX !== 0
                    ? {
                        transform: `translate3d(${dragX}px, ${(-Math.abs(dragX) * 0.04).toFixed(1)}px, 0) rotate(${(dragX * 0.05).toFixed(2)}deg)`,
                        transition: 'none',
                        '--holo-shift': `${Math.max(-42, Math.min(42, dragX * 0.42)).toFixed(1)}%`,
                      }
                    : undefined

                return (
                  <article
                    key={`deck_slot_${slotIdx}`}
                    aria-hidden={!isFront}
                    style={dragStyle}
                    className={[
                      'tft-augment-card',
                      'tft-deck-card',
                      `tft-augment-card-${card.tier}`,
                      `tft-deck-depth-${depth}`,
                      isFront && flyDir === 'left' ? 'tft-deck-fly-left' : '',
                      isFront && flyDir === 'right' ? 'tft-deck-fly-right' : '',
                      isFlipping ? 'tft-augment-flipping' : '',
                      isLocking ? 'tft-augment-locking' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div className="tft-deck-card-head">
                      <span className="tft-deck-index-tag">
                        Lá {slotIdx + 1}/3
                      </span>
                      <div className="tft-augment-meta-pills">
                        <span className={`tft-tier-badge tft-tier-badge-${card.tier}`}>
                          {CATEGORY_LABEL[card.category]}
                        </span>
                        <span className="tft-xp-badge">+{card.previewXp} XP</span>
                      </div>
                    </div>

                    <div className="tft-augment-emblem-wrap tft-deck-emblem">
                      <AugmentTierEmblem
                        tier={card.tier}
                        category={card.category}
                        size={48}
                      />
                    </div>

                    <h3 className="tft-augment-title">{card.title}</h3>
                    <p className="tft-augment-desc">{card.description}</p>

                    <ul className="tft-augment-criteria">
                      {card.acceptanceCriteria.slice(0, 2).map((criterion, idx) => (
                        <li key={`${card.optionId}_dc_${idx}`}>{criterion}</li>
                      ))}
                    </ul>
                  </article>
                )
              })}
            </div>

            {/* Deck Pager: <  1/3 · 2/3 · 3/3  > */}
            <div className="tft-deck-pager" aria-label="Chuyển thẻ trong xấp 3 Lõi">
              <button
                type="button"
                className="tft-deck-arrow-btn"
                onClick={() => cycleDeck('right')}
                disabled={isInteracting || flyDir !== null}
                aria-label="Lật thẻ trước"
              >
                <UiIcon name="chevron-left" size={18} />
              </button>

              <div className="tft-deck-dots" role="tablist" aria-label="Chọn nhanh 1 trong 3 lá Lõi">
                {([0, 1, 2] as const).map((idx) => (
                  <button
                    key={`dot_${idx}`}
                    type="button"
                    role="tab"
                    aria-selected={topSlotIdx === idx}
                    className={
                      topSlotIdx === idx
                        ? `tft-deck-dot tft-deck-dot-active tft-deck-dot-${tier}`
                        : 'tft-deck-dot'
                    }
                    onClick={() => bringSlotToFront(idx)}
                    disabled={isInteracting}
                  >
                    {idx + 1}/3
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="tft-deck-arrow-btn"
                onClick={() => cycleDeck('left')}
                disabled={isInteracting || flyDir !== null}
                aria-label="Đẩy thẻ hiện tại xuống dưới và xem thẻ kế tiếp"
              >
                <UiIcon name="chevron-right" size={18} />
              </button>
            </div>

            {/* Fixed 1-Thumb Action Bar */}
            <div className="tft-deck-action-bar">
              <button
                type="button"
                className="tft-card-reroll-btn tft-deck-reroll-btn"
                onClick={() => handleRerollSlot(topSlotIdx)}
                disabled={isInteracting || topSlot.rerollsRemaining === 0}
                aria-label={`Đổi lại Lõi lá ${topSlotIdx + 1} (còn ${topSlot.rerollsRemaining} lượt miễn phí)`}
              >
                <UiIcon name="reroll" size={15} />
                <span>
                  {topSlot.rerollsRemaining > 0 ? 'Đổi lại (1)' : 'Đã đổi'}
                </span>
              </button>

              <button
                type="button"
                className={`tft-select-btn tft-select-btn-${topCard.tier} tft-deck-select-btn`}
                onClick={() => void handleSelectCard(topCard)}
                disabled={isInteracting}
              >
                {lockingOptionId === topCard.optionId
                  ? 'Đang khóa Lõi…'
                  : 'Chọn Lõi này'}
              </button>
            </div>
          </div>
        ) : (
          /* STEP 2 (Desktop >= 720px): 3 Same-Tier Tall Game Cards Side-by-Side */
          <div
            className="tft-cards-grid tft-step-enter"
            role="list"
            aria-label={`3 lựa chọn ${tierMeta.label} chủ đề ${CATEGORY_LABEL[selectedTopic]}`}
          >
            {board.slots.map((slot) => {
              const card = slot.current
              const isFlipping = flippingSlot === slot.slotIndex
              const isLocking = lockingOptionId === card.optionId
              return (
                <div
                  key={`slot_${slot.slotIndex}`}
                  className="tft-card-column"
                  role="listitem"
                >
                  <article
                    className={[
                      'tft-augment-card',
                      `tft-augment-card-${card.tier}`,
                      isFlipping ? 'tft-augment-flipping' : '',
                      isLocking ? 'tft-augment-locking' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div className="tft-augment-emblem-wrap">
                      <AugmentTierEmblem
                        tier={card.tier}
                        category={card.category}
                        size={52}
                      />
                    </div>

                    <div className="tft-augment-meta-pills">
                      <span className={`tft-tier-badge tft-tier-badge-${card.tier}`}>
                        {CATEGORY_LABEL[card.category]}
                      </span>
                      <span className="tft-xp-badge">+{card.previewXp} XP</span>
                    </div>

                    <h3 className="tft-augment-title">{card.title}</h3>
                    <p className="tft-augment-desc">{card.description}</p>

                    <ul className="tft-augment-criteria">
                      {card.acceptanceCriteria.slice(0, 2).map((criterion, idx) => (
                        <li key={`${card.optionId}_c_${idx}`}>{criterion}</li>
                      ))}
                    </ul>

                    <button
                      type="button"
                      className={`tft-select-btn tft-select-btn-${card.tier}`}
                      onClick={() => void handleSelectCard(card)}
                      disabled={isInteracting}
                    >
                      {isLocking ? 'Đang khóa Lõi…' : 'Chọn Lõi này'}
                    </button>
                  </article>

                  <button
                    type="button"
                    className="tft-card-reroll-btn"
                    onClick={() => handleRerollSlot(slot.slotIndex)}
                    disabled={isInteracting || slot.rerollsRemaining === 0}
                    aria-label={`Đổi lại Lõi ô ${slot.slotIndex + 1} (còn ${slot.rerollsRemaining} lượt miễn phí)`}
                  >
                    <UiIcon name="reroll" size={15} />
                    <span>
                      {slot.rerollsRemaining > 0 ? 'Đổi lại (1)' : 'Đã đổi'}
                    </span>
                  </button>
                </div>
              )
            })}
          </div>
        )}

        <footer className="tft-modal-footer">
          <span className="tft-modal-footnote">
            {selectedTopic === null
              ? 'Chọn 1 chủ đề để mở 3 Lõi phù hợp với bậc của vòng này'
              : isCompactDeck
                ? 'Vuốt ngang để lật thẻ · Đổi lại 1 lượt miễn phí mỗi lá'
                : 'Đổi lại 1 lượt miễn phí mỗi ô · Khóa Lõi sẽ thêm ngay vào Công việc'}
          </span>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined'
    ? createPortal(modalNode, document.body)
    : modalNode
}

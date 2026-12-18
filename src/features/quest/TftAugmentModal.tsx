/**
 * MyLife – Personal OS | Full-Screen TFT Same-Tier Augment Selection Modal
 *
 * Trải nghiệm chọn Lõi chuẩn TFT & Game Thẻ Bài:
 * - Cả 3 thẻ cùng 1 bậc (Bạc / Vàng / Kim Cương) theo vòng `2-1 · 3-2 · 4-2`.
 * - Thanh chọn hướng nhanh (Guided Drill-Down): Tổng hợp / Học tập (Môn + Thời lượng) / TFT (Lỗi) / Đời sống.
 * - Trên Desktop (>= 720px): 3 thẻ kim loại đứng song song với nút `Đổi lại (1)` đặt ngay dưới mỗi thẻ.
 * - Trên iPhone (< 720px): Xấp thẻ bài 3 lá xếp chồng (Stacked Deck) gọn trong 1 màn hình:
 *   + Vuốt trái/phải để đẩy lá trên cùng xuống đáy xấp bài và lật lá tiếp theo lên trên.
 *   + Chỉ báo 1/3 · 2/3 · 3/3 kèm nút `<` `>` cho người dùng không muốn vuốt.
 *   + 2 nút `Đổi lại (1)` và `Chọn Lõi này` cố định gọn ngay dưới xấp thẻ cho thao tác 1 ngón cái.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { AugmentTierEmblem, UiIcon } from '../../components/TftVisualIcons'
import type { TftMistakeCategory } from '../../types/models'
import { TFT_MISTAKE_OPTIONS } from '../tft/tftService'
import {
  createSameTierAugmentRound,
  LIFE_FOCUS_OPTIONS,
  QUEST_AUGMENT_TIER_META,
  rerollQuestAugmentSlot,
  STUDY_DURATION_OPTIONS,
  type AugmentRoundFocus,
  type AugmentStageCode,
  type LifeFocusKey,
  type QuestAugmentBoard,
  type QuestAugmentCard,
  type QuestAugmentTier,
  type QuestAugmentTopic,
  type QuestAugmentVaultContext,
} from './questAugmentService'

const CATEGORY_LABEL: Record<QuestAugmentCard['category'], string> = {
  study: 'Học tập',
  tft: 'TFT',
  life: 'Đời sống',
}

const TOPIC_TABS: ReadonlyArray<{
  readonly id: QuestAugmentTopic
  readonly label: string
  readonly icon: 'sparkles' | 'book' | 'crown' | 'leaf'
}> = [
  { id: 'mixed', label: 'Tổng hợp', icon: 'sparkles' },
  { id: 'study', label: 'Học tập', icon: 'book' },
  { id: 'tft', label: 'TFT', icon: 'crown' },
  { id: 'life', label: 'Đời sống', icon: 'leaf' },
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
  const [topic, setTopic] = useState<QuestAugmentTopic>('mixed')
  const [studySubject, setStudySubject] = useState('')
  const [studyMinutes, setStudyMinutes] = useState<number>(
    QUEST_AUGMENT_TIER_META[tier].estMinutes
  )
  const [tftMistake, setTftMistake] = useState<'all' | TftMistakeCategory>('all')
  const [lifeFocus, setLifeFocus] = useState<LifeFocusKey>('all')
  const [flippingSlot, setFlippingSlot] = useState<SlotIdx | null>(null)
  const [lockingOptionId, setLockingOptionId] = useState<string | null>(null)
  const [board, setBoard] = useState<QuestAugmentBoard>(() =>
    createSameTierAugmentRound({
      tier,
      stageCode,
      focus: { topic: 'mixed' },
      context,
    })
  )

  // Stacked Card Deck state (iPhone / compact view)
  const [deckOrder, setDeckOrder] = useState<DeckOrder>([0, 1, 2])
  const [dragX, setDragX] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [flyDir, setFlyDir] = useState<'left' | 'right' | null>(null)
  const dragStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(
    null
  )

  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const flipTimerRef = useRef<number | null>(null)
  const flyTimerRef = useRef<number | null>(null)

  const uniqueStudySubjects = useMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const note of context.studyNotes) {
      const clean = (note.subject ?? '').trim()
      if (!clean) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      list.push(clean)
      if (list.length >= 4) break
    }
    return list
  }, [context.studyNotes])

  const rebuildRound = (nextFocus: AugmentRoundFocus) => {
    setFlippingSlot(null)
    setDeckOrder([0, 1, 2])
    setDragX(0)
    setFlyDir(null)
    setBoard(
      createSameTierAugmentRound({
        tier,
        stageCode,
        focus: nextFocus,
        context,
      })
    )
  }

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

  const handleTopicChange = (nextTopic: QuestAugmentTopic) => {
    if (isInteracting) return
    setTopic(nextTopic)
    rebuildRound({
      topic: nextTopic,
      studySubject,
      studyMinutes: nextTopic === 'study' ? studyMinutes : undefined,
      tftMistake,
      lifeFocus,
    })
  }

  const handleStudySubjectChange = (nextSubject: string) => {
    setStudySubject(nextSubject)
    rebuildRound({
      topic: 'study',
      studySubject: nextSubject,
      studyMinutes,
      tftMistake,
      lifeFocus,
    })
  }

  const handleStudyMinutesChange = (nextMinutes: number) => {
    if (isInteracting) return
    setStudyMinutes(nextMinutes)
    rebuildRound({
      topic: 'study',
      studySubject,
      studyMinutes: nextMinutes,
      tftMistake,
      lifeFocus,
    })
  }

  const handleTftMistakeChange = (nextMistake: 'all' | TftMistakeCategory) => {
    if (isInteracting) return
    setTftMistake(nextMistake)
    rebuildRound({
      topic: 'tft',
      tftMistake: nextMistake,
    })
  }

  const handleLifeFocusChange = (nextLife: LifeFocusKey) => {
    if (isInteracting) return
    setLifeFocus(nextLife)
    rebuildRound({
      topic: 'life',
      lifeFocus: nextLife,
    })
  }

  const handleRerollSlot = (slotIndex: SlotIdx) => {
    if (isInteracting) return
    const slot = board.slots[slotIndex]
    if (!slot || slot.rerollsRemaining <= 0) return

    if (flipTimerRef.current !== null) {
      window.clearTimeout(flipTimerRef.current)
    }
    setFlippingSlot(slotIndex)
    setBoard((prev) => rerollQuestAugmentSlot(prev, slotIndex).board)
    flipTimerRef.current = window.setTimeout(() => {
      setFlippingSlot((curr) => (curr === slotIndex ? null : curr))
    }, 420)
  }

  const handleSelectCard = async (card: QuestAugmentCard) => {
    if (isInteracting) return
    setLockingOptionId(card.optionId)
    const ok = await onSelectCard(card)
    if (!ok) {
      setLockingOptionId(null)
    }
  }

  // Rotate top card to bottom of the stack (`left` = next card; `right` = previous card)
  const cycleDeck = (direction: 'left' | 'right') => {
    if (isInteracting || flyDir !== null) return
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
    }, 200)
  }

  const bringSlotToFront = (targetSlot: SlotIdx) => {
    if (isInteracting || flyDir !== null || deckOrder[0] === targetSlot) return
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
      pointerId: event.pointerId,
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
    if (Math.abs(dy) > Math.abs(dx) * 1.4 && Math.abs(dx) < 18) {
      return
    }
    setDragX(Math.max(-180, Math.min(180, dx)))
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
    setIsDragging(false)
    if (Math.abs(dx) >= 52) {
      cycleDeck(dx < 0 ? 'left' : 'right')
    } else {
      setDragX(0)
    }
  }

  const topSlotIdx = deckOrder[0]
  const topSlot = board.slots[topSlotIdx]
  const topCard = topSlot.current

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
        className={
          isCompactDeck
            ? 'tft-modal-stage tft-modal-stage-deck'
            : 'tft-modal-stage'
        }
      >
        <header className="tft-modal-header">
          <div className="tft-modal-title-group">
            <span className={`tft-stage-kicker tft-stage-kicker-${tier}`}>
              GIAI ĐOẠN {stageCode} · {tierMeta.label.toUpperCase()}
            </span>
            <h2 id="tft-augment-modal-title" className="tft-modal-title">
              Chọn 1 Lõi Nâng Cấp
            </h2>
          </div>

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
        </header>

        <div className="tft-hex-divider" aria-hidden="true">
          <span className="tft-hex-divider-line" />
          <span className={`tft-hex-divider-diamond tft-hex-divider-${tier}`} />
          <span className="tft-hex-divider-line" />
        </div>

        {/* Guided Drill-Down (RAM-only · 0₫ · Sẵn sàng nối Gemini sau) */}
        <section className="tft-drilldown-bar" aria-label="Tùy chỉnh hướng ra Lõi">
          <div className="tft-topic-strip" role="group" aria-label="Chọn nhánh Lõi">
            {TOPIC_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className="tft-topic-pill"
                aria-pressed={topic === tab.id}
                onClick={() => handleTopicChange(tab.id)}
                disabled={isInteracting}
              >
                <UiIcon name={tab.icon} size={15} />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {topic === 'study' && (
            <div className="tft-subfilter-panel">
              <div className="tft-subfilter-row">
                <label className="sr-only" htmlFor="tft-study-subject-input">
                  Môn học muốn tập trung
                </label>
                <input
                  id="tft-study-subject-input"
                  type="text"
                  className="form-input tft-compact-input"
                  placeholder="Nhập môn học (VD: Tiếng Nhật, React…)"
                  value={studySubject}
                  onChange={(e) => handleStudySubjectChange(e.target.value)}
                  disabled={isInteracting}
                />
                <div
                  className="tft-duration-group"
                  role="group"
                  aria-label="Chọn thời lượng học"
                >
                  {STUDY_DURATION_OPTIONS.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      className="tft-mini-chip"
                      aria-pressed={studyMinutes === mins}
                      onClick={() => handleStudyMinutesChange(mins)}
                      disabled={isInteracting}
                    >
                      {mins}p
                    </button>
                  ))}
                </div>
              </div>
              {uniqueStudySubjects.length > 0 && (
                <div className="tft-quick-chip-row" aria-label="Môn học gần đây">
                  {uniqueStudySubjects.map((subject) => (
                    <button
                      key={subject}
                      type="button"
                      className="tft-mini-chip"
                      aria-pressed={
                        studySubject.trim().toLowerCase() === subject.toLowerCase()
                      }
                      onClick={() => handleStudySubjectChange(subject)}
                      disabled={isInteracting}
                    >
                      {subject}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {topic === 'tft' && (
            <div
              className="tft-quick-chip-row"
              role="group"
              aria-label="Chọn kỹ năng TFT cần luyện"
            >
              <button
                type="button"
                className="tft-mini-chip"
                aria-pressed={tftMistake === 'all'}
                onClick={() => handleTftMistakeChange('all')}
                disabled={isInteracting}
              >
                Tất cả kỹ năng
              </button>
              {TFT_MISTAKE_OPTIONS.slice(0, 6).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="tft-mini-chip"
                  aria-pressed={tftMistake === opt.id}
                  onClick={() => handleTftMistakeChange(opt.id)}
                  disabled={isInteracting}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {topic === 'life' && (
            <div
              className="tft-quick-chip-row"
              role="group"
              aria-label="Chọn trọng tâm Đời sống"
            >
              {LIFE_FOCUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="tft-mini-chip"
                  aria-pressed={lifeFocus === opt.id}
                  onClick={() => handleLifeFocusChange(opt.id)}
                  disabled={isInteracting}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </section>

        {error && (
          <div className="vault-error-banner" role="alert">
            {error}
          </div>
        )}

        {isCompactDeck ? (
          /* iPhone / Mobile: Interactive Stacked 3-Card Deck + Fixed Thumb Controls */
          <div className="tft-deck-wrapper">
            <div
              className="tft-deck-stage"
              role="region"
              aria-label={`Xấp thẻ bài 3 Lõi (${topSlotIdx + 1}/3). Vuốt ngang hoặc bấm mũi tên để chuyển thẻ.`}
              onPointerDown={handleDeckPointerDown}
              onPointerMove={handleDeckPointerMove}
              onPointerUp={finishDeckDrag}
              onPointerCancel={finishDeckDrag}
            >
              {[...deckOrder].reverse().map((slotIdx) => {
                const slot = board.slots[slotIdx]
                const card = slot.current
                const depth = deckOrder.indexOf(slotIdx) // 0 = front, 1 = middle, 2 = bottom
                const isFront = depth === 0
                const isFlipping = isFront && flippingSlot === slotIdx
                const isLocking = isFront && lockingOptionId === card.optionId
                const dragStyle =
                  isFront && isDragging && dragX !== 0
                    ? {
                        transform: `translateX(${dragX}px) rotate(${(dragX * 0.045).toFixed(2)}deg)`,
                        transition: 'none',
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
                        <span className="tft-time-badge">{card.estMinutes}p</span>
                      </div>
                    </div>

                    <div className="tft-augment-emblem-wrap tft-deck-emblem">
                      <AugmentTierEmblem
                        tier={card.tier}
                        category={card.category}
                        size={46}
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

            {/* Fixed 1-Thumb Action Bar below Deck */}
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
          /* Desktop (>= 720px): 3 Same-Tier Tall Game Cards Side-by-Side */
          <div
            className="tft-cards-grid"
            role="list"
            aria-label={`3 lựa chọn ${tierMeta.label} cho giai đoạn ${stageCode}`}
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
                      <span className="tft-time-badge">{card.estMinutes}p</span>
                    </div>

                    <h3 className="tft-augment-title">{card.title}</h3>
                    <p className="tft-augment-desc">{card.description}</p>

                    {card.groundedTag && (
                      <span className="tft-grounded-note">{card.groundedTag}</span>
                    )}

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
            {isCompactDeck
              ? 'Vuốt ngang để đẩy lá trên xuống đáy xấp · Đổi lại 1 lượt/lá (0₫)'
              : 'Đổi lại 1 lượt miễn phí mỗi ô trong RAM · 0₫ · Khóa Lõi sẽ tạo Task ngay trong Vault'}
          </span>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined'
    ? createPortal(modalNode, document.body)
    : modalNode
}

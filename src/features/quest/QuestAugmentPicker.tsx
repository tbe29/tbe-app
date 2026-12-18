import { useEffect, useRef, useState } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import {
  createQuestAugmentBoard,
  loadAugmentContextFromVault,
  QUEST_AUGMENT_TIER_META,
  QUEST_AUGMENT_TOPICS,
  rerollQuestAugmentSlot,
  type QuestAugmentBoard,
  type QuestAugmentCard,
  type QuestAugmentTopic,
  type QuestAugmentVaultContext,
} from './questAugmentService'

const CATEGORY_TAG: Record<QuestAugmentCard['category'], string> = {
  study: 'Học tập',
  tft: 'TFT',
  life: 'Đời sống',
}

const EMPTY_CONTEXT: QuestAugmentVaultContext = {
  studyNotes: [],
  tftMatches: [],
  goals: [],
  habits: [],
  openTasks: [],
}

export function QuestAugmentPicker({
  busy,
  selectingOptionId,
  onSelectAugment,
}: {
  busy: boolean
  selectingOptionId: string | null
  onSelectAugment: (card: QuestAugmentCard) => Promise<boolean>
}) {
  const { vaultKey, vaultMeta, repository } = useVault()
  const [topic, setTopic] = useState<QuestAugmentTopic>('study')
  const topicRef = useRef<QuestAugmentTopic>('study')
  const [context, setContext] = useState<QuestAugmentVaultContext>(EMPTY_CONTEXT)
  const [board, setBoard] = useState<QuestAugmentBoard>(() =>
    createQuestAugmentBoard({ topic: 'study', context: EMPTY_CONTEXT })
  )

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void loadAugmentContextFromVault({ vaultKey, repository })
      .then((nextCtx) => {
        if (cancelled) return
        setContext(nextCtx)
        setBoard(
          createQuestAugmentBoard({ topic: topicRef.current, context: nextCtx })
        )
      })
      .catch(() => {
        // Keep clean fallback board if context read fails transiently
      })
    return () => {
      cancelled = true
    }
  }, [vaultKey, vaultMeta?.activeGeneration, repository])

  const handleSelectTopic = (nextTopic: QuestAugmentTopic) => {
    topicRef.current = nextTopic
    setTopic(nextTopic)
    setBoard(createQuestAugmentBoard({ topic: nextTopic, context }))
  }

  const handleRerollSlot = (slotIndex: 0 | 1 | 2) => {
    setBoard((prev) => rerollQuestAugmentSlot(prev, slotIndex).board)
  }

  const handlePickCard = async (card: QuestAugmentCard) => {
    const ok = await onSelectAugment(card)
    if (ok) {
      // Refresh RAM board with a new set of 3 Augments after a successful selection
      setBoard(createQuestAugmentBoard({ topic: topicRef.current, context }))
    }
  }

  const isSelecting = selectingOptionId !== null

  return (
    <section
      className="augment-picker-section"
      aria-labelledby="quest-augment-heading"
    >
      <div className="augment-picker-header">
        <div className="brand-group">
          <h3 id="quest-augment-heading" className="card-title">
            ✦ Chọn Lõi Quest (Bạc · Vàng · Kim Cương)
          </h3>
          <span className="brand-subtitle">
            Đổi lại 1 lượt miễn phí mỗi ô trong RAM (0₫ · không tốn quota). Bấm Chọn lõi để nhận Quest &amp; tạo Task ngay.
          </span>
        </div>
        <span className="phase-tag">RAM · 0₫</span>
      </div>

      <div
        className="filter-chip-row"
        role="group"
        aria-label="Chọn chủ đề 3 Lõi Quest"
      >
        {QUEST_AUGMENT_TOPICS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="filter-chip"
            aria-pressed={topic === item.id}
            onClick={() => handleSelectTopic(item.id)}
            disabled={isSelecting}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="augment-board-grid" role="list" aria-label="3 Lõi Quest đề xuất">
        {board.slots.map((slot) => {
          const card = slot.current
          const tierMeta = QUEST_AUGMENT_TIER_META[slot.tier]
          const isSelectingThis = selectingOptionId === card.optionId
          return (
            <article
              key={`${board.boardId}_${slot.slotIndex}`}
              role="listitem"
              className={`augment-card augment-card-${slot.tier}`}
              data-augment-tier={slot.tier}
              data-augment-slot={slot.slotIndex}
            >
              <div className="augment-card-top">
                <span className={`augment-tier-pill augment-tier-${slot.tier}`}>
                  <span aria-hidden="true">{tierMeta.badgeGlyph}</span>
                  <span>{card.tierLabel}</span>
                </span>
                <div className="augment-card-badges">
                  <span className="augment-xp-pill">+{card.previewXp} XP</span>
                  <span className="phase-tag">{card.estMinutes}p</span>
                </div>
              </div>

              <div className="augment-meta-row">
                <span className="augment-cat-chip">{CATEGORY_TAG[card.category]}</span>
                {card.groundedTag && (
                  <span className="augment-ground-tag">{card.groundedTag}</span>
                )}
              </div>

              <h4 className="augment-card-title">{card.title}</h4>
              <p className="augment-card-desc">{card.description}</p>

              <ul className="augment-criteria-list" aria-label="Tiêu chí hoàn thành">
                {card.acceptanceCriteria.map((criterion, idx) => (
                  <li key={`${card.optionId}_c_${idx}`}>{criterion}</li>
                ))}
              </ul>

              <div className="augment-card-actions">
                <button
                  type="button"
                  className="augment-reroll-btn"
                  onClick={() => handleRerollSlot(slot.slotIndex)}
                  disabled={isSelecting || slot.rerollsRemaining <= 0}
                  aria-label={
                    slot.rerollsRemaining > 0
                      ? `Đổi lại ${card.tierLabel} (còn 1 lượt)`
                      : `Đã dùng lượt đổi lại cho ${card.tierLabel}`
                  }
                >
                  {slot.rerollsRemaining > 0 ? '↻ Đổi lại (1)' : 'Đã đổi'}
                </button>
                <button
                  type="button"
                  className={`augment-select-btn augment-select-${slot.tier}`}
                  onClick={() => void handlePickCard(card)}
                  disabled={busy || isSelecting}
                >
                  {isSelectingThis ? 'Đang nhận lõi…' : 'Chọn lõi'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}

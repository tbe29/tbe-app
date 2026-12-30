/**
 * MyLife – Personal OS | Home 3-Stage TFT Hextech Augment Match Tray
 *
 * Đặt trực tiếp trên Home ngay dưới 2 Ví Tài chính:
 * - Thanh cấp bậc Linh Thú + Level + EXP gọn tinh tế (bấm để mở Hồ sơ RPG).
 * - Khay 3 ô Lục Giác liên kết (2-1 — 3-2 — 4-2) lấy cảm hứng từ Vòng Đi Chợ Hextech.
 * - Mở Full-Screen TFT Modal khi bấm ô sẵn sàng (`ready`).
 * - Bấm ô đang làm (`active`) để tick tiêu chí & hoàn thành Lõi (+EXP qua XP Ledger).
 * - Hoàn tất cả 3/3 Lõi mở Màn Tổng kết Trận (+Tổng EXP) và nút `Bắt đầu Trận mới`.
 */

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import { RollingDigits } from '../../components/LucianMotionPrimitives'
import {
  AugmentTierEmblem,
  TacticianTierGem,
  UiIcon,
} from '../../components/TftVisualIcons'
import { getTacticianTier } from '../../components/tacticianTier'
import { buildRpgProfileFromLedger, type Quest } from '../../domain/quest'
import { playSoundEffect, primeSoundChannel } from '../../services/soundEngine'
import { useOptionalFocusTimer } from '../focus/focusTimerContext'
import {
  createFocusTargetFromQuest,
  formatFocusCountdown,
  getRemainingFocusMs,
  suggestFocusMinutesForQuest,
} from '../focus/focusTimerEngine'
import type { SettingsModuleId } from '../settings/settingsConstants'
import {
  listAllQuestEntitiesForRpg,
  listXpLedgerWithEnvelopeMeta,
} from './questExecutionService'
import {
  completeAugmentQuest,
  createFreshAugmentMatchState,
  loadAugmentContextFromVault,
  QUEST_AUGMENT_TIER_META,
  readPersistedAugmentMatch,
  resolveAugmentMatchState,
  savePersistedAugmentMatch,
  selectQuestAugmentAndAccept,
  type AugmentStageNumber,
  type PersistedAugmentMatchState,
  type QuestAugmentCard,
  type QuestAugmentVaultContext,
  type ResolvedAugmentMatch,
  type ResolvedAugmentMatchSlot,
} from './questAugmentService'

const LazyTftAugmentModal = lazy(() =>
  import('./TftAugmentModal').then((m) => ({ default: m.TftAugmentModal }))
)

const EMPTY_CONTEXT: QuestAugmentVaultContext = {
  studyNotes: [],
  tftMatches: [],
  goals: [],
  habits: [],
  openTasks: [],
}

export function TftAugmentMatchSection({
  onOpenModule,
  onVaultMutated,
}: {
  onOpenModule: (moduleId: SettingsModuleId) => void
  onVaultMutated?: () => void
}) {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const focusTimer = useOptionalFocusTimer()
  const [persisted, setPersisted] = useState<PersistedAugmentMatchState>(() =>
    readPersistedAugmentMatch()
  )
  const [quests, setQuests] = useState<Quest[]>([])
  const [xpByQuestId, setXpByQuestId] = useState<Map<string, number>>(
    () => new Map()
  )
  const [rpgLevel, setRpgLevel] = useState(1)
  const [rpgCurrentXp, setRpgCurrentXp] = useState(0)
  const [rpgNextXp, setRpgNextXp] = useState(120)
  const [context, setContext] = useState<QuestAugmentVaultContext>(EMPTY_CONTEXT)

  const [modalStage, setModalStage] = useState<AugmentStageNumber | null>(null)
  const [expandedActiveStage, setExpandedActiveStage] =
    useState<AugmentStageNumber | null>(null)
  const [checkedCriteriaByQuest, setCheckedCriteriaByQuest] = useState<
    Record<string, string[]>
  >({})
  const [isSelecting, setIsSelecting] = useState(false)
  const [isCompleting, setIsCompleting] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const [sectionFeedback, setSectionFeedback] = useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)
  const [xpGainFlash, setXpGainFlash] = useState<{
    amount: number
    didLevelUp: boolean
    seq: number
  } | null>(null)
  const xpFlashTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (xpFlashTimerRef.current !== null) {
        window.clearTimeout(xpFlashTimerRef.current)
      }
    }
  }, [])

  const fetchMatchSnapshot = useCallback(async () => {
    if (!vaultKey) return null
    const [allQuests, ledgerRes, ctx] = await Promise.all([
      listAllQuestEntitiesForRpg({ vaultKey, repository }).catch(
        () => [] as Quest[]
      ),
      listXpLedgerWithEnvelopeMeta({ vaultKey, repository }).catch(() => ({
        entries: [],
        envelopeUpdatedAtById: {},
      })),
      loadAugmentContextFromVault({ vaultKey, repository }).catch(
        () => EMPTY_CONTEXT
      ),
    ])
    const map = new Map<string, number>()
    for (const entry of ledgerRes.entries) {
      map.set(entry.questId, (map.get(entry.questId) ?? 0) + entry.deltaXp)
    }
    const profile = buildRpgProfileFromLedger({
      entries: ledgerRes.entries,
      nowIso: new Date().toISOString(),
    })
    return { allQuests, map, profile, ctx }
  }, [vaultKey, repository])

  const loadMatchData = useCallback(async (): Promise<number | null> => {
    const snap = await fetchMatchSnapshot()
    if (!snap) return null
    setQuests(snap.allQuests)
    setXpByQuestId(snap.map)
    setRpgLevel(snap.profile.overallLevel)
    setRpgCurrentXp(snap.profile.currentLevelXp)
    setRpgNextXp(snap.profile.nextLevelXpRequired)
    setContext(snap.ctx)
    return snap.profile.overallLevel
  }, [fetchMatchSnapshot])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    void fetchMatchSnapshot()
      .then((snap) => {
        if (cancelled || !snap) return
        setQuests(snap.allQuests)
        setXpByQuestId(snap.map)
        setRpgLevel(snap.profile.overallLevel)
        setRpgCurrentXp(snap.profile.currentLevelXp)
        setRpgNextXp(snap.profile.nextLevelXpRequired)
        setContext(snap.ctx)
      })
      .catch(() => {
        if (!cancelled) {
          setSectionFeedback({
            kind: 'error',
            text: 'Chưa thể đồng bộ tiến độ Lõi từ Vault.',
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    fetchMatchSnapshot,
    vaultKey,
    vaultMeta?.activeGeneration,
    vaultMeta?.currentRevision,
  ])

  const match: ResolvedAugmentMatch = resolveAugmentMatchState({
    persisted,
    quests,
    xpByQuestId,
  })

  const tacticianTier = getTacticianTier(rpgLevel)
  const xpPercent =
    rpgNextXp > 0
      ? Math.min(100, Math.round((rpgCurrentXp / rpgNextXp) * 100))
      : 0

  const activeSlot = match.slots.find((s) => s.status === 'active') ?? null
  const readySlot = match.slots.find((s) => s.status === 'ready') ?? null
  const modalSlot =
    modalStage !== null
      ? (match.slots.find((s) => s.stage === modalStage) ?? null)
      : null

  const handleOpenStageModal = (stage: AugmentStageNumber) => {
    playSoundEffect('augmentOpen')
    setModalError(null)
    setSectionFeedback(null)
    setModalStage(stage)
  }

  const handleSelectAugment = async (
    card: QuestAugmentCard
  ): Promise<boolean> => {
    if (!vaultKey || modalStage === null) return false
    const expectedGeneration = vaultMeta?.activeGeneration
    if (typeof expectedGeneration !== 'number') {
      setModalError('Phiên Vault chưa sẵn sàng để khóa Lõi.')
      return false
    }

    setIsSelecting(true)
    setModalError(null)
    try {
      const result = await selectQuestAugmentAndAccept({
        vaultKey,
        repository,
        card,
        expectedGeneration,
      })

      const nextSlots: PersistedAugmentMatchState['slots'] = [
        persisted.slots[0].stage === modalStage
          ? { ...persisted.slots[0], questId: result.quest.id }
          : persisted.slots[0],
        persisted.slots[1].stage === modalStage
          ? { ...persisted.slots[1], questId: result.quest.id }
          : persisted.slots[1],
        persisted.slots[2].stage === modalStage
          ? { ...persisted.slots[2], questId: result.quest.id }
          : persisted.slots[2],
      ]
      const nextPersisted: PersistedAugmentMatchState = {
        ...persisted,
        slots: nextSlots,
      }
      savePersistedAugmentMatch(nextPersisted)
      setPersisted(nextPersisted)
      setModalStage(null)
      setExpandedActiveStage(modalStage)
      setSectionFeedback({
        kind: 'ok',
        text: `Đã khóa ${card.tierLabel}: "${result.quest.title}" và thêm vào Công việc.`,
      })
      await refreshVaultState()
      await loadMatchData()
      onVaultMutated?.()
      return true
    } catch (err) {
      setModalError(
        err instanceof Error
          ? err.message
          : 'Không thể khóa Lõi Quest. Vui lòng thử lại.'
      )
      return false
    } finally {
      setIsSelecting(false)
    }
  }

  const toggleCriterion = (questId: string, criterionId: string) => {
    playSoundEffect('topicSelect')
    setCheckedCriteriaByQuest((prev) => {
      const current = prev[questId] ?? []
      const exists = current.includes(criterionId)
      const next = exists
        ? current.filter((id) => id !== criterionId)
        : [...current, criterionId]
      return { ...prev, [questId]: next }
    })
  }

  const handleCompleteActiveSlot = async (slot: ResolvedAugmentMatchSlot) => {
    if (!vaultKey || !slot.quest || isCompleting) return
    const expectedGeneration = vaultMeta?.activeGeneration
    if (typeof expectedGeneration !== 'number') return

    const quest = slot.quest
    const selectedIds = checkedCriteriaByQuest[quest.id] ?? []
    const allIds = quest.acceptanceCriteria.map((c) => c.id)
    if (selectedIds.length < allIds.length) {
      playSoundEffect('pingMissing')
      setSectionFeedback({
        kind: 'error',
        text: 'Hãy tick xác nhận đủ các tiêu chí của Lõi trước khi hoàn thành.',
      })
      return
    }

    const previousLevel = rpgLevel
    primeSoundChannel()
    setIsCompleting(true)
    setSectionFeedback(null)
    try {
      const result = await completeAugmentQuest({
        vaultKey,
        repository,
        quest,
        verifiedCriterionIds: selectedIds,
        expectedGeneration,
      })
      setExpandedActiveStage(null)
      await refreshVaultState()
      const nextLevel = await loadMatchData()
      const didLevelUp = nextLevel !== null && nextLevel > previousLevel
      if (xpFlashTimerRef.current !== null) {
        window.clearTimeout(xpFlashTimerRef.current)
      }
      setXpGainFlash({
        amount: result.xpEntry.deltaXp,
        didLevelUp,
        seq: Date.now(),
      })
      xpFlashTimerRef.current = window.setTimeout(() => {
        xpFlashTimerRef.current = null
        setXpGainFlash(null)
      }, 1450)
      playSoundEffect(didLevelUp ? 'levelUp' : 'questComplete')
      setSectionFeedback({
        kind: 'ok',
        text: didLevelUp
          ? `Lên cấp Lv.${nextLevel}! Hoàn thành vòng ${slot.stageCode} (+${result.xpEntry.deltaXp} XP).`
          : `Hoàn thành vòng ${slot.stageCode}! +${result.xpEntry.deltaXp} XP đã ghi vào XP Ledger.`,
      })
      onVaultMutated?.()
    } catch (err) {
      setSectionFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể hoàn thành Lõi vào lúc này.',
      })
    } finally {
      setIsCompleting(false)
    }
  }

  const handleStartNewMatch = () => {
    playSoundEffect('augmentOpen')
    const fresh = createFreshAugmentMatchState(persisted.matchNumber + 1)
    savePersistedAugmentMatch(fresh)
    setPersisted(fresh)
    setExpandedActiveStage(null)
    setSectionFeedback({
      kind: 'ok',
      text: `Đã mở Trận #${fresh.matchNumber} — Vòng 2-1 đã sẵn sàng chọn Lõi!`,
    })
  }

  const handleSocketClick = (slot: ResolvedAugmentMatchSlot) => {
    if (slot.status === 'ready') {
      handleOpenStageModal(slot.stage)
      return
    }
    if (slot.status === 'active') {
      setExpandedActiveStage((curr) =>
        curr === slot.stage ? null : slot.stage
      )
    }
  }

  const renderActiveQuestPanel = (slot: ResolvedAugmentMatchSlot) => {
    if (!slot.quest) return null
    const quest = slot.quest
    const checked = checkedCriteriaByQuest[quest.id] ?? []
    const allChecked =
      quest.acceptanceCriteria.length > 0 &&
      checked.length >= quest.acceptanceCriteria.length
    const isExpanded = expandedActiveStage === slot.stage
    const isThisQuestFocusing =
      focusTimer !== null &&
      focusTimer.state.status !== 'idle' &&
      focusTimer.state.target.kind === 'quest' &&
      focusTimer.state.target.id === quest.id
    const questFocusClock =
      isThisQuestFocusing && focusTimer
        ? formatFocusCountdown(
            getRemainingFocusMs(focusTimer.state, focusTimer.nowMs)
          )
        : null

    return (
      <div className={`tft-active-quest-bar tft-active-quest-${slot.tier}`}>
        <div className="tft-active-quest-head">
          <div className="tft-active-quest-copy">
            <span className="tft-active-quest-kicker">
              Vòng {slot.stageCode} · {QUEST_AUGMENT_TIER_META[slot.tier].label} · +{quest.reward.xpReward} XP
            </span>
            <strong className="tft-active-quest-title">{quest.title}</strong>
          </div>
          <div className="tft-active-quest-actions">
            {focusTimer && (
              <button
                type="button"
                className={
                  isThisQuestFocusing
                    ? 'tft-focus-launch-btn tft-focus-launch-btn-live'
                    : 'tft-focus-launch-btn'
                }
                onClick={() =>
                  focusTimer.openFocusForTarget({
                    target: createFocusTargetFromQuest({
                      quest,
                      stageCode: slot.stageCode,
                      tier: slot.tier,
                    }),
                    minutes: suggestFocusMinutesForQuest(quest),
                  })
                }
                aria-label={`Mở bộ đếm tập trung cho Lõi ${quest.title}`}
              >
                {questFocusClock ? `⏱ ${questFocusClock}` : '⏱ Tập trung'}
              </button>
            )}
            <button
              type="button"
              className="tft-complete-toggle-btn"
              onClick={() =>
                setExpandedActiveStage((curr) =>
                  curr === slot.stage ? null : slot.stage
                )
              }
              aria-expanded={isExpanded}
            >
              {isExpanded ? 'Thu gọn' : 'Hoàn thành'}
            </button>
          </div>
        </div>

        {isExpanded && (
          <div className="tft-criteria-drawer">
            <p className="tft-criteria-hint">
              Tick xác nhận tiêu chí đã làm xong để nhận XP xác minh:
            </p>
            <ul className="tft-criteria-checklist">
              {quest.acceptanceCriteria.map((criterion) => {
                const isChecked = checked.includes(criterion.id)
                return (
                  <li key={criterion.id}>
                    <label className="tft-criteria-check-label">
                      <input
                        type="checkbox"
                        className="task-checkbox"
                        checked={isChecked}
                        onChange={() => toggleCriterion(quest.id, criterion.id)}
                        disabled={isCompleting}
                      />
                      <span>{criterion.text}</span>
                    </label>
                  </li>
                )
              })}
            </ul>
            <button
              type="button"
              className={`tft-select-btn tft-select-btn-${slot.tier}`}
              onClick={() => void handleCompleteActiveSlot(slot)}
              disabled={isCompleting || !allChecked}
            >
              {isCompleting
                ? 'Đang xác minh…'
                : `Xác nhận hoàn thành (+${quest.reward.xpReward} XP)`}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <section
        className={[
          'surface-card',
          'tft-match-tray',
          xpGainFlash ? 'lucian-is-xp-gain' : '',
          xpGainFlash?.didLevelUp ? 'lucian-is-levelup' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        aria-labelledby="tft-match-heading"
      >
        {xpGainFlash && (
          <span
            key={xpGainFlash.seq}
            className="lucian-xp-fly-pill"
            aria-hidden="true"
          >
            {xpGainFlash.didLevelUp
              ? `LEVEL UP · +${xpGainFlash.amount} XP`
              : `+${xpGainFlash.amount} XP`}
          </span>
        )}
        {/* Top RPG & Tactician Tier Progress Strip */}
        <div className="tft-match-top">
          <button
            type="button"
            className="tft-tactician-pill"
            onClick={() => onOpenModule('rpg')}
            aria-label={`Mở Hồ sơ RPG — Cấp ${rpgLevel} ${tacticianTier.label}, ${rpgCurrentXp} trên ${rpgNextXp} XP`}
          >
            <span className="lucian-xp-gem-wrap" aria-hidden="true">
              <TacticianTierGem tier={tacticianTier.id} size={22} />
              <span className="lucian-levelup-ring" />
              <span className="lucian-levelup-ring lucian-levelup-ring-2" />
            </span>
            <div className="tft-tactician-meta">
              <div className="tft-tactician-row">
                <strong id="tft-match-heading" className="tft-level-label">
                  Lv.<RollingDigits value={String(rpgLevel)} /> · {tacticianTier.label}
                </strong>
                <span className="tft-xp-counter">
                  <RollingDigits value={String(rpgCurrentXp)} />/{rpgNextXp} XP
                </span>
              </div>
              <div
                className="tft-mini-xp-track"
                role="progressbar"
                aria-valuenow={xpPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: `${xpPercent}%` }} />
              </div>
            </div>
          </button>

          <span className="tft-match-counter">
            Trận #{match.matchNumber} · {match.completedCount}/3
          </span>
        </div>

        {/* 3 Connected Hextech Hexagonal Sockets: 2-1 — 3-2 — 4-2 */}
        <div
          className="tft-hex-track"
          role="list"
          aria-label="3 vòng Chọn Lõi của trận hiện tại"
        >
          {match.slots.map((slot) => {
            const tierMeta = QUEST_AUGMENT_TIER_META[slot.tier]
            const isInteractive =
              slot.status === 'ready' || slot.status === 'active'
            return (
              <div
                key={slot.stageCode}
                className="tft-hex-node"
                role="listitem"
              >
                <button
                  type="button"
                  className={[
                    'tft-hex-socket',
                    `tft-hex-status-${slot.status}`,
                    slot.status !== 'locked' ? `tft-hex-tier-${slot.tier}` : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleSocketClick(slot)}
                  disabled={!isInteractive}
                  aria-label={
                    slot.status === 'ready'
                      ? `Chọn ${tierMeta.label} cho vòng ${slot.stageCode}`
                      : slot.status === 'active'
                        ? `Xem Lõi đang làm vòng ${slot.stageCode}: ${slot.quest?.title ?? ''}`
                        : slot.status === 'completed'
                          ? `Đã hoàn thành vòng ${slot.stageCode} (+${slot.xpAwarded} XP)`
                          : `Vòng ${slot.stageCode} đang khóa`
                  }
                >
                  <span className="tft-hex-inner">
                    {slot.status === 'locked' && (
                      <UiIcon name="lock" size={18} className="tft-hex-lock-icon" />
                    )}
                    {slot.status === 'ready' && (
                      <UiIcon
                        name="sparkles"
                        size={22}
                        className="tft-hex-ready-icon"
                      />
                    )}
                    {slot.status === 'active' && slot.quest && (
                      <AugmentTierEmblem
                        tier={slot.tier}
                        category={slot.quest.category}
                        size={34}
                      />
                    )}
                    {slot.status === 'completed' && (
                      <UiIcon name="check" size={22} className="tft-hex-check-icon" />
                    )}
                  </span>
                </button>
                <span className="tft-hex-stage-label">{slot.stageCode}</span>
                <span className="tft-hex-status-text">
                  {slot.status === 'completed'
                    ? `+${slot.xpAwarded} XP`
                    : slot.status === 'locked'
                      ? 'Khóa'
                      : tierMeta.shortLabel}
                </span>
              </div>
            )
          })}
        </div>

        {/* Contextual Action Strip below the 3 Hex Sockets */}
        {match.isMatchCompleted ? (
          <div className="tft-match-victory">
            <div className="tft-victory-head">
              <UiIcon name="trophy" size={22} className="tft-victory-icon" />
              <div className="tft-victory-copy">
                <strong>Chốt Trận #{match.matchNumber} thành công!</strong>
                <span>
                  Tổng thưởng 3 Lõi: <strong>+{match.totalMatchXp} XP</strong>
                </span>
              </div>
            </div>
            <button
              type="button"
              className="tft-select-btn tft-select-btn-gold"
              onClick={handleStartNewMatch}
            >
              Bắt đầu Trận mới
            </button>
          </div>
        ) : activeSlot ? (
          renderActiveQuestPanel(activeSlot)
        ) : readySlot ? (
          <button
            type="button"
            className={`tft-open-round-btn tft-open-round-${readySlot.tier}`}
            onClick={() => handleOpenStageModal(readySlot.stage)}
          >
            <UiIcon name="sparkles" size={17} />
            <span>
              Chọn Lõi vòng {readySlot.stageCode} ·{' '}
              {QUEST_AUGMENT_TIER_META[readySlot.tier].label}
            </span>
          </button>
        ) : null}

        {sectionFeedback && (
          <div
            className={
              sectionFeedback.kind === 'error'
                ? 'vault-error-banner'
                : 'vault-info-banner'
            }
            role={sectionFeedback.kind === 'error' ? 'alert' : 'status'}
          >
            {sectionFeedback.text}
          </div>
        )}
      </section>

      {modalSlot && modalStage !== null && (
        <Suspense fallback={null}>
          <LazyTftAugmentModal
            key={`${persisted.matchId}_${modalSlot.stageCode}_${modalSlot.tier}`}
            open
            stageCode={modalSlot.stageCode}
            tier={modalSlot.tier}
            context={context}
            busy={isSelecting}
            error={modalError}
            onClose={() => setModalStage(null)}
            onSelectCard={handleSelectAugment}
          />
        </Suspense>
      )}
    </>
  )
}

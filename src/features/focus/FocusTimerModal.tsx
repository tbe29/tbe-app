/**
 * tbe / MyLife – Personal OS | Lazy TFT-Styled Focus Timer / Pomodoro Modal
 *
 * - Vòng đếm tròn Hextech (25p / 45p / 60p hoặc đúng số phút của Lõi).
 * - Nút bật/tắt nhanh Nhạc nền (ambient) đồng bộ trực tiếp với Sound Engine.
 * - Khi hết giờ: hỏi người dùng xác nhận hoàn thành Lõi (+XP qua Deterministic XP Engine),
 *   đánh dấu xong Công việc, và/hoặc lưu số phút tập trung vào Ghi chú học tập.
 * - Hỗ trợ vuốt cạnh trái để thu nhỏ nhanh thành mini-pill mà không mất giờ.
 */

import {
  useEffect,
  useRef,
  useState,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useVault } from '../../app/vaultContextInstance'
import { AugmentTierEmblem, UiIcon } from '../../components/TftVisualIcons'
import { buildRpgProfileFromLedger } from '../../domain/quest'
import {
  getSoundPreferencesSnapshot,
  playSoundEffect,
  primeSoundChannel,
  subscribeSoundPreferences,
  syncAmbientState,
  updateSoundPreferences,
  type SoundPreferences,
} from '../../services/soundEngine'
import { getLocalDateKey } from '../../utils/dateKey'
import {
  evaluateEdgeSwipeMove,
  evaluateEdgeSwipeRelease,
  isStandalonePwaDisplay,
  isTouchInLeftEdgeZone,
  type EdgeSwipeAxisLock,
} from '../../utils/edgeSwipeBack'
import { completeAugmentQuest, QUEST_AUGMENT_TIER_META } from '../quest/questAugmentService'
import { listXpLedgerWithEnvelopeMeta } from '../quest/questExecutionService'
import { buildStudySessionNoteDraft } from '../study/studySessionHelper'
import { createStudyNote } from '../studyNoteService'
import { updateTask } from '../taskService'
import {
  FOCUS_TIMER_PRESETS,
  formatFocusCountdown,
  getElapsedFocusMinutes,
  getFocusProgressRatio,
  getRemainingFocusMs,
} from './focusTimerEngine'
import { useFocusTimer } from './focusTimerContext'

const RING_RADIUS = 86
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export function FocusTimerModal() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const {
    state,
    nowMs,
    minimizeFocusOverlay,
    start,
    pause,
    finishEarly,
    reset,
    stopAndClear,
    markCompletionHandled,
  } = useFocusTimer()

  const [soundPrefs, setSoundPrefs] = useState<SoundPreferences>(() =>
    getSoundPreferencesSnapshot()
  )
  const [checkedCriteriaIds, setCheckedCriteriaIds] = useState<string[]>([])
  const [logStudyMinutes, setLogStudyMinutes] = useState<boolean>(
    () => state.target.kind === 'study' || state.target.category === 'study'
  )
  const [submitting, setSubmitting] = useState(false)
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const swipeRef = useRef<{
    startX: number
    startY: number
    startTime: number
    stageWidth: number
    axisLock: EdgeSwipeAxisLock
  } | null>(null)

  useEffect(() => subscribeSoundPreferences(setSoundPrefs), [])

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        if (state.status === 'idle' || state.completionHandled) {
          stopAndClear()
        } else {
          minimizeFocusOverlay()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    submitting,
    state.status,
    state.completionHandled,
    stopAndClear,
    minimizeFocusOverlay,
  ])

  const target = state.target
  const tier = target.tier ?? 'gold'
  const remainingMs = getRemainingFocusMs(state, nowMs)
  const progressRatio = getFocusProgressRatio(state, nowMs)
  const countdownText = formatFocusCountdown(remainingMs)
  const elapsedMinutes = getElapsedFocusMinutes(state, nowMs)
  const dashOffset = RING_CIRCUMFERENCE * (1 - progressRatio)

  const presetOptions = FOCUS_TIMER_PRESETS.includes(
    state.plannedMinutes as (typeof FOCUS_TIMER_PRESETS)[number]
  )
    ? [...FOCUS_TIMER_PRESETS]
    : [state.plannedMinutes, ...FOCUS_TIMER_PRESETS]

  const toggleAmbient = () => {
    primeSoundChannel()
    const nextEnabled = !soundPrefs.ambientEnabled
    updateSoundPreferences({ ambientEnabled: nextEnabled })
    syncAmbientState()
  }

  const toggleCriterion = (id: string) => {
    setCheckedCriteriaIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  const handleConfirmComplete = async () => {
    if (submitting || state.completionHandled) return
    if (!vaultKey) {
      setFeedback({
        kind: 'error',
        text: 'Vault đang khóa nên không thể lưu tiến độ.',
      })
      return
    }
    const expectedGeneration = vaultMeta?.activeGeneration
    if (typeof expectedGeneration !== 'number') {
      setFeedback({
        kind: 'error',
        text: 'Phiên Vault chưa sẵn sàng để xác nhận.',
      })
      return
    }

    // Kiểm tra đủ tiêu chí khi là Lõi Quest
    if (target.kind === 'quest' && target.quest) {
      const requiredIds = target.quest.acceptanceCriteria.map((c) => c.id)
      if (checkedCriteriaIds.length < requiredIds.length) {
        playSoundEffect('pingMissing')
        setFeedback({
          kind: 'error',
          text: 'Hãy tick xác nhận đủ các tiêu chí của Lõi trước khi nhận XP.',
        })
        return
      }
    }

    primeSoundChannel()
    setSubmitting(true)
    setFeedback(null)

    try {
      const messages: string[] = []
      let didLevelUp = false

      if (target.kind === 'quest' && target.quest) {
        const beforeLedger = await listXpLedgerWithEnvelopeMeta({
          vaultKey,
          repository,
        }).catch(() => ({ entries: [] }))
        const prevLevel = buildRpgProfileFromLedger({
          entries: beforeLedger.entries,
          nowIso: new Date().toISOString(),
        }).overallLevel

        const result = await completeAugmentQuest({
          vaultKey,
          repository,
          quest: target.quest,
          verifiedCriterionIds: checkedCriteriaIds,
          expectedGeneration,
        })

        const afterLedger = await listXpLedgerWithEnvelopeMeta({
          vaultKey,
          repository,
        }).catch(() => ({ entries: [] }))
        const nextLevel = buildRpgProfileFromLedger({
          entries: afterLedger.entries,
          nowIso: new Date().toISOString(),
        }).overallLevel
        didLevelUp = nextLevel > prevLevel
        messages.push(
          didLevelUp
            ? `Lên cấp Lv.${nextLevel}! Hoàn thành Lõi (+${result.xpEntry.deltaXp} XP).`
            : `Hoàn thành Lõi (+${result.xpEntry.deltaXp} XP đã ghi vào XP Ledger).`
        )
      } else if (target.kind === 'task' && target.task) {
        await updateTask({
          vaultKey,
          repository,
          id: target.task.id,
          completed: true,
          expectedUpdatedAt: target.task.updatedAt,
          expectedEnvelopeUpdatedAt: target.taskEnvelopeUpdatedAt,
          expectedGeneration,
        })
        messages.push(`Đã đánh dấu hoàn thành công việc "${target.task.title}".`)
      }

      if (logStudyMinutes) {
        const draft = buildStudySessionNoteDraft({
          subject: target.subject || (target.category === 'study' ? 'Học tập' : 'Tập trung'),
          topic: target.title,
          plannedMinutes: state.plannedMinutes,
          elapsedMinutes,
          dateKey: getLocalDateKey(new Date()),
        })
        await createStudyNote({
          vaultKey,
          repository,
          input: {
            title: draft.title,
            subject: draft.subject,
            content: draft.content,
          },
          expectedGeneration,
        })
        messages.push(`Đã ghi nhận ${elapsedMinutes} phút vào Ghi chú học tập.`)
      }

      await refreshVaultState()
      markCompletionHandled()
      playSoundEffect(didLevelUp ? 'levelUp' : 'questComplete')
      setFeedback({
        kind: 'ok',
        text:
          messages.join(' ') ||
          `Đã hoàn tất phiên tập trung ${elapsedMinutes} phút!`,
      })
    } catch (err) {
      setFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể lưu kết quả phiên tập trung vào Vault.',
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (submitting || event.touches.length !== 1) {
      swipeRef.current = null
      return
    }
    const el = event.target as HTMLElement | null
    if (el?.closest('input, textarea, select')) {
      swipeRef.current = null
      return
    }
    const touch = event.touches[0]
    const rect = stageRef.current?.getBoundingClientRect()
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
      swipeRef.current = null
      return
    }
    swipeRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: performance.now(),
      stageWidth,
      axisLock: 'pending',
    }
  }

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const g = swipeRef.current
    if (!g || submitting || event.touches.length !== 1) return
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
    const stageEl = stageRef.current
    if (res.axisLock === 'rejected') {
      swipeRef.current = null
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

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const g = swipeRef.current
    swipeRef.current = null
    const stageEl = stageRef.current
    if (!g || g.axisLock !== 'horizontal' || event.changedTouches.length === 0) {
      if (stageEl) {
        stageEl.style.transition = ''
        stageEl.style.transform = ''
      }
      return
    }
    const release = evaluateEdgeSwipeRelease({
      startX: g.startX,
      endX: event.changedTouches[0].clientX,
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
      if (state.status === 'idle' || state.completionHandled) {
        stopAndClear()
      } else {
        minimizeFocusOverlay()
      }
    }
  }

  const kickerLabel =
    target.kind === 'quest'
      ? `VÒNG ${target.stageCode ?? 'LÕI'} · ${QUEST_AUGMENT_TIER_META[tier].label.toUpperCase()}${target.xpReward ? ` · +${target.xpReward} XP` : ''}`
      : target.kind === 'task'
        ? 'TẬP TRUNG CÔNG VIỆC'
        : `PHIÊN TẬP TRUNG · ${(target.subject || 'HỌC TẬP').toUpperCase()}`

  const statusBadgeText =
    state.status === 'running'
      ? 'Đang tập trung'
      : state.status === 'paused'
        ? 'Tạm dừng'
        : state.status === 'completed'
          ? 'Hoàn tất phiên!'
          : 'Sẵn sàng'

  const allQuestCriteriaChecked =
    target.kind !== 'quest' ||
    !target.quest ||
    checkedCriteriaIds.length >= target.quest.acceptanceCriteria.length

  const modalNode = (
    <div
      className={`tft-modal-backdrop tft-modal-tier-${tier} focus-modal-backdrop`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="focus-timer-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          if (state.status === 'idle' || state.completionHandled) {
            stopAndClear()
          } else {
            minimizeFocusOverlay()
          }
        }
      }}
    >
      <div
        ref={stageRef}
        className="tft-modal-stage focus-modal-stage"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          swipeRef.current = null
          if (stageRef.current) {
            stageRef.current.style.transition = ''
            stageRef.current.style.transform = ''
          }
        }}
      >
        <header className="tft-modal-header">
          <div className="tft-modal-title-group">
            <span className={`tft-stage-kicker tft-stage-kicker-${tier}`}>
              {kickerLabel}
            </span>
            <h2 id="focus-timer-modal-title" className="tft-modal-title focus-modal-title">
              {target.title}
            </h2>
          </div>

          <div className="tft-modal-header-actions">
            {state.status !== 'idle' && !state.completionHandled && (
              <button
                type="button"
                className="tft-topic-back-btn"
                onClick={minimizeFocusOverlay}
                disabled={submitting}
                aria-label="Thu nhỏ đồng hồ thành thanh nổi"
              >
                <span>Thu nhỏ</span>
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              className="tft-modal-close-btn"
              onClick={() =>
                state.status === 'idle' || state.completionHandled
                  ? stopAndClear()
                  : minimizeFocusOverlay()
              }
              disabled={submitting}
              aria-label="Đóng hoặc thu nhỏ bộ đếm tập trung"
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

        {/* Circular Hextech Timer Dial */}
        <div className="focus-dial-wrap">
          <div
            className={[
              'focus-dial-shell',
              `focus-dial-${tier}`,
              state.status === 'running' ? 'lucian-focus-breathing' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <svg
              className="focus-dial-svg"
              viewBox="0 0 200 200"
              aria-hidden="true"
            >
              <circle
                className="focus-dial-track"
                cx="100"
                cy="100"
                r={RING_RADIUS}
              />
              <circle
                className={`focus-dial-progress focus-dial-progress-${tier}`}
                cx="100"
                cy="100"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={dashOffset}
              />
            </svg>
            <div className="focus-dial-center">
              <AugmentTierEmblem
                tier={tier}
                category={target.category}
                size={28}
              />
              <strong
                className={
                  state.status === 'running' &&
                  remainingMs > 0 &&
                  remainingMs <= 10_000
                    ? 'focus-dial-clock lucian-focus-final-ten'
                    : 'focus-dial-clock'
                }
                aria-live="off"
                data-testid="focus-timer-clock"
              >
                {countdownText}
              </strong>
              <span
                className={[
                  'focus-dial-status',
                  state.status === 'running' ? 'focus-dial-status-live' : '',
                  state.status === 'completed' ? 'focus-dial-status-done' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {statusBadgeText}
              </span>
            </div>
          </div>
        </div>

        {/* Presets & Ambient Toggle Bar (hidden once completed) */}
        {state.status !== 'completed' && (
          <div className="focus-config-strip">
            <div
              className="focus-preset-row"
              role="group"
              aria-label="Chọn thời lượng tập trung"
            >
              {presetOptions.map((min) => (
                <button
                  key={min}
                  type="button"
                  className={
                    state.plannedMinutes === min
                      ? 'focus-preset-chip focus-preset-chip-active'
                      : 'focus-preset-chip'
                  }
                  aria-pressed={state.plannedMinutes === min}
                  disabled={state.status === 'running'}
                  onClick={() => reset(min)}
                >
                  {min}p
                </button>
              ))}
            </div>

            <button
              type="button"
              className={
                soundPrefs.ambientEnabled
                  ? 'focus-ambient-btn focus-ambient-btn-on'
                  : 'focus-ambient-btn'
              }
              aria-pressed={soundPrefs.ambientEnabled}
              onClick={toggleAmbient}
            >
              <span className="focus-ambient-dot" aria-hidden="true" />
              <span>
                {soundPrefs.ambientEnabled ? 'Nhạc nền: Bật' : 'Nhạc nền: Tắt'}
              </span>
            </button>
          </div>
        )}

        {/* Primary Timer Controls vs Completion Confirmation Card */}
        {state.status === 'completed' ? (
          <div className="focus-complete-panel tft-step-enter">
            {!state.completionHandled ? (
              <>
                <div className="focus-complete-banner">
                  <UiIcon name="trophy" size={20} />
                  <div>
                    <strong>Hoàn thành {elapsedMinutes} phút tập trung!</strong>
                    <p>
                      Xác nhận bên dưới để ghi nhận tiến độ hợp lệ vào Vault.
                    </p>
                  </div>
                </div>

                {target.kind === 'quest' && target.quest && (
                  <div className="focus-complete-criteria">
                    <p className="tft-criteria-hint">
                      Tick tiêu chí đã hoàn tất để mở khóa +{target.quest.reward.xpReward} XP:
                    </p>
                    <ul className="tft-criteria-checklist">
                      {target.quest.acceptanceCriteria.map((criterion) => {
                        const checked = checkedCriteriaIds.includes(criterion.id)
                        return (
                          <li key={criterion.id}>
                            <label className="tft-criteria-check-label">
                              <input
                                type="checkbox"
                                className="task-checkbox"
                                checked={checked}
                                onChange={() => toggleCriterion(criterion.id)}
                                disabled={submitting}
                              />
                              <span>{criterion.text}</span>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}

                <label className="focus-log-study-check">
                  <input
                    type="checkbox"
                    className="task-checkbox"
                    checked={logStudyMinutes}
                    onChange={(event) => setLogStudyMinutes(event.target.checked)}
                    disabled={submitting}
                  />
                  <span>
                    Lưu {elapsedMinutes} phút tập trung vào Ghi chú học tập
                  </span>
                </label>

                <div className="focus-complete-actions">
                  <button
                    type="button"
                    className={`tft-select-btn tft-select-btn-${tier}`}
                    onClick={() => void handleConfirmComplete()}
                    disabled={
                      submitting ||
                      (target.kind === 'quest' && !allQuestCriteriaChecked) ||
                      (target.kind === 'study' && !logStudyMinutes)
                    }
                  >
                    {submitting
                      ? 'Đang lưu vào Vault…'
                      : target.kind === 'quest'
                        ? `Hoàn thành Lõi (+${target.xpReward ?? 0} XP)`
                        : target.kind === 'task'
                          ? 'Hoàn thành Công việc này'
                          : `Lưu ${elapsedMinutes}p vào Học tập`}
                  </button>
                  <button
                    type="button"
                    className="focus-secondary-btn"
                    onClick={stopAndClear}
                    disabled={submitting}
                  >
                    Chỉ nghỉ / Đóng
                  </button>
                </div>
              </>
            ) : (
              <div className="focus-complete-actions">
                <button
                  type="button"
                  className={`tft-select-btn tft-select-btn-${tier}`}
                  onClick={stopAndClear}
                >
                  Xong · Đóng đồng hồ
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="focus-controls-stack">
            <div className="focus-primary-row">
              {state.status === 'running' ? (
                <button
                  type="button"
                  className="focus-pause-btn"
                  onClick={pause}
                >
                  Tạm dừng
                </button>
              ) : (
                <button
                  type="button"
                  className={`tft-select-btn tft-select-btn-${tier}`}
                  onClick={start}
                >
                  {state.status === 'paused' ? 'Tiếp tục tập trung' : 'Bắt đầu tập trung'}
                </button>
              )}
            </div>

            <div className="focus-secondary-row">
              {state.status === 'running' ? (
                <>
                  <button
                    type="button"
                    className="focus-secondary-btn"
                    onClick={minimizeFocusOverlay}
                  >
                    Thu nhỏ (chạy nền)
                  </button>
                  <button
                    type="button"
                    className="focus-secondary-btn"
                    onClick={finishEarly}
                  >
                    Chốt phiên sớm
                  </button>
                </>
              ) : state.status === 'paused' ? (
                <>
                  <button
                    type="button"
                    className="focus-secondary-btn"
                    onClick={() => reset(state.plannedMinutes)}
                  >
                    Đặt lại
                  </button>
                  <button
                    type="button"
                    className="focus-secondary-btn"
                    onClick={finishEarly}
                  >
                    Chốt phiên sớm
                  </button>
                  <button
                    type="button"
                    className="focus-secondary-btn focus-secondary-danger"
                    onClick={stopAndClear}
                  >
                    Hủy phiên
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="focus-secondary-btn"
                  onClick={stopAndClear}
                >
                  Đóng
                </button>
              )}
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={
              feedback.kind === 'error'
                ? 'vault-error-banner'
                : 'vault-info-banner'
            }
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            {feedback.text}
          </div>
        )}
      </div>
    </div>
  )

  return typeof document !== 'undefined'
    ? createPortal(modalNode, document.body)
    : modalNode
}

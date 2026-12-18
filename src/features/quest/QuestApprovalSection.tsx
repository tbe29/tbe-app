import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useCalendarSession } from '../../app/CalendarSessionContext'
import { useVault } from '../../app/vaultContextInstance'
import {
  SKILL_DOMAIN_DEFINITIONS,
  type EditProposalPatch,
  type PersistedRPGProfile,
  type Quest,
  type QuestDifficulty,
  type QuestEffortFeedback,
  type QuestFeedbackReasonCode,
  type QuestProposal,
} from '../../domain/quest'
import { buildDerivedCalendarProjection, toPlannerCalendarContext } from '../../services/ai/calendarIntelligence'
import {
  loadPersistedAiControlState,
  resolveEffectivePermittedAiScopes,
} from '../../services/ai/aiControlStore'
import { getLocalDateKey } from '../../utils/dateKey'
import { useOpenSettingsModule } from '../settings/SettingsNavigationContext'
import { MutationConflictError } from '../mutationGuard'
import {
  acceptQuestProposalRecord,
  editAndAcceptQuestProposalRecord,
  listAcceptedQuestsWithEnvelopeMeta,
  QuestApprovalConflictError,
} from './questApprovalService'
import {
  completeQuestRecord,
  inspectRpgConsistency,
  QuestExecutionConflictError,
  rebuildRpgProfileFromLedger,
  startQuestRecord,
  type RpgConsistencyStatus,
} from './questExecutionService'
import {
  deferQuestProposalRecord,
  editStagedQuestProposal,
  listQuestProposalsWithEnvelopeMeta,
  QuestQuotaExceededError,
  rejectQuestProposalRecord,
  reopenDeferredQuestProposalRecord,
  stageQuestProposal,
} from './questProposalService'
import { buildStudyImprovementRawProposal } from '../study/studySessionHelper'
import { listStudyNotesWithEnvelopeMeta } from '../studyNoteService'
import {
  buildTftImprovementRawProposal,
  computeTftPracticeStats,
  listTftMatchReviewsWithEnvelopeMeta,
} from '../tft/tftService'
import { QuestAugmentPicker } from './QuestAugmentPicker'
import {
  selectQuestAugmentAndAccept,
  type QuestAugmentCard,
} from './questAugmentService'
import {
  previewQuestIntelligencePipeline,
  runAndStageQuestIntelligencePipeline,
  type QuestIntelligencePreviewResult,
} from './questIntelligencePipeline'

const DIFFICULTY_LABEL: Record<QuestDifficulty, string> = {
  easy: 'Dễ',
  normal: 'Vừa',
  hard: 'Khó',
  epic: 'Rất khó (Epic)',
}

const CATEGORY_LABEL: Record<QuestProposal['category'], string> = {
  study: 'Học tập',
  tft: 'Chiến thuật / TFT',
  life: 'Phát triển cá nhân',
}

const FEEDBACK_REASON_OPTIONS: Array<{ value: '' | QuestFeedbackReasonCode; label: string }> = [
  { value: '', label: 'Bỏ qua lý do' },
  { value: 'not_enough_time', label: 'Thiếu thời gian' },
  { value: 'too_difficult', label: 'Quá khó' },
  { value: 'unclear', label: 'Chưa rõ tiêu chí' },
  { value: 'no_longer_relevant', label: 'Không còn phù hợp' },
  { value: 'priority_changed', label: 'Đổi ưu tiên' },
  { value: 'other', label: 'Lý do khác' },
]

function formatIsoDate(value: string): string {
  const datePart = value.slice(0, 10)
  const [y, m, d] = datePart.split('-').map(Number)
  if (!y || !m || !d) return datePart
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
}

export function QuestApprovalSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const calendarSession = useCalendarSession()
  const openSettingsModule = useOpenSettingsModule()
  const [proposals, setProposals] = useState<QuestProposal[]>([])
  const [acceptedQuests, setAcceptedQuests] = useState<Quest[]>([])
  const [rpgProfile, setRpgProfile] = useState<PersistedRPGProfile | null>(null)
  const [rpgStatus, setRpgStatus] = useState<RpgConsistencyStatus>('EMPTY_CONSISTENT')
  const [intelligencePreview, setIntelligencePreview] =
    useState<QuestIntelligencePreviewResult | null>(null)
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [questEnvelopeVersions, setQuestEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)

  const [expandedProposalId, setExpandedProposalId] = useState<string | null>(null)
  const [editingProposal, setEditingProposal] = useState<QuestProposal | null>(null)
  const [editEnvelopeUpdatedAt, setEditEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [editGeneration, setEditGeneration] = useState<number | undefined>(undefined)

  const [editTitle, setEditTitle] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editDifficulty, setEditDifficulty] = useState<QuestDifficulty>('normal')
  const [editEstMinutes, setEditEstMinutes] = useState('30')
  const [editDeadline, setEditDeadline] = useState('')
  const [editCriteriaText, setEditCriteriaText] = useState('')

  // Optional completion verification & feedback per active Quest
  const [checkedCriteriaByQuest, setCheckedCriteriaByQuest] = useState<Record<string, string[]>>({})
  const [actualMinutesByQuest, setActualMinutesByQuest] = useState<Record<string, string>>({})
  const [effortByQuest, setEffortByQuest] = useState<Record<string, '' | QuestEffortFeedback>>({})

  // Optional defer/reject confirmation + optional reason
  const [confirmAction, setConfirmAction] = useState<{
    proposalId: string
    kind: 'defer' | 'reject'
  } | null>(null)
  const [reasonCodeChoice, setReasonCodeChoice] = useState<'' | QuestFeedbackReasonCode>('')

  const [busyRecordId, setBusyRecordId] = useState<string | null>(null)
  const [selectingAugmentId, setSelectingAugmentId] = useState<string | null>(null)
  const [plannerFocus, setPlannerFocus] = useState<'auto' | 'study' | 'tft' | 'life'>('auto')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const sessionEpochRef = useRef(0)
  const actionInFlightRef = useRef(false)
  const editGenerationRef = useRef<number | undefined>(undefined)
  const abortControllerRef = useRef<AbortController | null>(null)
  const vaultRef = useRef<{
    vaultKey: CryptoKey | null
    generation: number | undefined
  }>({
    vaultKey,
    generation: vaultMeta?.activeGeneration,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortControllerRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    vaultRef.current = {
      vaultKey,
      generation: vaultMeta?.activeGeneration,
    }
    sessionEpochRef.current += 1
    actionInFlightRef.current = false
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
  }, [vaultKey, vaultMeta?.activeGeneration])

  const reloadAll = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    const capturedEpoch = sessionEpochRef.current
    const todayKey = getLocalDateKey()
    const permCalendar = loadPersistedAiControlState().permissionPolicy.scopes.calendar === true
    const derivedCalendar = buildDerivedCalendarProjection({
      sessionStatus: calendarSession.status,
      events: calendarSession.events,
      lastSyncedAt: calendarSession.lastSyncedAt,
      calendarPermissionGranted: permCalendar,
      todayDateKey: todayKey,
    })
    const plannerCalendarCtx = toPlannerCalendarContext(derivedCalendar)

    try {
      const [proposalRes, questRes, rpgCheck, previewRes] = await Promise.all([
        listQuestProposalsWithEnvelopeMeta({ vaultKey, repository }),
        listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository }),
        inspectRpgConsistency({ vaultKey, repository }),
        typeof capturedGeneration === 'number'
          ? previewQuestIntelligencePipeline({
              vaultKey,
              repository,
              expectedGeneration: capturedGeneration,
              calendarContext: plannerCalendarCtx,
              allowedScopes: resolveEffectivePermittedAiScopes(),
            }).catch(() => null)
          : Promise.resolve(null),
      ])
      if (
        !mountedRef.current ||
        sessionEpochRef.current !== capturedEpoch ||
        vaultRef.current.vaultKey !== vaultKey
      ) {
        return
      }
      setProposals(proposalRes.proposals)
      setEnvelopeVersions(proposalRes.envelopeUpdatedAtById)
      setAcceptedQuests(questRes.quests)
      setQuestEnvelopeVersions(questRes.envelopeUpdatedAtById)
      setRpgProfile(rpgCheck.storedProfile)
      setRpgStatus(rpgCheck.status)
      setIntelligencePreview(previewRes)
      setLoadedGeneration(capturedGeneration)
      setConfirmAction(null)
    } catch {
      if (mountedRef.current && sessionEpochRef.current === capturedEpoch) {
        setError('Không thể tải danh sách đề xuất và tiến độ Quest.')
      }
    } finally {
      if (mountedRef.current && sessionEpochRef.current === capturedEpoch) {
        setIsLoading(false)
      }
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, calendarSession.status, calendarSession.events, calendarSession.lastSyncedAt])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    const capturedEpoch = sessionEpochRef.current
    const todayKey = getLocalDateKey()
    const permCalendar = loadPersistedAiControlState().permissionPolicy.scopes.calendar === true
    const derivedCalendar = buildDerivedCalendarProjection({
      sessionStatus: calendarSession.status,
      events: calendarSession.events,
      lastSyncedAt: calendarSession.lastSyncedAt,
      calendarPermissionGranted: permCalendar,
      todayDateKey: todayKey,
    })
    const plannerCalendarCtx = toPlannerCalendarContext(derivedCalendar)

    void Promise.all([
      listQuestProposalsWithEnvelopeMeta({ vaultKey, repository }),
      listAcceptedQuestsWithEnvelopeMeta({ vaultKey, repository }),
      inspectRpgConsistency({ vaultKey, repository }),
      typeof capturedGeneration === 'number'
        ? previewQuestIntelligencePipeline({
            vaultKey,
            repository,
            expectedGeneration: capturedGeneration,
            calendarContext: plannerCalendarCtx,
            allowedScopes: resolveEffectivePermittedAiScopes(),
          }).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([proposalRes, questRes, rpgCheck, previewRes]) => {
        if (
          cancelled ||
          !mountedRef.current ||
          sessionEpochRef.current !== capturedEpoch ||
          vaultRef.current.vaultKey !== vaultKey
        ) {
          return
        }
        setProposals(proposalRes.proposals)
        setEnvelopeVersions(proposalRes.envelopeUpdatedAtById)
        setAcceptedQuests(questRes.quests)
        setQuestEnvelopeVersions(questRes.envelopeUpdatedAtById)
        setRpgProfile(rpgCheck.storedProfile)
        setRpgStatus(rpgCheck.status)
        setIntelligencePreview(previewRes)
        setLoadedGeneration(capturedGeneration)
        setConfirmAction(null)
        if (editGenerationRef.current !== undefined && capturedGeneration !== editGenerationRef.current) {
          editGenerationRef.current = undefined
          setEditingProposal(null)
          setEditEnvelopeUpdatedAt(undefined)
          setEditGeneration(undefined)
        }
      })
      .catch(() => {
        if (!cancelled && mountedRef.current && sessionEpochRef.current === capturedEpoch) {
          setError('Không thể tải danh sách đề xuất và tiến độ Quest.')
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current && sessionEpochRef.current === capturedEpoch) {
          setIsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision, calendarSession.status, calendarSession.events, calendarSession.lastSyncedAt])

  const startEditing = (proposal: QuestProposal) => {
    setEditingProposal(proposal)
    setEditEnvelopeUpdatedAt(envelopeVersions[proposal.proposalId])
    const gen = loadedGeneration ?? vaultMeta?.activeGeneration
    editGenerationRef.current = gen
    setEditGeneration(gen)
    setEditTitle(proposal.title)
    setEditDescription(proposal.description)
    setEditDifficulty(proposal.difficulty)
    setEditEstMinutes(String(proposal.estMinutes))
    setEditDeadline(proposal.suggestedDeadline?.slice(0, 10) ?? '')
    setEditCriteriaText(proposal.acceptanceCriteria.map((c) => c.text).join('\n'))
    setExpandedProposalId(proposal.proposalId)
    setError(null)
    setNotice(null)
  }

  const closeEditing = () => {
    editGenerationRef.current = undefined
    setEditingProposal(null)
    setEditEnvelopeUpdatedAt(undefined)
    setEditGeneration(undefined)
  }

  const buildPatchFromForm = (): EditProposalPatch => {
    const minutes = Number(editEstMinutes)
    const criteriaLines = editCriteriaText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    return {
      title: editTitle,
      description: editDescription,
      difficulty: editDifficulty,
      estMinutes: minutes,
      ...(editDeadline.trim() ? { suggestedDeadline: editDeadline.trim() } : {}),
      acceptanceCriteriaTexts: criteriaLines,
    }
  }

  const handleOperationError = async (err: unknown, capturedEpoch: number) => {
    if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) {
      return
    }
    if (err instanceof MutationConflictError) {
      if (err.code === 'GENERATION_MISMATCH') {
        setError(
          'Phiên Vault đã thay đổi ở nơi khác. Thao tác bị từ chối để bảo vệ dữ liệu; hãy tải lại trang.'
        )
        return
      }
      setError('Dữ liệu Quest vừa được cập nhật ở nơi khác. Danh sách đã được tải lại.')
      await reloadAll()
      return
    }
    if (err instanceof QuestApprovalConflictError || err instanceof QuestExecutionConflictError) {
      setError(err.message)
      await reloadAll()
      return
    }
    setError(err instanceof Error ? err.message : 'Thao tác Quest thất bại.')
  }

  const runVaultAction = async (
    targetId: string,
    overrideGeneration: number | undefined,
    action: (ctx: {
      vaultKey: CryptoKey
      expectedGeneration: number
      capturedEpoch: number
      abortSignal: AbortSignal
      assertSameSession: () => boolean
    }) => Promise<string>
  ) => {
    if (!vaultKey || isLoading || busyRecordId !== null || actionInFlightRef.current) return
    const expectedGeneration = overrideGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof expectedGeneration !== 'number' || expectedGeneration < 1) {
      setError('Chưa xác định được thế hệ Vault hiện tại. Vui lòng tải lại.')
      return
    }

    actionInFlightRef.current = true
    const capturedEpoch = sessionEpochRef.current
    const capturedKey = vaultKey
    const controller = new AbortController()
    abortControllerRef.current = controller

    setBusyRecordId(targetId)
    setError(null)
    setNotice(null)

    const assertSameSession = () =>
      mountedRef.current &&
      sessionEpochRef.current === capturedEpoch &&
      vaultRef.current.vaultKey === capturedKey &&
      vaultRef.current.generation === expectedGeneration

    let succeededMsg: string | null = null
    try {
      succeededMsg = await action({
        vaultKey: capturedKey,
        expectedGeneration,
        capturedEpoch,
        abortSignal: controller.signal,
        assertSameSession,
      })
    } catch (err) {
      await handleOperationError(err, capturedEpoch)
    } finally {
      actionInFlightRef.current = false
    }

    if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) {
      return
    }

    if (succeededMsg !== null) {
      closeEditing()
      setConfirmAction(null)
      setReasonCodeChoice('')
      try {
        await refreshVaultState()
      } catch {
        // Vault refresh fallback
      }
      await reloadAll()
      if (mountedRef.current && sessionEpochRef.current === capturedEpoch) {
        setNotice(succeededMsg)
      }
    }

    if (mountedRef.current && sessionEpochRef.current === capturedEpoch) {
      setBusyRecordId(null)
    }
  }

  const handleAccept = async (proposal: QuestProposal, patch?: EditProposalPatch) => {
    const genOverride =
      editingProposal?.proposalId === proposal.proposalId ? editGeneration : undefined
    const expectedEnvUpdatedAt =
      editingProposal?.proposalId === proposal.proposalId
        ? editEnvelopeUpdatedAt
        : envelopeVersions[proposal.proposalId]

    await runVaultAction(
      proposal.proposalId,
      genOverride,
      async ({ vaultKey: key, expectedGeneration, abortSignal, assertSameSession }) => {
        const res = patch
          ? await editAndAcceptQuestProposalRecord({
              vaultKey: key,
              repository,
              proposalId: proposal.proposalId,
              expectedGeneration,
              expectedUpdatedAt: proposal.updatedAt,
              expectedEnvelopeUpdatedAt: expectedEnvUpdatedAt,
              patch,
              abortSignal,
              assertSessionActiveBeforeCommit: assertSameSession,
            })
          : await acceptQuestProposalRecord({
              vaultKey: key,
              repository,
              proposalId: proposal.proposalId,
              expectedGeneration,
              expectedUpdatedAt: proposal.updatedAt,
              expectedEnvelopeUpdatedAt: expectedEnvUpdatedAt,
              abortSignal,
              assertSessionActiveBeforeCommit: assertSameSession,
            })

        return res.alreadyAccepted
          ? `Quest "${res.quest.title}" đã được chấp nhận trước đó.`
          : `Đã chấp nhận Quest "${res.quest.title}" và tạo Task liên kết.`
      }
    )
  }

  const handleSaveDraft = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editingProposal) return
    const patch = buildPatchFromForm()
    await runVaultAction(
      editingProposal.proposalId,
      editGeneration,
      async ({ vaultKey: key, expectedGeneration }) => {
        const res = await editStagedQuestProposal({
          vaultKey: key,
          repository,
          proposalId: editingProposal.proposalId,
          expectedGeneration,
          expectedUpdatedAt: editingProposal.updatedAt,
          expectedEnvelopeUpdatedAt: editEnvelopeUpdatedAt,
          patch,
        })
        return `Đã lưu chỉnh sửa đề xuất "${res.proposal.title}".`
      }
    )
  }

  const handleConfirmDeferOrReject = async (
    proposal: QuestProposal,
    kind: 'defer' | 'reject'
  ) => {
    await runVaultAction(
      proposal.proposalId,
      undefined,
      async ({ vaultKey: key, expectedGeneration }) => {
        const chosenReason = reasonCodeChoice || undefined
        if (kind === 'defer') {
          const res = await deferQuestProposalRecord({
            vaultKey: key,
            repository,
            proposalId: proposal.proposalId,
            expectedGeneration,
            expectedUpdatedAt: proposal.updatedAt,
            expectedEnvelopeUpdatedAt: envelopeVersions[proposal.proposalId],
            ...(chosenReason ? { reasonCode: chosenReason } : {}),
          })
          return `Đã hoãn đề xuất "${res.proposal.title}".`
        }
        const res = await rejectQuestProposalRecord({
          vaultKey: key,
          repository,
          proposalId: proposal.proposalId,
          expectedGeneration,
          expectedUpdatedAt: proposal.updatedAt,
          expectedEnvelopeUpdatedAt: envelopeVersions[proposal.proposalId],
          ...(chosenReason ? { reasonCode: chosenReason } : {}),
        })
        return `Đã từ chối đề xuất "${res.proposal.title}".`
      }
    )
  }

  const handleReopen = async (proposal: QuestProposal) => {
    await runVaultAction(
      proposal.proposalId,
      undefined,
      async ({ vaultKey: key, expectedGeneration }) => {
        const res = await reopenDeferredQuestProposalRecord({
          vaultKey: key,
          repository,
          proposalId: proposal.proposalId,
          expectedGeneration,
          expectedUpdatedAt: proposal.updatedAt,
          expectedEnvelopeUpdatedAt: envelopeVersions[proposal.proposalId],
        })
        return `Đã mở lại đề xuất "${res.proposal.title}".`
      }
    )
  }

  const handleStartQuest = async (quest: Quest) => {
    await runVaultAction(
      quest.id,
      undefined,
      async ({ vaultKey: key, expectedGeneration, abortSignal, assertSameSession }) => {
        const res = await startQuestRecord({
          vaultKey: key,
          repository,
          questId: quest.id,
          expectedGeneration,
          expectedUpdatedAt: quest.updatedAt,
          expectedEnvelopeUpdatedAt: questEnvelopeVersions[quest.id],
          abortSignal,
          assertSessionActiveBeforeCommit: assertSameSession,
        })
        return `Đã bắt đầu Quest "${res.quest.title}".`
      }
    )
  }

  const toggleCriterion = (questId: string, criterionId: string) => {
    setCheckedCriteriaByQuest((prev) => {
      const current = prev[questId] ?? []
      const exists = current.includes(criterionId)
      return {
        ...prev,
        [questId]: exists
          ? current.filter((id) => id !== criterionId)
          : [...current, criterionId],
      }
    })
  }

  const handleCompleteQuest = async (quest: Quest) => {
    const checked = checkedCriteriaByQuest[quest.id] ?? []
    const rawActual = (actualMinutesByQuest[quest.id] ?? '').trim()
    const actualMinutes = rawActual ? Number(rawActual) : undefined
    const effortFeedback = effortByQuest[quest.id] || undefined

    await runVaultAction(
      quest.id,
      undefined,
      async ({ vaultKey: key, expectedGeneration, abortSignal, assertSameSession }) => {
        const res = await completeQuestRecord({
          vaultKey: key,
          repository,
          questId: quest.id,
          verifiedCriterionIds: checked,
          expectedGeneration,
          expectedUpdatedAt: quest.updatedAt,
          expectedEnvelopeUpdatedAt: questEnvelopeVersions[quest.id],
          ...(actualMinutes !== undefined ? { actualMinutes } : {}),
          ...(effortFeedback !== undefined ? { effortFeedback } : {}),
          abortSignal,
          assertSessionActiveBeforeCommit: assertSameSession,
        })
        if (res.alreadyCompleted) {
          return `Quest "${res.quest.title}" đã hoàn thành trước đó (XP giữ nguyên).`
        }
        return `Hoàn thành "${res.quest.title}"! Nhận +${res.xpEntry.deltaXp} XP (Cấp ${res.rpgProfile.overallLevel}).`
      }
    )
  }

  const handleRebuildRpg = async (allowOverwriteInvalidProfile = false) => {
    await runVaultAction(
      'rpg_profile_v1',
      undefined,
      async ({ vaultKey: key, expectedGeneration, abortSignal, assertSameSession }) => {
        const rebuilt = await rebuildRpgProfileFromLedger({
          vaultKey: key,
          repository,
          expectedGeneration,
          allowOverwriteInvalidProfile,
          abortSignal,
          assertSessionActiveBeforeCommit: assertSameSession,
        })
        return `Đã đồng bộ lại RPG Profile từ XP Ledger (Cấp ${rebuilt.profile.overallLevel}, ${rebuilt.profile.totalXp} XP).`
      }
    )
  }

  const handleStageLocalSmartProposal = async () => {
    const todayKey = getLocalDateKey()
    const permCalendar = loadPersistedAiControlState().permissionPolicy.scopes.calendar === true
    const derivedCalendar = buildDerivedCalendarProjection({
      sessionStatus: calendarSession.status,
      events: calendarSession.events,
      lastSyncedAt: calendarSession.lastSyncedAt,
      calendarPermissionGranted: permCalendar,
      todayDateKey: todayKey,
    })
    const plannerCalendarCtx = toPlannerCalendarContext(derivedCalendar)

    await runVaultAction(
      'planner_stage',
      undefined,
      async ({ vaultKey: key, expectedGeneration, abortSignal, assertSameSession }) => {
        if (plannerFocus === 'tft') {
          try {
            const { matches } = await listTftMatchReviewsWithEnvelopeMeta({
              vaultKey: key,
              repository,
            })
            const stats = computeTftPracticeStats(matches)
            const staged = await stageQuestProposal({
              vaultKey: key,
              repository,
              rawProposal: buildTftImprovementRawProposal({
                stats,
                latestMatch: matches[0] ?? null,
                vaultGeneration: expectedGeneration,
              }),
              expectedGeneration,
            })
            return staged.deduplicated
              ? `Đề xuất TFT "${staged.proposal.title}" đã tồn tại ở trạng thái chờ duyệt.`
              : `Đã tạo 1 đề xuất TFT "${staged.proposal.title}" ở trạng thái chờ duyệt.`
          } catch (err) {
            if (err instanceof QuestQuotaExceededError) return err.message
            throw err
          }
        }
        if (plannerFocus === 'study') {
          try {
            const { notes } = await listStudyNotesWithEnvelopeMeta({
              vaultKey: key,
              repository,
            })
            const latestNote = notes[0]
            const staged = await stageQuestProposal({
              vaultKey: key,
              repository,
              rawProposal: buildStudyImprovementRawProposal({
                subject: latestNote?.subject || 'Học tập trọng tâm',
                topic: latestNote?.title || 'Ôn tập và tóm tắt kiến thức chính',
                targetMinutes: 25,
                vaultGeneration: expectedGeneration,
                existingNotesCount: notes.length,
              }),
              expectedGeneration,
            })
            return staged.deduplicated
              ? `Đề xuất Học tập "${staged.proposal.title}" đã tồn tại ở trạng thái chờ duyệt.`
              : `Đã tạo 1 đề xuất Học tập "${staged.proposal.title}" ở trạng thái chờ duyệt.`
          } catch (err) {
            if (err instanceof QuestQuotaExceededError) return err.message
            throw err
          }
        }
        const res = await runAndStageQuestIntelligencePipeline({
          vaultKey: key,
          repository,
          expectedGeneration,
          calendarContext: plannerCalendarCtx,
          maxProposalsToPlan: 1,
          abortSignal,
          assertSessionActiveBeforeCommit: assertSameSession,
          allowedScopes: resolveEffectivePermittedAiScopes(),
        })
        if (res.stagedItems.length > 0) {
          const item = res.stagedItems[0]
          if (item.deduplicated) {
            return `Đề xuất "${item.proposal.title}" đã tồn tại ở trạng thái chờ duyệt.`
          }
          return `Đã tạo 1 đề xuất mới "${item.proposal.title}" ở trạng thái chờ duyệt.`
        }
        if (res.quotaBlockedReason === 'PENDING_BACKLOG_FULL' || res.plannerResult.status === 'skipped_backlog_full') {
          return 'Hàng đợi đề xuất chờ duyệt đã đầy (tối đa 3), hãy duyệt hoặc hoãn bớt trước.'
        }
        if (res.quotaBlockedReason === 'DAILY_PROPOSAL_QUOTA_REACHED' || res.plannerResult.status === 'skipped_daily_quota_reached') {
          return 'Đã đạt giới hạn 3 đề xuất mới trong ngày hôm nay.'
        }
        if (res.plannerResult.status === 'blocked_overloaded') {
          return 'Đang có nhiều Quest mở (>= 4), tạm giữ nguyên để tránh quá tải.'
        }
        return 'Chưa có thêm đề xuất mới phù hợp từ dữ liệu hiện tại.'
      }
    )
  }

  const handleSelectAugmentCard = async (card: QuestAugmentCard): Promise<boolean> => {
    setSelectingAugmentId(card.optionId)
    let succeeded = false
    try {
      await runVaultAction(
        `augment:${card.optionId}`,
        undefined,
        async ({ vaultKey: key, expectedGeneration }) => {
          const result = await selectQuestAugmentAndAccept({
            vaultKey: key,
            repository,
            card,
            expectedGeneration,
          })
          succeeded = true
          return `Đã nhận ${card.tierLabel} “${result.quest.title}” và tạo Task liên kết (0 XP cho tới khi bạn xác nhận hoàn thành).`
        }
      )
      return succeeded
    } finally {
      setSelectingAugmentId(null)
    }
  }

  const pendingProposals = proposals.filter(
    (p) => p.status === 'pending_approval' || p.status === 'edited'
  )
  const deferredProposals = proposals.filter((p) => p.status === 'deferred')
  const processedProposals = proposals.filter(
    (p) =>
      p.status !== 'pending_approval' &&
      p.status !== 'edited' &&
      p.status !== 'deferred'
  )

  const activeQuests = acceptedQuests.filter(
    (q) => q.status === 'accepted' || q.status === 'in_progress'
  )

  const STATUS_LABEL: Record<string, string> = {
    accepted: 'Đã chấp nhận',
    in_progress: 'Đang thực hiện',
    completed: 'Đã hoàn thành',
    rejected: 'Đã từ chối',
    expired: 'Hết hạn',
    cancelled: 'Đã hủy',
  }

  const displayLevel = rpgProfile?.overallLevel ?? 1
  const displayTotalXp = rpgProfile?.totalXp ?? 0
  const displayCurrXp = rpgProfile?.currentLevelXp ?? 0
  const displayNextXp = rpgProfile?.nextLevelXpRequired ?? 100

  return (
    <section className="surface-card" aria-labelledby="quests-approval-heading">
      <div className="card-header">
        <h2 id="quests-approval-heading" className="card-title">
          Đề xuất &amp; Thực thi Quest
        </h2>
        <div className="card-header-meta">
          <span className="phase-tag">{pendingProposals.length} chờ duyệt</span>
          {activeQuests.length > 0 && (
            <span className="phase-tag">{activeQuests.length} đang làm</span>
          )}
          {openSettingsModule && (
            <button
              type="button"
              className="dashboard-link-btn dashboard-header-link"
              onClick={() => openSettingsModule('rpg')}
            >
              Hồ sơ RPG →
            </button>
          )}
        </div>
      </div>

      {/* Compact RPG Progression Strip */}
      <div className="vault-info-banner" role="status" aria-label="Tiến độ RPG">
        <div>
          <strong>Cấp {displayLevel}</strong> · {displayTotalXp} XP ({displayCurrXp}/{displayNextXp} lên cấp)
        </div>
        {rpgProfile && (
          <div className="task-due">
            Study Lv.{rpgProfile.skills.study.level} · TFT Lv.{rpgProfile.skills.tft.level} · Life Lv.{rpgProfile.skills.life.level}
          </div>
        )}
        {(rpgStatus === 'ORPHAN_COMPLETED_QUEST' || rpgStatus === 'INVALID_LEDGER_DATA') && (
          <div className="vault-error-banner" role="alert" style={{ marginTop: '0.5rem' }}>
            Phát hiện sai lệch dữ liệu XP/Quest cần kiểm tra thủ công; giữ nguyên Profile và Ledger hiện có.
          </div>
        )}
        {rpgStatus === 'PROFILE_INVALID' && (
          <div className="vault-error-banner" role="alert" style={{ marginTop: '0.5rem' }}>
            <div>Bản ghi RPG Profile hiện có bị hỏng hoặc sai cấu trúc. Hệ thống không tự động ghi đè để tránh mất trạng thái phần thưởng; hãy kiểm tra hoặc xác nhận khôi phục từ XP Ledger.</div>
            <div className="selftest-button-row" style={{ marginTop: '0.5rem' }}>
              <button
                type="button"
                className="journal-danger-btn"
                onClick={() => void handleRebuildRpg(true)}
                disabled={isLoading || busyRecordId !== null}
              >
                Khôi phục RPG Profile từ XP Ledger
              </button>
            </div>
          </div>
        )}
        {(rpgStatus === 'PROFILE_MISSING' || rpgStatus === 'PROFILE_STALE_OR_MISMATCHED') && (
          <div className="selftest-button-row" style={{ marginTop: '0.5rem' }}>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => void handleRebuildRpg(false)}
              disabled={isLoading || busyRecordId !== null}
            >
              Đồng bộ RPG từ XP Ledger
            </button>
          </div>
        )}
      </div>

      <QuestAugmentPicker
        busy={isLoading || busyRecordId !== null}
        selectingOptionId={selectingAugmentId}
        onSelectAugment={handleSelectAugmentCard}
      />

      {intelligencePreview && (
        <details className="vault-info-banner coach-panel" style={{ marginBottom: '0.75rem' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            Phân tích tiến độ &amp; Gợi ý Quest ({intelligencePreview.recommendationsResult.recommendations.length} gợi ý)
          </summary>
          <div className="coach-body">
            <div className="coach-brief-card">
              <strong className="coach-headline">{intelligencePreview.aiCoach.headline}</strong>
              <p className="coach-copy">{intelligencePreview.aiCoach.contextualSummary}</p>
              <p className="coach-calendar-note">
                {intelligencePreview.aiCoach.calendarAvailabilityNote}
              </p>
            </div>

            {intelligencePreview.aiCoach.strengths.length > 0 && (
              <div className="coach-group">
                <strong className="coach-group-title">Điểm mạnh quan sát được</strong>
                <ul className="coach-list">
                  {intelligencePreview.aiCoach.strengths.map((s) => (
                    <li key={s.category}>
                      <strong>{s.skillName}:</strong> {s.summary}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {intelligencePreview.aiCoach.neglectedAreas.length > 0 && (
              <div className="coach-group">
                <strong className="coach-group-title">Lĩnh vực cần chú ý / cân bằng</strong>
                <ul className="coach-list">
                  {intelligencePreview.aiCoach.neglectedAreas.map((n) => (
                    <li key={n.category}>
                      <strong>{n.skillName}:</strong> {n.summary}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="coach-group">
              <strong className="coach-group-title">Thích nghi độ khó theo dữ liệu</strong>
              <div className="coach-adaptive-grid">
                {(['study', 'tft', 'life'] as const).map((cat) => {
                  const summary = intelligencePreview.progressReport.byCategory[cat]
                  const adaptive = intelligencePreview.aiCoach.adaptiveSummaryByCategory[cat]
                  return (
                    <div key={cat} className="coach-adaptive-row">
                      <strong>{CATEGORY_LABEL[cat]}:</strong> {summary.completedCountInWindow} hoàn thành · Đề xuất độ khó:{' '}
                      {DIFFICULTY_LABEL[adaptive.recommendedDifficulty]} · Trần {adaptive.recommendedMaxMinutes} phút
                      <span className="coach-adaptive-reason">{adaptive.explanation}</span>
                    </div>
                  )
                })}
              </div>
            </div>

            {intelligencePreview.aiCoach.nextSteps.length > 0 && (
              <div className="coach-group">
                <strong className="coach-group-title">Bước tiếp theo AI Coach gợi ý</strong>
                <ul className="coach-next-steps">
                  {intelligencePreview.aiCoach.nextSteps.map((step) => (
                    <li key={step.recommendationId} className="coach-step-card">
                      <div className="coach-step-head">
                        <strong>{step.title}</strong>
                        <span className="phase-tag">{step.targetSkillName}</span>
                      </div>
                      <p className="coach-copy">{step.whyRecommended}</p>
                      <p className="coach-meta">
                        {step.expectedEffortSummary} · Bối cảnh: {step.progressionContext}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="coach-boundary-note">
              {intelligencePreview.aiCoach.aiBoundaryNote}
            </p>

            <div className="filter-chip-row" role="group" aria-label="Chọn nhánh ưu tiên đề xuất Quest" style={{ marginTop: '0.45rem', marginBottom: '0.45rem' }}>
              {(
                [
                  { id: 'auto', label: 'Tự động cân bằng' },
                  { id: 'study', label: 'Học tập (Study)' },
                  { id: 'tft', label: 'Chiến thuật (TFT)' },
                  { id: 'life', label: 'Đời sống (Life)' },
                ] as const
              ).map((branch) => (
                <button
                  key={branch.id}
                  type="button"
                  className="filter-chip"
                  aria-pressed={plannerFocus === branch.id}
                  onClick={() => setPlannerFocus(branch.id)}
                  disabled={isLoading || busyRecordId !== null}
                >
                  {branch.label}
                </button>
              ))}
            </div>
            <div className="selftest-button-row" style={{ marginTop: '0.25rem' }}>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => void handleStageLocalSmartProposal()}
                disabled={isLoading || busyRecordId !== null}
              >
                {busyRecordId === 'planner_stage'
                  ? 'Đang lập đề xuất...'
                  : plannerFocus === 'auto'
                    ? 'Tạo 1 đề xuất phù hợp'
                    : `Tạo 1 đề xuất ${plannerFocus === 'study' ? 'Học tập' : plannerFocus === 'tft' ? 'TFT' : 'Đời sống'}`}
              </button>
            </div>
          </div>
        </details>
      )}

      {error && (
        <div className="vault-error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="vault-info-banner" role="status">
          {notice}
        </div>
      )}

      {editingProposal ? (
        <form className="task-form" onSubmit={(event) => void handleSaveDraft(event)}>
          <div className="edit-mode-banner" role="status">
            <span>Đang sửa đề xuất: {editingProposal.title}</span>
          </div>

          <label className="form-field">
            <span className="form-label">Tiêu đề (10–120 ký tự)</span>
            <input
              className="form-input"
              type="text"
              minLength={10}
              maxLength={120}
              required
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              disabled={busyRecordId !== null}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Mô tả chi tiết (12–400 ký tự)</span>
            <textarea
              className="form-input task-notes"
              minLength={12}
              maxLength={400}
              required
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              disabled={busyRecordId !== null}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Độ khó</span>
            <select
              className="form-input"
              value={editDifficulty}
              onChange={(e) => setEditDifficulty(e.target.value as QuestDifficulty)}
              disabled={busyRecordId !== null}
            >
              <option value="easy">Dễ</option>
              <option value="normal">Vừa</option>
              <option value="hard">Khó</option>
              <option value="epic">Rất khó (Epic)</option>
            </select>
          </label>

          <label className="form-field">
            <span className="form-label">Thời lượng dự kiến (10–240 phút)</span>
            <input
              className="form-input"
              type="number"
              min={10}
              max={240}
              required
              value={editEstMinutes}
              onChange={(e) => setEditEstMinutes(e.target.value)}
              disabled={busyRecordId !== null}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Hạn dự kiến (YYYY-MM-DD)</span>
            <input
              className="form-input"
              type="date"
              value={editDeadline}
              onChange={(e) => setEditDeadline(e.target.value)}
              disabled={busyRecordId !== null}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Tiêu chí hoàn thành (1–3 dòng, mỗi dòng 8–160 ký tự)</span>
            <textarea
              className="form-input task-notes"
              required
              value={editCriteriaText}
              onChange={(e) => setEditCriteriaText(e.target.value)}
              disabled={busyRecordId !== null}
            />
          </label>

          <div className="selftest-button-row">
            <button
              type="button"
              className="selftest-action-btn"
              onClick={() => void handleAccept(editingProposal, buildPatchFromForm())}
              disabled={busyRecordId !== null}
            >
              {busyRecordId === editingProposal.proposalId
                ? 'Đang xử lý…'
                : 'Lưu & Chấp nhận'}
            </button>
            <button
              type="submit"
              className="theme-toggle-btn"
              disabled={busyRecordId !== null}
            >
              Lưu bản nháp
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={closeEditing}
              disabled={busyRecordId !== null}
            >
              Hủy
            </button>
          </div>
        </form>
      ) : isLoading ? (
        <p className="brand-subtitle" aria-live="polite">
          Đang tải đề xuất Quest…
        </p>
      ) : (
        <>
          {/* Active Quests: Start & Complete */}
          {activeQuests.length > 0 && (
            <ul className="task-list" aria-label="Quest đang thực hiện" style={{ marginBottom: '0.75rem' }}>
              {activeQuests.map((quest) => {
                const isBusy = busyRecordId !== null
                const checkedIds = checkedCriteriaByQuest[quest.id] ?? []
                const allChecked = quest.acceptanceCriteria.every((c) => checkedIds.includes(c.id))
                return (
                  <li key={quest.id} className="task-item">
                    <div className="card-header">
                      <span className="task-title">{quest.title}</span>
                      <span className="phase-tag">
                        {quest.status === 'in_progress' ? 'Đang thực hiện' : 'Đã nhận'} · +{quest.reward.xpReward} XP
                      </span>
                    </div>
                    <p className="task-notes-preview">{quest.description}</p>

                    {quest.status === 'accepted' ? (
                      <div className="selftest-button-row">
                        <button
                          type="button"
                          className="selftest-action-btn"
                          onClick={() => void handleStartQuest(quest)}
                          disabled={isBusy}
                        >
                          {busyRecordId === quest.id ? 'Đang xử lý…' : 'Bắt đầu Quest'}
                        </button>
                      </div>
                    ) : (
                      <div className="task-form">
                        {quest.acceptanceCriteria.map((criterion) => (
                          <label key={criterion.id} className="task-check-row">
                            <input
                              type="checkbox"
                              className="task-checkbox"
                              checked={checkedIds.includes(criterion.id)}
                              onChange={() => toggleCriterion(quest.id, criterion.id)}
                              disabled={isBusy}
                            />
                            <span className="module-item-desc">{criterion.text}</span>
                          </label>
                        ))}

                        <label className="form-field">
                          <span className="form-label">Thời gian thực tế (phút, không bắt buộc)</span>
                          <input
                            className="form-input"
                            type="number"
                            min={1}
                            max={720}
                            placeholder={`Dự kiến ${quest.estMinutes} phút`}
                            value={actualMinutesByQuest[quest.id] ?? ''}
                            onChange={(e) =>
                              setActualMinutesByQuest((prev) => ({
                                ...prev,
                                [quest.id]: e.target.value,
                              }))
                            }
                            disabled={isBusy}
                          />
                        </label>

                        <label className="form-field">
                          <span className="form-label">Cảm nhận độ khó (không bắt buộc)</span>
                          <select
                            className="form-input"
                            value={effortByQuest[quest.id] ?? ''}
                            onChange={(e) =>
                              setEffortByQuest((prev) => ({
                                ...prev,
                                [quest.id]: e.target.value as '' | QuestEffortFeedback,
                              }))
                            }
                            disabled={isBusy}
                          >
                            <option value="">Bỏ qua</option>
                            <option value="too_easy">Hơi dễ</option>
                            <option value="about_right">Vừa sức</option>
                            <option value="too_hard">Hơi khó</option>
                          </select>
                        </label>

                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className="selftest-action-btn"
                            onClick={() => void handleCompleteQuest(quest)}
                            disabled={isBusy || !allChecked}
                          >
                            {busyRecordId === quest.id ? 'Đang xác minh…' : 'Hoàn thành Quest'}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {pendingProposals.length === 0 &&
          deferredProposals.length === 0 &&
          processedProposals.length === 0 &&
          activeQuests.length === 0 ? (
            <div className="journal-empty-state">
              <span className="module-item-name">Chưa có đề xuất Quest chờ duyệt</span>
              <span className="module-item-desc">
                Mọi đề xuất Quest mới đều ở trạng thái chờ trước khi tạo Công việc.
              </span>
            </div>
          ) : (
            <ul className="task-list">
              {pendingProposals.map((proposal) => {
                const isExpanded = expandedProposalId === proposal.proposalId
                const isBusy = busyRecordId !== null
                const confirmingKind =
                  confirmAction?.proposalId === proposal.proposalId
                    ? confirmAction.kind
                    : null
                return (
                  <li key={proposal.proposalId} className="task-item">
                    <div className="card-header">
                      <span className="task-title">{proposal.title}</span>
                      <span className="phase-tag">
                        {CATEGORY_LABEL[proposal.category]} · {DIFFICULTY_LABEL[proposal.difficulty]}
                        {proposal.status === 'edited' ? ' · Đã sửa' : ''}
                      </span>
                    </div>

                    <p className="task-notes-preview">{proposal.description}</p>

                    <div className="coach-proposal-context">
                      <span>
                        <strong>Đóng góp kỹ năng:</strong>{' '}
                        {SKILL_DOMAIN_DEFINITIONS[proposal.category].displayName}
                      </span>
                      <span>
                        <strong>Lý do gợi ý:</strong> {proposal.reason}
                      </span>
                      {intelligencePreview && (
                        <span>
                          <strong>Bối cảnh tiến độ:</strong>{' '}
                          {intelligencePreview.aiCoach.adaptiveSummaryByCategory[proposal.category].explanation}
                        </span>
                      )}
                    </div>

                    <div className="task-footer">
                      <span className="task-due">
                        Độ khó {DIFFICULTY_LABEL[proposal.difficulty]} · {proposal.estMinutes} phút · +
                        {proposal.previewReward.xpReward} XP dự kiến
                        {proposal.suggestedDeadline
                          ? ` · Hạn ${formatIsoDate(proposal.suggestedDeadline)}`
                          : ''}
                      </span>
                      <button
                        type="button"
                        className="theme-toggle-btn"
                        onClick={() =>
                          setExpandedProposalId(isExpanded ? null : proposal.proposalId)
                        }
                        aria-expanded={isExpanded}
                      >
                        {isExpanded ? 'Thu gọn chi tiết' : 'Xem tiêu chí'}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="task-notes-preview">
                        <p>
                          <strong>Tiêu chí hoàn thành:</strong>
                        </p>
                        <ul style={{ paddingLeft: '1.25rem', listStyle: 'disc', margin: '0.25rem 0 0' }}>
                          {proposal.acceptanceCriteria.map((criterion) => (
                            <li key={criterion.id}>{criterion.text}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="selftest-button-row">
                      <button
                        type="button"
                        className="selftest-action-btn"
                        onClick={() => void handleAccept(proposal)}
                        disabled={isBusy}
                      >
                        {busyRecordId === proposal.proposalId ? 'Đang duyệt…' : 'Chấp nhận'}
                      </button>
                      <button
                        type="button"
                        className="theme-toggle-btn"
                        onClick={() => startEditing(proposal)}
                        disabled={isBusy}
                      >
                        Chỉnh sửa
                      </button>
                      <button
                        type="button"
                        className="theme-toggle-btn"
                        onClick={() => {
                          setReasonCodeChoice('')
                          setConfirmAction(
                            confirmingKind === 'defer'
                              ? null
                              : { proposalId: proposal.proposalId, kind: 'defer' }
                          )
                        }}
                        disabled={isBusy}
                      >
                        Hoãn
                      </button>
                      <button
                        type="button"
                        className="journal-danger-outline-btn"
                        onClick={() => {
                          setReasonCodeChoice('')
                          setConfirmAction(
                            confirmingKind === 'reject'
                              ? null
                              : { proposalId: proposal.proposalId, kind: 'reject' }
                          )
                        }}
                        disabled={isBusy}
                      >
                        Từ chối
                      </button>
                    </div>

                    {confirmingKind && (
                      <div
                        className="journal-delete-confirm"
                        role="alertdialog"
                        aria-label={
                          confirmingKind === 'defer'
                            ? 'Xác nhận hoãn đề xuất Quest'
                            : 'Xác nhận từ chối đề xuất Quest'
                        }
                      >
                        <label className="form-field">
                          <span className="form-label">Lý do (tùy chọn)</span>
                          <select
                            className="form-input"
                            value={reasonCodeChoice}
                            onChange={(e) =>
                              setReasonCodeChoice(e.target.value as '' | QuestFeedbackReasonCode)
                            }
                            disabled={isBusy}
                          >
                            {FEEDBACK_REASON_OPTIONS.map((opt) => (
                              <option key={opt.value || 'skip'} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className={
                              confirmingKind === 'reject'
                                ? 'journal-danger-btn'
                                : 'selftest-action-btn'
                            }
                            onClick={() => void handleConfirmDeferOrReject(proposal, confirmingKind)}
                            disabled={isBusy}
                          >
                            {confirmingKind === 'reject' ? 'Xác nhận từ chối' : 'Xác nhận hoãn'}
                          </button>
                          <button
                            type="button"
                            className="theme-toggle-btn"
                            onClick={() => {
                              setConfirmAction(null)
                              setReasonCodeChoice('')
                            }}
                            disabled={isBusy}
                          >
                            Giữ lại
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}

              {deferredProposals.map((proposal) => {
                const isBusy = busyRecordId !== null
                const confirmingReject =
                  confirmAction?.proposalId === proposal.proposalId &&
                  confirmAction.kind === 'reject'
                return (
                  <li key={proposal.proposalId} className="task-item">
                    <div className="card-header">
                      <span className="task-title">{proposal.title}</span>
                      <span className="phase-tag">Đã hoãn</span>
                    </div>
                    <p className="task-notes-preview">{proposal.description}</p>
                    <div className="selftest-button-row">
                      <button
                        type="button"
                        className="theme-toggle-btn"
                        onClick={() => void handleReopen(proposal)}
                        disabled={isBusy}
                      >
                        Mở lại để duyệt
                      </button>
                      <button
                        type="button"
                        className="journal-danger-outline-btn"
                        onClick={() => {
                          setReasonCodeChoice('')
                          setConfirmAction(
                            confirmingReject
                              ? null
                              : { proposalId: proposal.proposalId, kind: 'reject' }
                          )
                        }}
                        disabled={isBusy}
                      >
                        Từ chối
                      </button>
                    </div>
                    {confirmingReject && (
                      <div
                        className="journal-delete-confirm"
                        role="alertdialog"
                        aria-label="Xác nhận từ chối đề xuất đã hoãn"
                      >
                        <label className="form-field">
                          <span className="form-label">Lý do (tùy chọn)</span>
                          <select
                            className="form-input"
                            value={reasonCodeChoice}
                            onChange={(e) =>
                              setReasonCodeChoice(e.target.value as '' | QuestFeedbackReasonCode)
                            }
                            disabled={isBusy}
                          >
                            {FEEDBACK_REASON_OPTIONS.map((opt) => (
                              <option key={opt.value || 'skip'} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className="journal-danger-btn"
                            onClick={() => void handleConfirmDeferOrReject(proposal, 'reject')}
                            disabled={isBusy}
                          >
                            Xác nhận từ chối
                          </button>
                          <button
                            type="button"
                            className="theme-toggle-btn"
                            onClick={() => {
                              setConfirmAction(null)
                              setReasonCodeChoice('')
                            }}
                            disabled={isBusy}
                          >
                            Giữ lại
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}

              {processedProposals.map((proposal) => {
                const statusText = STATUS_LABEL[proposal.status as string] ?? proposal.status
                return (
                  <li key={proposal.proposalId} className="task-item">
                    <div className="card-header">
                      <span className="task-title">{proposal.title}</span>
                      <span className="phase-tag">{statusText}</span>
                    </div>
                    <span className="task-due">
                      {CATEGORY_LABEL[proposal.category]} · {DIFFICULTY_LABEL[proposal.difficulty]} ·{' '}
                      {proposal.estMinutes} phút
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

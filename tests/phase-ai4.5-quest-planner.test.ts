import { describe, expect, it } from 'vitest'
import {
  evaluateProgressIntelligence,
  evaluateRecommendations,
  planDeterministicQuestProposals,
  type Quest,
  type QuestProposal,
} from '../src/domain/quest'

const NOW_ISO = '2026-12-28T10:00:00.000Z'

describe('Phase AI-4.5 — Deterministic Quest Planner', () => {
  it('Skips planning cleanly on cold start when no actionable grounded evidence exists', () => {
    const progressReport = evaluateProgressIntelligence({ nowIso: NOW_ISO })
    const recommendationsResult = evaluateRecommendations({
      progressReport,
      nowIso: NOW_ISO,
    })

    const planned = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult,
      quests: [],
      proposals: [],
      nowIso: NOW_ISO,
    })

    expect(planned.status).toBe('skipped_no_actionable_evidence')
    expect(planned.plannedProposals).toEqual([])
  })

  it('Does not invent 30/60/90 free-minute calendar limits when availability is omitted; separates intrinsic effort from calendar fit', () => {
    const studyNotes = [
      {
        id: 'std_alg',
        title: 'Graph BFS và Shortest Path',
        subject: 'Algorithms',
        content: 'Cài đặt hàng đợi BFS để tìm đường đi ngắn nhất.',
        createdAt: '2026-12-20T08:00:00.000Z',
        updatedAt: '2026-12-27T08:00:00.000Z',
      },
    ]

    const progressReport = evaluateProgressIntelligence({ nowIso: NOW_ISO })
    const recommendationsResult = evaluateRecommendations({
      progressReport,
      studyNotes,
      nowIso: NOW_ISO,
    })

    // Without calendarAvailabilityMinutes -> availability stays strictly 'unspecified' & null (NEVER fake 30/60/90)
    const withoutCal = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult,
      maxProposalsToPlan: 1,
      nowIso: NOW_ISO,
    })

    expect(withoutCal.status).toBe('planned')
    expect(withoutCal.diagnostics.calendarAvailabilityStatus).toBe('unspecified')
    expect(withoutCal.diagnostics.verifiedCalendarFreeMinutes).toBeNull()
    expect(withoutCal.plannedProposals.length).toBe(1)
    expect(withoutCal.plannedProposals[0].calendarAvailabilityStatus).toBe('unspecified')
    expect(withoutCal.plannedProposals[0].durationSemantics).toBe(
      'effort_scope_only_availability_unspecified'
    )
    const prop = withoutCal.plannedProposals[0].proposal
    expect(prop.status).toBe('generated')
    expect(prop.source.origin).toBe('deterministic_rule')
    expect(prop.suggestedTimeWindow).toBeUndefined()
    expect(prop.reason).toContain('availability: unspecified')
    expect(prop.acceptanceCriteria.length).toBeGreaterThanOrEqual(1)

    // Verify 40m effort recommendation is NOT silently forced down to a fake 30m cap when availability is unspecified
    const recWith40m = {
      ...recommendationsResult,
      recommendations: recommendationsResult.recommendations.map((r) => ({
        ...r,
        suggestedAction: { ...r.suggestedAction, suggestedEstMinutes: 40 },
      })),
    }
    const noFake30Cap = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: recWith40m,
      nowIso: NOW_ISO,
    })
    expect(noFake30Cap.plannedProposals[0].proposal.estMinutes).toBe(40)
    expect(noFake30Cap.plannedProposals[0].calendarAvailabilityStatus).toBe('unspecified')

    // With explicit verified calendarAvailabilityMinutes (20m) -> fits cleanly into verified availability
    const withVerified20m = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: recWith40m,
      calendarAvailabilityMinutes: 20,
      nowIso: NOW_ISO,
    })
    expect(withVerified20m.diagnostics.calendarAvailabilityStatus).toBe('verified')
    expect(withVerified20m.diagnostics.verifiedCalendarFreeMinutes).toBe(20)
    expect(withVerified20m.plannedProposals[0].proposal.estMinutes).toBe(20)
    expect(withVerified20m.plannedProposals[0].durationSemantics).toBe('verified_calendar_fit')

    // With explicit tiny calendar availability (< 10m) -> skips instead of forcing an impossible quest
    const tinyCal = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult,
      calendarAvailabilityMinutes: 5,
      nowIso: NOW_ISO,
    })
    expect(tinyCal.status).toBe('skipped_insufficient_calendar_window')
    expect(tinyCal.plannedProposals).toEqual([])
  })

  it('Filters out expired recommendations and enforces pending (3) and daily (3) quotas', () => {
    const goals = [
      {
        id: 'gol_1',
        title: 'Học cấu trúc dữ liệu cây nhị phân',
        milestones: [{ id: 'm1', title: 'Viết traversal preorder và inorder', completed: false }],
        createdAt: '2026-12-20T08:00:00.000Z',
        updatedAt: '2026-12-25T08:00:00.000Z',
      },
    ]
    const progressReport = evaluateProgressIntelligence({ nowIso: NOW_ISO })
    const recResult = evaluateRecommendations({
      progressReport,
      goals,
      nowIso: '2026-12-24T08:00:00.000Z',
      freshnessHours: 24,
    })

    // Expired by 2026-12-28
    const expiredRes = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: recResult,
      nowIso: NOW_ISO,
    })
    expect(expiredRes.diagnostics.skippedExpiredRecommendationsCount).toBe(1)
    expect(expiredRes.status).toBe('skipped_no_actionable_evidence')

    // Backlog full (3 pending_approval)
    const freshRec = evaluateRecommendations({
      progressReport,
      goals,
      nowIso: NOW_ISO,
    })
    const pendingProposals: QuestProposal[] = [1, 2, 3].map((n) => ({
      schemaVersion: 1,
      proposalId: `prop_full_${n}`,
      status: 'pending_approval',
      guardLevel: 'L2',
      title: `Pending proposal ${n} luyện tập`,
      description: 'Mô tả hợp lệ cho pending backlog.',
      category: 'study',
      difficulty: 'normal',
      estMinutes: 25,
      acceptanceCriteria: [{ id: 'c1', text: 'Hoàn thành bước 1', completed: false }],
      reason: 'Pending.',
      source: {
        agentKey: 'study_agent',
        origin: 'deterministic_rule',
        idempotencyKey: `idem_full_${n}`,
      },
      inputVersion: {
        projectionRevision: 1,
        vaultGeneration: 1,
        inputHash: 'a'.repeat(64),
        formulaVersion: 'v1',
      },
      previewReward: {
        xpReward: 40,
        formulaVersion: 'v1',
        category: 'study',
        computedFrom: { difficulty: 'normal', estMinutes: 25, criteriaCount: 1 },
      },
      transitionHistory: [],
      createdAt: '2026-12-20T08:00:00.000Z',
      updatedAt: '2026-12-20T08:00:00.000Z',
    }))

    const blockedBacklog = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: freshRec,
      proposals: pendingProposals,
      nowIso: NOW_ISO,
    })
    expect(blockedBacklog.status).toBe('skipped_backlog_full')
    expect(blockedBacklog.plannedProposals).toEqual([])

    // Daily quota full (3 rejected today, so pending=0 but createdToday=3)
    const dailyFullProposals = pendingProposals.map((p) => ({
      ...p,
      status: 'rejected' as const,
      createdAt: NOW_ISO,
    }))
    const blockedDaily = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: freshRec,
      proposals: dailyFullProposals,
      nowIso: NOW_ISO,
    })
    expect(blockedDaily.status).toBe('skipped_daily_quota_reached')
    expect(blockedDaily.plannedProposals).toEqual([])
  })

  it('Deduplicates against active Quests referencing the same Goal and blocks when active overload >= 4', () => {
    const goals = [
      {
        id: 'gol_active_same',
        title: 'Hoàn thiện bài tập cấu trúc dữ liệu',
        milestones: [{ id: 'm1', title: 'Giải 3 bài cây nhị phân', completed: false }],
        createdAt: '2026-12-20T08:00:00.000Z',
        updatedAt: '2026-12-26T08:00:00.000Z',
      },
    ]
    const activeQuestSameGoal: Partial<Quest> = {
      id: 'q_active_1',
      status: 'in_progress',
      category: 'life',
      difficulty: 'normal',
      title: 'Một Quest đang làm cho gol_active_same',
      estMinutes: 25,
      relatedGoalId: 'gol_active_same',
      acceptedAt: '2026-12-26T08:00:00.000Z',
      updatedAt: '2026-12-27T08:00:00.000Z',
    }

    const progressReport = evaluateProgressIntelligence({
      quests: [activeQuestSameGoal],
      nowIso: NOW_ISO,
    })
    const recResult = evaluateRecommendations({
      progressReport,
      goals,
      nowIso: NOW_ISO,
    })

    const deduped = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: recResult,
      quests: [activeQuestSameGoal],
      nowIso: NOW_ISO,
    })
    expect(deduped.diagnostics.skippedDuplicateCandidatesCount).toBe(1)
    expect(deduped.plannedProposals).toEqual([])

    const fourActive = [1, 2, 3, 4].map((n) => ({
      ...activeQuestSameGoal,
      id: `q_act_${n}`,
      relatedGoalId: `other_${n}`,
    }))
    const overloaded = planDeterministicQuestProposals({
      progressReport,
      recommendationsResult: recResult,
      quests: fourActive,
      nowIso: NOW_ISO,
    })
    expect(overloaded.status).toBe('blocked_overloaded')
  })
})

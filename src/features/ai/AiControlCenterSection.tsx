import { useEffect, useState, type FormEvent } from 'react'
import { useCalendarSession } from '../../app/CalendarSessionContext'
import { useVault } from '../../app/vaultContextInstance'
import {
  AI_ACTION_TIER_MATRIX,
  AI_GEMINI_LIVE_ENABLED,
  ALLOWED_AI_PERMISSION_SCOPES,
  buildDerivedCalendarProjection,
  getAiHubControlSummary,
  mutateAiControlState,
  runLocalBackgroundQueueCycle,
  runUnifiedAiAssistantPipeline,
  subscribeAiControlState,
  type AiPermissionScope,
  type AiProviderRuntimeStatus,
  type SelectedLocalProviderMode,
} from '../../services/ai'
import { AI_CLOUD_WORKSPACE_ENABLED } from '../../services/aiSync/featureFlag'
import { getLocalDateKey } from '../../utils/dateKey'
import { useOpenSettingsModule } from '../settings/SettingsNavigationContext'

const SCOPE_LABELS: Record<AiPermissionScope, string> = {
  profile: 'Tên hồ sơ (không gồm ảnh)',
  calendar: 'Trạng thái Lịch Google',
  tasks: 'Danh sách công việc (Tasks)',
  goals: 'Mục tiêu (Goals)',
  habits: 'Thói quen (Habits)',
  study_notes: 'Ghi chú học tập (metadata)',
  tft: 'Luyện tập & TFT',
  progress: 'Tiến độ RPG & XP',
  memory: 'Bộ nhớ ngữ cảnh cục bộ',
}

const PROVIDER_STATUS_LABEL: Record<AiProviderRuntimeStatus, string> = {
  deterministic_engine: 'Engine Cục bộ (Deterministic · 0₫)',
  mock_provider: 'Mock Gemini Sandbox (Offline · 0₫)',
  gemini_configured_inactive: 'Gemini Đã cấu hình (CHƯA KÍCH HOẠT · 0₫)',
  gemini_active: 'Gemini Active',
  provider_unavailable: 'Tạm ngắt (Emergency Stop / Kill Switch)',
}

const CALENDAR_STATE_LABEL: Record<string, string> = {
  connected_synced: 'Đã đồng bộ',
  connected_stale: 'Đã đồng bộ (cũ / ngoại tuyến)',
  token_expired: 'Phiên Google hết hạn',
  disconnected: 'Chưa kết nối',
  unknown: 'Chưa xác định',
}

const TIER_LABEL: Record<string, string> = {
  L1_AUTONOMOUS: 'Mức 1 · Tự phân tích',
  L2_CONTROLLED: 'Mức 2 · Đề xuất chờ duyệt',
  L3_EXPLICIT_APPROVAL: 'Mức 3 · Bắt buộc người dùng xác nhận',
}

export function AiControlCenterSection() {
  const { vaultKey, vaultMeta, refreshVaultState } = useVault()
  const { repository } = useVault()
  const calendarSession = useCalendarSession()
  const openSettingsModule = useOpenSettingsModule()

  const [summary, setSummary] = useState(() => getAiHubControlSummary())
  const [instruction, setInstruction] = useState('Đánh giá tiến độ và gợi ý 1 Quest phù hợp nhất')
  const [isRunning, setIsRunning] = useState(false)
  const [isRunningBgCycle, setIsRunningBgCycle] = useState(false)
  const [bgNotice, setBgNotice] = useState<string | null>(null)
  const [runNotice, setRunNotice] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [lastStagedIds, setLastStagedIds] = useState<string[]>([])

  useEffect(() => {
    return subscribeAiControlState(() => setSummary(getAiHubControlSummary()))
  }, [])

  const { state, providerStatus, costSummary } = summary
  const todayDateKey = getLocalDateKey()
  const calendarProjection = buildDerivedCalendarProjection({
    sessionStatus: calendarSession.status,
    events: calendarSession.events,
    lastSyncedAt: calendarSession.lastSyncedAt,
    calendarPermissionGranted: state.permissionPolicy.scopes.calendar === true,
    includeTitlesOptIn: state.permissionPolicy.allowCalendarTitles,
    todayDateKey,
  })

  const handleToggleEmergencyStop = () => {
    setRunError(null)
    setRunNotice(null)
    mutateAiControlState(({ governor, background, permissions }) => {
      const nextStop = !governor.getPolicy().emergencyStop
      governor.updatePolicy({ emergencyStop: nextStop })
      background.setEmergencyStop(nextStop)
      permissions.recordAudit({
        correlationId: `emg_${Date.now().toString(36)}`,
        level: 'L3_EXPLICIT_APPROVAL',
        action: nextStop ? 'emergency_stop.activate' : 'emergency_stop.release',
        outcome: 'allowed',
        providerStatus: nextStop ? 'provider_unavailable' : 'deterministic_engine',
        reasonCode: nextStop ? 'EMERGENCY_STOP_ON' : 'EMERGENCY_STOP_OFF',
        detail: nextStop ? 'Người dùng bật Emergency Stop toàn cục.' : 'Người dùng tắt Emergency Stop.',
      })
    })
  }

  const handleToggleKillSwitch = () => {
    mutateAiControlState(({ governor, permissions }) => {
      const next = !governor.getPolicy().providerKillSwitch
      governor.updatePolicy({ providerKillSwitch: next })
      permissions.recordAudit({
        correlationId: `ks_${Date.now().toString(36)}`,
        level: 'L3_EXPLICIT_APPROVAL',
        action: 'provider.kill_switch',
        outcome: 'allowed',
        providerStatus: next ? 'provider_unavailable' : 'deterministic_engine',
        reasonCode: next ? 'KILL_SWITCH_ON' : 'KILL_SWITCH_OFF',
        detail: next ? 'Bật ngắt provider bên ngoài.' : 'Tắt ngắt provider.',
      })
    })
  }

  const handleTogglePauseBg = () => {
    setBgNotice(null)
    mutateAiControlState(({ background }) => {
      background.setPaused(!background.getSnapshot().pausedByUser)
    })
  }

  const handleRunBgCycle = async () => {
    if (!vaultKey || typeof vaultMeta?.activeGeneration !== 'number' || isRunningBgCycle) {
      setBgNotice('Cần mở khóa Vault để chạy thử chu kỳ nền cục bộ.')
      return
    }
    setIsRunningBgCycle(true)
    setBgNotice(null)
    try {
      const res = await runLocalBackgroundQueueCycle({
        vaultKey,
        repository,
        expectedGeneration: vaultMeta.activeGeneration,
        calendarSessionStatus: calendarSession.status,
        calendarEvents: calendarSession.events,
        calendarLastSyncedAt: calendarSession.lastSyncedAt,
        todayDateKey,
      })
      setBgNotice(res.message)
    } catch (err) {
      setBgNotice(err instanceof Error ? err.message : 'Không thể chạy chu kỳ hàng đợi.')
    } finally {
      setIsRunningBgCycle(false)
    }
  }

  const handleSelectProviderMode = (mode: SelectedLocalProviderMode) => {
    setRunError(null)
    setRunNotice(null)
    mutateAiControlState(({ state: curr, permissions }) => {
      permissions.recordAudit({
        correlationId: `mode_${Date.now().toString(36)}`,
        level: 'L3_EXPLICIT_APPROVAL',
        action: 'provider.mode_select',
        outcome: 'allowed',
        providerStatus: mode === 'mock_provider' ? 'mock_provider' : 'deterministic_engine',
        reasonCode: mode.toUpperCase(),
        detail: `Chuyển chế độ AI cục bộ sang ${mode}.`,
      })
      return {
        ...curr,
        selectedProviderMode: mode,
        permissionPolicy: permissions.getPolicy(),
        auditTrail: permissions.getAuditTrail(),
      }
    })
  }

  const handleToggleScope = (scope: AiPermissionScope) => {
    setRunError(null)
    mutateAiControlState(({ permissions }) => {
      const currentlyOn = permissions.getPolicy().scopes[scope] === true
      permissions.setScopeEnabled(scope, !currentlyOn)
    })
  }

  const handleRunAssistant = async (event: FormEvent) => {
    event.preventDefault()
    if (!vaultKey || typeof vaultMeta?.activeGeneration !== 'number' || isRunning) {
      setRunError('Cần mở khóa Vault để chạy AI Assistant cục bộ.')
      return
    }
    setIsRunning(true)
    setRunError(null)
    setRunNotice(null)
    setLastStagedIds([])
    try {
      const res = await runUnifiedAiAssistantPipeline({
        vaultKey,
        repository,
        expectedGeneration: vaultMeta.activeGeneration,
        instruction,
        calendarSessionStatus: calendarSession.status,
        calendarEvents: calendarSession.events,
        calendarLastSyncedAt: calendarSession.lastSyncedAt,
        todayDateKey,
      })
      await refreshVaultState().catch(() => {})
      setLastStagedIds(res.stagedProposalIds)
      if (res.stagedProposalIds.length > 0) {
        setRunNotice(
          `Đã tạo ${res.stagedProposalIds.length} đề xuất chờ bạn duyệt (${res.response.estimatedCostVnd}₫).`
        )
      } else {
        setRunNotice(res.response.payload.summary)
      }
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Không thể chạy AI Assistant.')
    } finally {
      setIsRunning(false)
      setSummary(getAiHubControlSummary())
    }
  }

  const isStopped = costSummary.emergencyStop || costSummary.providerKillSwitch

  return (
    <section className="surface-card ai-center-section" aria-labelledby="ai-center-heading">
      <div className="card-header">
        <div>
          <h2 id="ai-center-heading" className="card-title">
            Trung tâm AI &amp; Quyền hạn
          </h2>
          <p className="module-item-desc">
            Kiểm soát provider, ngân sách 0₫–50.000₫/tháng và quyền truy cập dữ liệu cục bộ.
          </p>
        </div>
        <span className="phase-tag">{PROVIDER_STATUS_LABEL[providerStatus]}</span>
      </div>

      {/* Honest Provider & Cloud Activation Banner */}
      <div className="vault-info-banner" role="status">
        <div>
          <strong>Trạng thái thực tế:</strong> {PROVIDER_STATUS_LABEL[providerStatus]} · Gemini:{' '}
          <strong>{AI_GEMINI_LIVE_ENABLED ? 'LIVE' : 'Đã chuẩn bị · Live TẮT (LIVE_DISABLED)'}</strong> · Dữ liệu:{' '}
          <strong>Chỉ giả lập (SYNTHETIC_ONLY)</strong> · Cloud Workspace:{' '}
          <strong>{AI_CLOUD_WORKSPACE_ENABLED ? 'ON' : 'TẮT'}</strong> · Gemini Paid API:{' '}
          <strong>{costSummary.paidProviderLocked ? 'ĐÃ KHÓA' : 'Mở'}</strong> · Xác minh đơn giá:{' '}
          <strong>
            {costSummary.pricingVerificationStatus === 'verified' ? 'Đã xác minh' : 'Chưa xác minh (pricing_unverified)'}
          </strong>{' '}
          · Emergency Stop:{' '}
          <strong>{isStopped ? 'Đang bật (BLOCKED)' : 'Đang tắt'}</strong> · Background Agent:{' '}
          <strong>{state.backgroundAgent.backgroundExecutionActive ? 'ACTIVE' : 'Không hoạt động (Inactive)'}</strong> ·
          Server Gateway D1: <strong>{costSummary.authoritativeServerConnected ? 'ĐÃ KẾT NỐI' : 'CHƯA KẾT NỐI'}</strong>
        </div>
      </div>

      {(state.permissionPolicyStatus === 'corrupted_fail_closed' ||
        state.emergencyStopStatus === 'unknown_fail_closed') && (
        <div className="vault-error-banner" role="alert" style={{ marginTop: '0.65rem' }}>
          Phát hiện cấu hình quyền AI hoặc trạng thái Emergency Stop bị thiếu/hỏng; hệ thống đã khóa fail-closed.
        </div>
      )}

      {/* Budget & Emergency Controls */}
      <div className="ai-center-grid">
        <article className="surface-subcard" aria-labelledby="ai-budget-heading">
          <div className="card-header">
            <h3 id="ai-budget-heading" className="card-title">
              Ước lượng ngân sách cục bộ (UX) &amp; Emergency Stop
            </h3>
            <span className="phase-tag">
              {costSummary.localEstimatedSpentVnd.toLocaleString('vi-VN')}₫ /{' '}
              {costSummary.monthlyHardCapVnd.toLocaleString('vi-VN')}₫
            </span>
          </div>
          <p className="module-item-desc">
            Ước lượng UX trên thiết bị này (không thay thế D1 Server Gateway) · Thực trả:{' '}
            <strong>{costSummary.actualOutOfPocketVnd}₫</strong> · Hôm nay:{' '}
            <strong>{costSummary.dailyCallsCount}/{costSummary.maxJobsPerDay} lượt</strong> · Dừng nội bộ:{' '}
            {costSummary.internalStopVnd.toLocaleString('vi-VN')}₫
          </p>
          <div className="selftest-button-row" style={{ marginTop: '0.65rem' }}>
            <button
              type="button"
              className={costSummary.emergencyStop ? 'journal-danger-btn' : 'theme-toggle-btn'}
              aria-pressed={costSummary.emergencyStop}
              onClick={handleToggleEmergencyStop}
            >
              {costSummary.emergencyStop ? 'Đang bật Emergency Stop (Tắt)' : 'Bật Emergency Stop'}
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              aria-pressed={costSummary.providerKillSwitch}
              onClick={handleToggleKillSwitch}
            >
              {costSummary.providerKillSwitch ? 'Mở lại Provider Switch' : 'Ngắt Provider (Kill Switch)'}
            </button>
          </div>
        </article>

        <article className="surface-subcard" aria-labelledby="ai-provider-heading">
          <div className="card-header">
            <h3 id="ai-provider-heading" className="card-title">
              Chế độ suy luận cục bộ
            </h3>
            <span className="phase-tag">{state.selectedProviderMode}</span>
          </div>
          <div className="selftest-button-row">
            <button
              type="button"
              className={
                state.selectedProviderMode === 'deterministic_engine'
                  ? 'selftest-action-btn'
                  : 'theme-toggle-btn'
              }
              aria-pressed={state.selectedProviderMode === 'deterministic_engine'}
              onClick={() => handleSelectProviderMode('deterministic_engine')}
            >
              Deterministic Engine (0₫)
            </button>
            <button
              type="button"
              className={
                state.selectedProviderMode === 'mock_provider'
                  ? 'selftest-action-btn'
                  : 'theme-toggle-btn'
              }
              aria-pressed={state.selectedProviderMode === 'mock_provider'}
              onClick={() => handleSelectProviderMode('mock_provider')}
            >
              Mock Gemini Contract (Offline)
            </button>
          </div>
        </article>
      </div>

      {/* Assistant Trigger & Quick Shortcuts */}
      <form className="surface-subcard" onSubmit={(e) => void handleRunAssistant(e)} style={{ marginTop: '0.75rem' }}>
        <label htmlFor="ai-assistant-prompt" className="form-label">
          Yêu cầu phân tích cục bộ (không gọi mạng)
        </label>
        <input
          id="ai-assistant-prompt"
          className="form-input"
          maxLength={240}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          disabled={isRunning}
        />
        <div className="selftest-button-row" style={{ marginTop: '0.65rem' }}>
          <button
            type="submit"
            className="selftest-action-btn"
            disabled={isRunning || isStopped}
          >
            {isRunning ? 'Đang chạy cục bộ…' : 'Chạy phân tích & Đề xuất 1 Quest (0₫)'}
          </button>
          {openSettingsModule && (
            <>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => openSettingsModule('quests')}
              >
                Mở Đề xuất Quest →
              </button>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => openSettingsModule('rpg')}
              >
                Mở Hồ sơ RPG →
              </button>
            </>
          )}
        </div>
        {runError && (
          <div className="vault-error-banner" role="alert" style={{ marginTop: '0.65rem' }}>
            {runError}
          </div>
        )}
        {runNotice && (
          <div className="vault-info-banner" role="status" style={{ marginTop: '0.65rem' }}>
            <div>{runNotice}</div>
            {lastStagedIds.length > 0 && (
              <div className="module-item-desc">
                Mã đề xuất chờ duyệt: {lastStagedIds.join(', ')}
              </div>
            )}
          </div>
        )}
      </form>

      {/* Calendar-Aware Intelligence Status */}
      <div className="surface-subcard" style={{ marginTop: '0.75rem' }}>
        <div className="card-header">
          <h3 className="card-title">Lịch thông minh (Calendar-Aware)</h3>
          <span className="phase-tag">{CALENDAR_STATE_LABEL[calendarProjection.state] ?? calendarProjection.state}</span>
        </div>
        <p className="module-item-desc">
          {calendarProjection.uncertaintyReason}
          {calendarProjection.observedScheduledMinutesToday !== null
            ? ` · Đã ghi lịch hôm nay: ${calendarProjection.observedScheduledMinutesToday} phút (${calendarProjection.busyIntervals.length} khoảng bận).`
            : ''}
        </p>
      </div>

      {/* Permissions Matrix */}
      <div className="surface-subcard" style={{ marginTop: '0.75rem' }}>
        <div className="card-header">
          <h3 className="card-title">Quyền truy cập ngữ cảnh AI</h3>
          <span className="phase-tag">Epoch {state.permissionPolicy.permissionEpoch}</span>
        </div>
        <div className="vault-warning-box" role="note" style={{ marginBottom: '0.65rem' }}>
          <strong>Tài chính (Finance) &amp; Nhật ký (Journal): KHÓA VĨNH VIỄN (Level 3).</strong>{' '}
          AI không bao giờ đọc được số dư ví, thu chi hay nội dung nhật ký cá nhân.
        </div>
        <div className="ai-scope-grid">
          {ALLOWED_AI_PERMISSION_SCOPES.map((scope) => {
            const enabled = state.permissionPolicy.scopes[scope] === true
            return (
              <button
                key={scope}
                type="button"
                className={enabled ? 'selftest-action-btn ai-scope-btn' : 'theme-toggle-btn ai-scope-btn'}
                aria-pressed={enabled}
                onClick={() => handleToggleScope(scope)}
              >
                <span>{SCOPE_LABELS[scope]}</span>
                <strong>{enabled ? 'Đang bật' : 'Đang tắt'}</strong>
              </button>
            )
          })}
        </div>
      </div>

      {/* 3-Tier Capabilities + Background Readiness */}
      <div className="ai-center-grid" style={{ marginTop: '0.75rem' }}>
        <div className="surface-subcard">
          <h3 className="card-title">Giới hạn 3 cấp độ quyền AI</h3>
          <ul className="ai-audit-list">
            {AI_ACTION_TIER_MATRIX.map((rule) => (
              <li key={rule.actionId} className="ai-audit-item">
                <strong>{TIER_LABEL[rule.level]}</strong>
                <span className="module-item-desc">{rule.label}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="surface-subcard">
          <div className="card-header">
            <h3 className="card-title">Background Agent &amp; Lịch sử AI</h3>
            <span className="phase-tag">
              {state.backgroundAgent.backgroundExecutionActive ? 'ACTIVE' : 'TẮT (Sẵn sàng)'}
            </span>
          </div>
          <div className="selftest-button-row" style={{ marginBottom: '0.6rem' }}>
            <button
              type="button"
              className="selftest-action-btn"
              onClick={() => void handleRunBgCycle()}
              disabled={isRunningBgCycle || isStopped || state.backgroundAgent.pausedByUser}
            >
              {isRunningBgCycle ? 'Đang chạy chu kỳ…' : 'Chạy 1 chu kỳ Queue cục bộ (0₫)'}
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              aria-pressed={state.backgroundAgent.pausedByUser}
              onClick={handleTogglePauseBg}
            >
              {state.backgroundAgent.pausedByUser ? 'Đang tạm dừng Queue (Tiếp tục)' : 'Tạm dừng Queue cục bộ'}
            </button>
          </div>
          <p className="module-item-desc" style={{ marginBottom: '0.5rem' }}>
            Hàng đợi đã ghi nhận: <strong>{state.backgroundAgent.jobs.length}</strong> job (tối đa 2 lượt thử / job, 0₫).
          </p>
          {bgNotice && (
            <div className="vault-info-banner" role="status" style={{ marginBottom: '0.6rem' }}>
              {bgNotice}
            </div>
          )}
          {state.auditTrail.length === 0 ? (
            <p className="module-item-desc">Chưa có hoạt động AI nào được ghi nhận trong phiên này.</p>
          ) : (
            <ul className="ai-audit-list">
              {state.auditTrail
                .slice()
                .reverse()
                .slice(0, 6)
                .map((entry) => (
                  <li key={entry.auditId} className="ai-audit-item">
                    <span>
                      <strong>{entry.action}</strong> · {entry.outcome} ({entry.reasonCode})
                    </span>
                    <small className="module-item-desc">{entry.detail}</small>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}

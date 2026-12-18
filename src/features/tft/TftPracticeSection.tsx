import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import { UiIcon } from '../../components/TftVisualIcons'
import type { TftMatchReview, TftMistakeCategory } from '../../types/models'
import { getLocalDateKey } from '../../utils/dateKey'
import { focusAndScrollField } from '../../utils/focusField'
import { MutationConflictError } from '../mutationGuard'
import {
  QuestQuotaExceededError,
  stageQuestProposal,
} from '../quest/questProposalService'
import { useOpenSettingsModule } from '../settings/SettingsNavigationContext'
import {
  fetchTftHistoryViaProxy,
  parseQuickTftPaste,
  TFT_IMPORT_REGIONS,
  type ParsedTftImportMatch,
  type TftImportRegion,
} from './tftRiotImportService'
import {
  buildTftImprovementRawProposal,
  computeTftPracticeStats,
  createTftMatchReview,
  deleteTftMatchReview,
  getTftMistakeOption,
  listTftMatchReviewsWithEnvelopeMeta,
  TFT_MISTAKE_OPTIONS,
} from './tftService'

function formatMatchDate(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  if (!year || !month || !day) return dateKey
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`
}

export function TftPracticeSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const openSettingsModule = useOpenSettingsModule()

  const [matches, setMatches] = useState<TftMatchReview[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)

  const [isFormOpen, setIsFormOpen] = useState(false)
  const [placement, setPlacement] = useState<number>(4)
  const [compPlayed, setCompPlayed] = useState('')
  const [mistakeCategory, setMistakeCategory] = useState<TftMistakeCategory>('economy')
  const [durationMinutes, setDurationMinutes] = useState('35')
  const [matchDate, setMatchDate] = useState(() => getLocalDateKey(new Date()))
  const [lessonNote, setLessonNote] = useState('')

  const [mistakeFilter, setMistakeFilter] = useState<'all' | TftMistakeCategory>('all')
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [stagingQuest, setStagingQuest] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [stagedProposalReady, setStagedProposalReady] = useState(false)

  // Quick-Paste Offline & Riot API Proxy Importer (RAM-only key, never stored)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [importTab, setImportTab] = useState<'paste' | 'riot'>('paste')
  const [pasteText, setPasteText] = useState('')
  const [riotIdInput, setRiotIdInput] = useState('')
  const [riotRegion, setRiotRegion] = useState<TftImportRegion>('VN2')
  const [riotApiKey, setRiotApiKey] = useState('')
  const [proxyUrl, setProxyUrl] = useState('http://127.0.0.1:8787')
  const [importPreview, setImportPreview] = useState<ParsedTftImportMatch[]>([])
  const [fetchingHistory, setFetchingHistory] = useState(false)
  const [importingMatches, setImportingMatches] = useState(false)

  const reload = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    try {
      const result = await listTftMatchReviewsWithEnvelopeMeta({ vaultKey, repository })
      setMatches(result.matches)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    } catch {
      setError('Không thể tải nhật ký luyện tập TFT.')
    } finally {
      setLoading(false)
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void listTftMatchReviewsWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setMatches(result.matches)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch(() => {
        if (!cancelled) setError('Không thể tải nhật ký luyện tập TFT.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const stats = useMemo(() => computeTftPracticeStats(matches), [matches])
  const filteredMatches = useMemo(
    () =>
      mistakeFilter === 'all'
        ? matches
        : matches.filter((m) => m.mistakeCategory === mistakeFilter),
    [matches, mistakeFilter]
  )

  const resetForm = () => {
    setPlacement(4)
    setCompPlayed('')
    setMistakeCategory('economy')
    setDurationMinutes('35')
    setMatchDate(getLocalDateKey(new Date()))
    setLessonNote('')
  }

  const openCreateForm = () => {
    resetForm()
    setDeleteId(null)
    setError(null)
    setNotice(null)
    setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('tft-comp-input'))
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    let savedOk = false
    try {
      const parsedDuration = durationMinutes.trim() ? Number(durationMinutes) : undefined
      await createTftMatchReview({
        vaultKey,
        repository,
        input: {
          placement,
          compPlayed,
          mistakeCategory,
          lessonNote,
          ...(parsedDuration !== undefined && Number.isFinite(parsedDuration)
            ? { durationMinutes: parsedDuration }
            : {}),
          matchDate,
        },
        expectedGeneration: sessionGeneration,
      })
      savedOk = true
      resetForm()
      setIsFormOpen(false)
      setNotice('Đã lưu phân tích trận TFT vào Vault cục bộ.')
    } catch (err) {
      if (err instanceof MutationConflictError) {
        setError('Phiên Vault đã thay đổi ở nơi khác. Hãy tải lại trang hoặc mở khóa lại Vault.')
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu trận TFT.')
      }
    }
    if (savedOk) {
      await refreshVaultState().catch(() => {})
      await reload()
    }
    setSaving(false)
  }

  const remove = async (id: string) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại.')
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    let deletedOk = false
    try {
      await deleteTftMatchReview({
        vaultKey,
        repository,
        id,
        expectedEnvelopeUpdatedAt: envelopeVersions[id],
        expectedGeneration: sessionGeneration,
      })
      deletedOk = true
      setDeleteId(null)
      setNotice('Đã xóa bản ghi trận TFT.')
    } catch (err) {
      setDeleteId(null)
      setError(err instanceof Error ? err.message : 'Không thể xóa bản ghi trận TFT.')
    }
    if (deletedOk) {
      await refreshVaultState().catch(() => {})
      await reload()
    }
    setSaving(false)
  }

  const handleProposeTftQuest = async () => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại.')
      return
    }
    setStagingQuest(true)
    setError(null)
    setNotice(null)
    setStagedProposalReady(false)
    try {
      const rawProposal = buildTftImprovementRawProposal({
        stats,
        latestMatch: matches[0] ?? null,
        vaultGeneration: sessionGeneration,
      })
      const staged = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal,
        expectedGeneration: sessionGeneration,
      })
      await refreshVaultState().catch(() => {})
      setStagedProposalReady(true)
      setNotice(
        staged.deduplicated
          ? `Đề xuất "${staged.proposal.title}" đã nằm sẵn trong hàng chờ duyệt.`
          : `Đã tạo đề xuất Quest TFT "${staged.proposal.title}" ở trạng thái chờ duyệt.`
      )
    } catch (err) {
      if (err instanceof QuestQuotaExceededError) {
        setError(err.message)
      } else {
        setError(err instanceof Error ? err.message : 'Không thể tạo đề xuất Quest TFT.')
      }
    } finally {
      setStagingQuest(false)
    }
  }

  const handleParseQuickPaste = () => {
    setError(null)
    setNotice(null)
    const parsed = parseQuickTftPaste(pasteText)
    if (parsed.length === 0) {
      setImportPreview([])
      setError('Chưa nhận diện được trận nào. Ví dụ: "Top 2 | Fast 8 Học Viện | xếp bài"')
      return
    }
    setImportPreview(parsed)
    setNotice(`Đã phân tích ${parsed.length} trận TFT — kiểm tra bên dưới rồi bấm Lưu vào Vault.`)
  }

  const handleFetchRiotHistory = async () => {
    setFetchingHistory(true)
    setError(null)
    setNotice(null)
    try {
      const result = await fetchTftHistoryViaProxy({
        proxyBaseUrl: proxyUrl,
        riotId: riotIdInput,
        region: riotRegion,
        riotApiKey,
        count: 5,
      })
      setImportPreview(result.matches)
      setNotice(
        result.matches.length > 0
          ? `Đã kéo ${result.matches.length} trận gần nhất của ${result.riotId}. Bấm Lưu vào Vault để ghi mã hóa.`
          : `Chưa tìm thấy trận TFT gần đây cho ${result.riotId}.`
      )
    } catch (err) {
      setImportPreview([])
      setError(
        err instanceof Error
          ? err.message
          : 'Không thể kéo lịch sử đấu TFT qua Worker proxy.'
      )
    } finally {
      setFetchingHistory(false)
    }
  }

  const handleSaveImportedMatches = async () => {
    if (!vaultKey || importPreview.length === 0 || importingMatches) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Phiên Vault chưa sẵn sàng. Hãy tải lại trang.')
      return
    }
    setImportingMatches(true)
    setError(null)
    setNotice(null)
    let savedCount = 0
    try {
      for (const item of importPreview) {
        await createTftMatchReview({
          vaultKey,
          repository,
          input: {
            placement: item.placement,
            compPlayed: item.compPlayed,
            mistakeCategory: item.mistakeCategory,
            lessonNote: item.lessonNote,
            durationMinutes: item.durationMinutes,
            matchDate: item.matchDate,
          },
          expectedGeneration: sessionGeneration,
        })
        savedCount += 1
      }
      setImportPreview([])
      setPasteText('')
      setIsImportOpen(false)
      setNotice(`Đã nhập và mã hóa ${savedCount} trận TFT vào Vault cục bộ.`)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Chỉ lưu được ${savedCount}/${importPreview.length} trận TFT.`
      )
    } finally {
      setImportingMatches(false)
      if (savedCount > 0) {
        await refreshVaultState().catch(() => {})
        await reload()
      }
    }
  }

  return (
    <section className="surface-card" aria-labelledby="tft-practice-heading">
      <div className="card-header">
        <div className="brand-group">
          <h2 id="tft-practice-heading" className="card-title">
            Luyện tập TFT
          </h2>
          <span className="brand-subtitle">
            Ghi trận, nhập lịch sử đấu &amp; soi lỗi chiến thuật
          </span>
        </div>
        <div className="tft-header-btn-group">
          {!isFormOpen && (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => {
                setError(null)
                setNotice(null)
                setIsImportOpen((prev) => !prev)
              }}
              aria-expanded={isImportOpen}
              disabled={loading || saving}
            >
              <UiIcon name="download" size={15} />
              <span>Nhập lịch sử</span>
            </button>
          )}
          {!isFormOpen ? (
            <button
              type="button"
              className="selftest-action-btn"
              onClick={() => {
                setIsImportOpen(false)
                openCreateForm()
              }}
              disabled={loading || saving}
            >
              + Ghi trận
            </button>
          ) : (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => {
                resetForm()
                setError(null)
                setIsFormOpen(false)
              }}
              disabled={saving}
            >
              ← Danh sách
            </button>
          )}
        </div>
      </div>

      {isImportOpen && !isFormOpen && (
        <div className="tft-import-panel" role="region" aria-label="Nhập lịch sử đấu TFT">
          <div className="tft-import-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={importTab === 'paste'}
              className="filter-chip"
              aria-pressed={importTab === 'paste'}
              onClick={() => {
                setImportTab('paste')
                setError(null)
              }}
            >
              Dán nhanh (Offline · 0 Key)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={importTab === 'riot'}
              className="filter-chip"
              aria-pressed={importTab === 'riot'}
              onClick={() => {
                setImportTab('riot')
                setError(null)
              }}
            >
              Riot API (Qua Proxy)
            </button>
          </div>

          {importTab === 'paste' ? (
            <div className="tft-import-body">
              <label className="form-field">
                <span className="form-label">
                  Dán mỗi dòng 1 trận (hoặc JSON lịch sử trận):
                </span>
                <textarea
                  className="form-input task-notes"
                  rows={3}
                  placeholder={'Top 2 | Fast 8 Học Viện | xếp bài | Né khống chế tốt hơn\n#5 | Đấu Sĩ | eco | Roll hơi sớm ở 3-2'}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  disabled={importingMatches}
                />
              </label>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={handleParseQuickPaste}
                disabled={!pasteText.trim() || importingMatches}
              >
                Phân tích &amp; Xem trước
              </button>
            </div>
          ) : (
            <div className="tft-import-body">
              <p className="module-item-desc">
                Bước 1: Lấy <strong>Development API Key</strong> miễn phí (hiệu lực 24h) tại{' '}
                <strong>developer.riotgames.com</strong>. Bước 2: Chạy Worker cục bộ{' '}
                <code>ai-gateway</code> rồi điền Riot ID &amp; Key (chỉ giữ trong RAM, không lưu ra đĩa).
              </p>
              <div className="tft-import-grid">
                <label className="form-field">
                  <span className="form-label">Riot ID (Tên#Tag)</span>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="VD: TenGame#VN2"
                    value={riotIdInput}
                    onChange={(e) => setRiotIdInput(e.target.value)}
                    disabled={fetchingHistory || importingMatches}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Máy chủ</span>
                  <select
                    className="form-input"
                    value={riotRegion}
                    onChange={(e) => setRiotRegion(e.target.value as TftImportRegion)}
                    disabled={fetchingHistory || importingMatches}
                  >
                    {TFT_IMPORT_REGIONS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="form-field">
                <span className="form-label">Riot API Key (RAM-only · 24h)</span>
                <input
                  type="password"
                  className="form-input"
                  placeholder="RGAPI-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  value={riotApiKey}
                  onChange={(e) => setRiotApiKey(e.target.value)}
                  disabled={fetchingHistory || importingMatches}
                  autoComplete="off"
                />
              </label>
              <label className="form-field">
                <span className="form-label">Worker Proxy URL</span>
                <input
                  type="url"
                  className="form-input"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  disabled={fetchingHistory || importingMatches}
                />
              </label>
              <button
                type="button"
                className="selftest-action-btn"
                onClick={() => void handleFetchRiotHistory()}
                disabled={
                  fetchingHistory ||
                  importingMatches ||
                  !riotIdInput.trim() ||
                  !riotApiKey.trim()
                }
              >
                {fetchingHistory ? 'Đang kéo trận từ Riot…' : 'Kéo 5 trận gần nhất'}
              </button>
            </div>
          )}

          {importPreview.length > 0 && (
            <div className="tft-import-preview">
              <strong className="form-label">
                Xem trước ({importPreview.length} trận):
              </strong>
              <ul className="tft-import-preview-list">
                {importPreview.map((item) => (
                  <li key={item.sourceId} className="tft-import-preview-item">
                    <span className="phase-tag">Top #{item.placement}</span>
                    <span>{item.compPlayed}</span>
                    <span className="module-item-desc">
                      {getTftMistakeOption(item.mistakeCategory).label}
                    </span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="selftest-action-btn"
                onClick={() => void handleSaveImportedMatches()}
                disabled={importingMatches}
              >
                {importingMatches
                  ? 'Đang mã hóa vào Vault…'
                  : `Lưu ${importPreview.length} trận vào Vault`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Summary metrics */}
      <div className="tft-stats-grid" aria-label="Thống kê luyện tập TFT">
        <article className="tft-stat-card">
          <span className="module-item-desc">Số trận</span>
          <strong>{stats.totalMatches}</strong>
        </article>
        <article className="tft-stat-card">
          <span className="module-item-desc">Tỷ lệ Top 4</span>
          <strong>{stats.totalMatches > 0 ? `${stats.top4RatePercent}%` : '—'}</strong>
        </article>
        <article className="tft-stat-card">
          <span className="module-item-desc">Hạng TB</span>
          <strong>{stats.avgPlacement !== null ? `#${stats.avgPlacement}` : '—'}</strong>
        </article>
      </div>

      {/* Top mistake + 1-tap TFT Quest Proposal */}
      <div className="tft-focus-banner">
        <div className="tft-focus-copy">
          <span className="module-item-name">
            {stats.topMistakes[0]
              ? `Lỗi hay gặp nhất: ${stats.topMistakes[0].label} (${stats.topMistakes[0].count} trận)`
              : 'Bắt đầu ghi 1 trận để tbe xác định lỗi cần luyện'}
          </span>
          <span className="module-item-desc">
            Tạo đề xuất Quest TFT ở trạng thái chờ duyệt — bạn tự quyết định chấp nhận để nhận XP nhánh Chiến thuật.
          </span>
        </div>
        <div className="selftest-button-row">
          <button
            type="button"
            className="selftest-action-btn"
            onClick={() => void handleProposeTftQuest()}
            disabled={stagingQuest || loading || !vaultKey}
          >
            {stagingQuest ? 'Đang lập đề xuất…' : 'Tạo Đề xuất Quest TFT'}
          </button>
          {openSettingsModule && stagedProposalReady && (
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => openSettingsModule('quests')}
            >
              Mở Đề xuất Quest →
            </button>
          )}
        </div>
      </div>

      {error && <div className="vault-error-banner" role="alert">{error}</div>}
      {notice && <div className="vault-info-banner" role="status">{notice}</div>}

      {isFormOpen ? (
        <form className="task-form" onSubmit={(event) => void submit(event)}>
          <fieldset className="habit-day-fieldset">
            <legend className="form-label">Hạng trận (Top 1 – Top 8)</legend>
            <div className="tft-placement-picker" role="group" aria-label="Chọn hạng trận">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((rank) => (
                <button
                  key={rank}
                  type="button"
                  className={`tft-rank-btn${placement === rank ? ' tft-rank-btn-selected' : ''}${rank <= 4 ? ' tft-rank-top4' : ''}`}
                  aria-pressed={placement === rank}
                  onClick={() => setPlacement(rank)}
                  disabled={saving}
                >
                  #{rank}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="form-field">
            <span className="form-label">Đội hình / Bài đã chơi</span>
            <input
              id="tft-comp-input"
              className="form-input"
              type="text"
              required
              maxLength={100}
              value={compPlayed}
              onChange={(e) => setCompPlayed(e.target.value)}
              placeholder="Ví dụ: Fast 8 Học Viện / Reroll Đấu Sĩ"
              disabled={saving}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Lỗi chiến thuật chính cần sửa</span>
            <select
              className="form-input"
              value={mistakeCategory}
              onChange={(e) => setMistakeCategory(e.target.value as TftMistakeCategory)}
              disabled={saving}
            >
              {TFT_MISTAKE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <div className="finance-form-grid">
            <label className="form-field">
              <span className="form-label">Thời lượng (phút)</span>
              <input
                className="form-input"
                type="number"
                min={5}
                max={180}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                disabled={saving}
              />
            </label>
            <label className="form-field">
              <span className="form-label">Ngày đấu</span>
              <input
                className="form-input"
                type="date"
                required
                value={matchDate}
                onChange={(e) => setMatchDate(e.target.value)}
                disabled={saving}
              />
            </label>
          </div>

          <label className="form-field">
            <span className="form-label">Bài học rút ra (tùy chọn)</span>
            <textarea
              className="form-input task-notes"
              maxLength={1000}
              value={lessonNote}
              onChange={(e) => setLessonNote(e.target.value)}
              placeholder="Ví dụ: Stage 3-2 giữ 30 vàng thay vì roll cạn..."
              disabled={saving}
            />
          </label>

          <div className="selftest-button-row">
            <button type="submit" className="selftest-action-btn" disabled={saving}>
              {saving ? 'Đang lưu…' : 'Lưu trận TFT'}
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => {
                resetForm()
                setIsFormOpen(false)
              }}
              disabled={saving}
            >
              Hủy
            </button>
          </div>
        </form>
      ) : (
        <>
          {!loading && stats.topMistakes.length > 0 && (
            <div className="module-toolbar">
              <div className="filter-chip-row" role="group" aria-label="Lọc trận theo nhóm lỗi">
                <button
                  type="button"
                  className="filter-chip"
                  aria-pressed={mistakeFilter === 'all'}
                  onClick={() => setMistakeFilter('all')}
                >
                  <span>Tất cả</span>
                  <span className="filter-chip-count">{matches.length}</span>
                </button>
                {stats.topMistakes.map((m) => (
                  <button
                    key={m.category}
                    type="button"
                    className="filter-chip"
                    aria-pressed={mistakeFilter === m.category}
                    onClick={() =>
                      setMistakeFilter(mistakeFilter === m.category ? 'all' : m.category)
                    }
                  >
                    <span>{m.label}</span>
                    <span className="filter-chip-count">{m.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {loading ? (
            <p className="brand-subtitle" aria-live="polite">
              Đang tải nhật ký trận TFT…
            </p>
          ) : matches.length === 0 ? (
            <div className="journal-empty-state">
              <span className="module-item-name">Chưa có trận TFT nào</span>
              <span className="module-item-desc">
                Bấm “+ Ghi trận TFT” sau mỗi ván đấu để theo dõi Top 4 và tìm lỗi cần sửa.
              </span>
            </div>
          ) : (
            <ul className="task-list" aria-label="Danh sách trận TFT">
              {filteredMatches.map((match) => {
                const mistakeInfo = getTftMistakeOption(match.mistakeCategory)
                const badgeClass =
                  match.placement === 1
                    ? 'tft-placement-badge tft-rank-first'
                    : match.placement <= 4
                      ? 'tft-placement-badge tft-rank-top4'
                      : 'tft-placement-badge tft-rank-bot4'
                return (
                  <li key={match.id} className="task-item">
                    <div className="card-header">
                      <div className="tft-match-title-row">
                        <span className={badgeClass}>Top {match.placement}</span>
                        <strong className="module-item-name">{match.compPlayed}</strong>
                      </div>
                      <span className="phase-tag">{formatMatchDate(match.matchDate)}</span>
                    </div>
                    <span className="module-item-desc">
                      Lỗi chính: <strong>{mistakeInfo.label}</strong>
                      {match.durationMinutes ? ` · ${match.durationMinutes} phút` : ''}
                    </span>
                    {match.lessonNote && (
                      <p className="task-notes-preview">{match.lessonNote}</p>
                    )}
                    <div className="selftest-button-row">
                      <button
                        type="button"
                        className="journal-danger-outline-btn"
                        onClick={() => setDeleteId(deleteId === match.id ? null : match.id)}
                        disabled={saving}
                      >
                        Xóa
                      </button>
                    </div>
                    {deleteId === match.id && (
                      <div
                        className="journal-delete-confirm"
                        role="alertdialog"
                        aria-label="Xác nhận xóa trận TFT"
                      >
                        <span className="module-item-desc">Xóa bản ghi trận TFT này?</span>
                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className="journal-danger-btn"
                            onClick={() => void remove(match.id)}
                            disabled={saving}
                          >
                            Xóa bản ghi
                          </button>
                          <button
                            type="button"
                            className="theme-toggle-btn"
                            onClick={() => setDeleteId(null)}
                            disabled={saving}
                          >
                            Giữ lại
                          </button>
                        </div>
                      </div>
                    )}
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

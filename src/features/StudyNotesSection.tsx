import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import type { StudyNote } from '../types/models'
import { getLocalDateKey } from '../utils/dateKey'
import { focusAndScrollField } from '../utils/focusField'
import { extractUniqueSubjects, filterStudyNotes } from './moduleFilters'
import {
  QuestQuotaExceededError,
  stageQuestProposal,
} from './quest/questProposalService'
import { useOpenSettingsModule } from './settings/SettingsNavigationContext'
import { useOptionalFocusTimer } from './focus/focusTimerContext'
import {
  buildStudyImprovementRawProposal,
  buildStudySessionNoteDraft,
  formatFocusClock,
  STUDY_FOCUS_PRESETS,
} from './study/studySessionHelper'
import {
  createStudyNote,
  deleteStudyNote,
  listStudyNotesWithEnvelopeMeta,
  updateStudyNote,
} from './studyNoteService'
import { MutationConflictError } from './mutationGuard'

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))
}

export function StudyNotesSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const openSettingsModule = useOpenSettingsModule()
  const focusTimer = useOptionalFocusTimer()
  const [notes, setNotes] = useState<StudyNote[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState('')
  const [content, setContent] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingEnvelopeUpdatedAt, setEditingEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [editingGeneration, setEditingGeneration] = useState<number | undefined>(undefined)
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [selectedSubject, setSelectedSubject] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  const subjects = useMemo(() => extractUniqueSubjects(notes), [notes])
  const filteredNotes = useMemo(
    () =>
      filterStudyNotes(notes, {
        subject: selectedSubject,
        query: searchQuery,
      }),
    [notes, selectedSubject, searchQuery]
  )

  // WS3 Study Improvement — Focus Session Timer state (RAM-only)
  const [focusPresetMin, setFocusPresetMin] = useState<number>(25)
  const [focusRemainingSec, setFocusRemainingSec] = useState<number>(25 * 60)
  const [focusRunning, setFocusRunning] = useState(false)
  const [focusSubject, setFocusSubject] = useState('')
  const [focusTopic, setFocusTopic] = useState('')
  const [stagingStudyQuest, setStagingStudyQuest] = useState(false)
  const [studyQuestStaged, setStudyQuestStaged] = useState(false)

  useEffect(() => {
    if (!focusRunning) return
    const timer = window.setInterval(() => {
      setFocusRemainingSec((prev) => {
        if (prev <= 1) {
          setFocusRunning(false)
          setNotice('Hoàn tất phiên học tập trung! Bạn có thể lưu ghi chú tổng kết hoặc tạo Đề xuất Quest Học tập.')
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [focusRunning])

  const selectFocusPreset = (minutes: number) => {
    setFocusRunning(false)
    setFocusPresetMin(minutes)
    setFocusRemainingSec(minutes * 60)
  }

  const openNoteFromFocusSession = () => {
    const elapsedSec = Math.max(0, focusPresetMin * 60 - focusRemainingSec)
    const elapsedMinutes = Math.max(1, Math.round(elapsedSec / 60) || focusPresetMin)
    const draft = buildStudySessionNoteDraft({
      subject: focusSubject || selectedSubject,
      topic: focusTopic,
      plannedMinutes: focusPresetMin,
      elapsedMinutes,
      dateKey: getLocalDateKey(new Date()),
    })
    reset()
    setTitle(draft.title)
    setSubject(draft.subject)
    setContent(draft.content)
    setDeleteId(null)
    setError(null)
    setNotice(null)
    setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('study-note-title'))
  }

  const handleStageStudyQuest = async () => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại.')
      return
    }
    setStagingStudyQuest(true)
    setError(null)
    setNotice(null)
    setStudyQuestStaged(false)
    try {
      const rawProposal = buildStudyImprovementRawProposal({
        subject: focusSubject || selectedSubject || subjects[0] || 'Học tập',
        topic: focusTopic,
        targetMinutes: focusPresetMin,
        vaultGeneration: sessionGeneration,
        existingNotesCount: notes.length,
      })
      const staged = await stageQuestProposal({
        vaultKey,
        repository,
        rawProposal,
        expectedGeneration: sessionGeneration,
      })
      await refreshVaultState().catch(() => {})
      setStudyQuestStaged(true)
      setNotice(
        staged.deduplicated
          ? `Đề xuất "${staged.proposal.title}" đã nằm sẵn trong hàng chờ duyệt.`
          : `Đã tạo đề xuất Quest Học tập "${staged.proposal.title}" ở trạng thái chờ duyệt.`
      )
    } catch (err) {
      if (err instanceof QuestQuotaExceededError) {
        setError(err.message)
      } else {
        setError(err instanceof Error ? err.message : 'Không thể tạo đề xuất Quest Học tập.')
      }
    } finally {
      setStagingStudyQuest(false)
    }
  }

  const reload = useCallback(async () => {
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    try {
      const result = await listStudyNotesWithEnvelopeMeta({ vaultKey, repository })
      setNotes(result.notes)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    }
    catch { setError('Không thể tải ghi chú học tập.') }
    finally { setLoading(false) }
  }, [repository, vaultKey, vaultMeta?.activeGeneration])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey) return
    const capturedGeneration = vaultMeta?.activeGeneration
    void listStudyNotesWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setNotes(result.notes)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch(() => { if (!cancelled) setError('Không thể tải ghi chú học tập.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [repository, vaultKey, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const reset = () => {
    setTitle(''); setSubject(''); setContent(''); setEditingId(null)
    setEditingEnvelopeUpdatedAt(undefined); setEditingGeneration(undefined)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey) return
    const sessionGeneration = editingId
      ? (editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration)
      : (loadedGeneration ?? vaultMeta?.activeGeneration)
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true); setError(null); setNotice(null)
    let savedOk = false
    try {
      const input = { title, subject, content }
      if (editingId) {
        await updateStudyNote({
          vaultKey,
          repository,
          id: editingId,
          input,
          expectedEnvelopeUpdatedAt: editingEnvelopeUpdatedAt,
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã lưu thay đổi ghi chú.')
      } else {
        await createStudyNote({
          vaultKey,
          repository,
          input,
          expectedGeneration: sessionGeneration,
        })
        setNotice('Đã tạo ghi chú học tập.')
      }
      savedOk = true
      reset(); setIsFormOpen(false)
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError('Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.')
        } else {
          setError('Ghi chú đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể lưu ghi chú.')
      }
    }
    if (savedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã lưu ghi chú vào Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const openCreateForm = () => {
    reset(); setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('study-note-title'))
  }

  const closeForm = () => {
    reset(); setError(null); setIsFormOpen(false)
  }

  const edit = (note: StudyNote) => {
    setEditingId(note.id); setEditingEnvelopeUpdatedAt(envelopeVersions[note.id])
    setEditingGeneration(loadedGeneration ?? vaultMeta?.activeGeneration)
    setTitle(note.title); setSubject(note.subject ?? ''); setContent(note.content); setDeleteId(null); setError(null); setNotice(null); setIsFormOpen(true)
    window.requestAnimationFrame(() => focusAndScrollField('study-note-title'))
  }

  const remove = async (id: string) => {
    if (!vaultKey) return
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setError('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setSaving(true); setError(null); setNotice(null)
    let deletedOk = false
    try {
      await deleteStudyNote({
        vaultKey,
        repository,
        id,
        expectedEnvelopeUpdatedAt: envelopeVersions[id],
        expectedGeneration: sessionGeneration,
      })
      deletedOk = true
      setDeleteId(null); setNotice('Đã xóa ghi chú.')
      if (editingId === id) reset()
    } catch (err) {
      setDeleteId(null)
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setError('Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.')
        } else {
          setError('Ghi chú vừa được thay đổi ở nơi khác nên chưa xóa. Danh sách vừa được tải lại.')
          await reload()
        }
      } else {
        setError(err instanceof Error ? err.message : 'Không thể xóa ghi chú.')
      }
    }
    if (deletedOk) {
      try { await refreshVaultState() }
      catch { setNotice('Đã xóa ghi chú khỏi Vault, nhưng chưa đồng bộ lại trạng thái tổng.') }
      await reload()
    }
    setSaving(false)
  }

  const isLongNote = (text: string) => text.length > 180 || text.split('\n').length > 4

  return (
    <section className="surface-card" aria-labelledby="study-notes-heading">
      <div className="card-header">
        <h2 id="study-notes-heading" className="card-title">Ghi chú học tập</h2>
        <div className="card-header-meta">
          <span className="phase-tag">{notes.length} ghi chú</span>
          {!isFormOpen ? (
            <button type="button" className="selftest-action-btn" onClick={openCreateForm} disabled={loading || saving}>+ Thêm ghi chú</button>
          ) : (
            <button type="button" className="theme-toggle-btn" onClick={closeForm} disabled={saving}>← Danh sách</button>
          )}
        </div>
      </div>

      {isFormOpen ? (
        <>
          <form className="study-note-form" onSubmit={(event) => void submit(event)}>
            {editingId && <div className="edit-mode-banner" role="status"><span>Đang sửa ghi chú…</span></div>}
            <label className="form-field"><span className="form-label">Tiêu đề</span><input id="study-note-title" className="form-input" required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Ví dụ: Chương 1 — Tổng quan" disabled={saving} /></label>
            <label className="form-field"><span className="form-label">Môn học (không bắt buộc, tự nhập)</span><input className="form-input" maxLength={120} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="Ví dụ: Sinh học" disabled={saving} /></label>
            <label className="form-field"><span className="form-label">Nội dung</span><textarea className="form-input study-note-content" required maxLength={50000} value={content} onChange={(event) => setContent(event.target.value)} placeholder="Ghi lại kiến thức cần nhớ…" disabled={saving} /></label>
            <div className="selftest-button-row"><button className="selftest-action-btn" type="submit" disabled={saving}>{saving ? 'Đang lưu…' : editingId ? 'Lưu ghi chú' : 'Thêm ghi chú'}</button><button className="theme-toggle-btn" type="button" onClick={closeForm} disabled={saving}>Hủy</button></div>
          </form>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
        </>
      ) : (
        <>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
          {notice && (
            <div className="vault-info-banner" role="status">
              <span>{notice}</span>
              {studyQuestStaged && openSettingsModule && (
                <div className="selftest-button-row" style={{ marginTop: '0.45rem' }}>
                  <button
                    type="button"
                    className="theme-toggle-btn"
                    onClick={() => openSettingsModule('quests')}
                  >
                    Mở Đề xuất Quest →
                  </button>
                </div>
              )}
            </div>
          )}

          {/* WS3 Study Improvement: Collapsible Focus Session Timer */}
          <details className="study-focus-panel">
            <summary className="study-focus-summary">
              <span>⏱ Phiên học tập trung (Study Focus)</span>
              <strong className="study-focus-clock-pill" aria-live="off">
                {formatFocusClock(focusRemainingSec)}
              </strong>
            </summary>
            <div className="study-focus-body">
              <div className="filter-chip-row" role="group" aria-label="Chọn thời lượng phiên học">
                {STUDY_FOCUS_PRESETS.map((min) => (
                  <button
                    key={min}
                    type="button"
                    className="filter-chip"
                    aria-pressed={focusPresetMin === min}
                    onClick={() => selectFocusPreset(min)}
                  >
                    {min} phút
                  </button>
                ))}
              </div>
              <div className="finance-form-grid">
                <label className="form-field">
                  <span className="form-label">Môn học</span>
                  <input
                    className="form-input"
                    type="text"
                    maxLength={80}
                    value={focusSubject}
                    onChange={(e) => setFocusSubject(e.target.value)}
                    placeholder={selectedSubject || subjects[0] || 'Ví dụ: Giải tích / IELTS'}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Chủ đề phiên này</span>
                  <input
                    className="form-input"
                    type="text"
                    maxLength={100}
                    value={focusTopic}
                    onChange={(e) => setFocusTopic(e.target.value)}
                    placeholder="Ví dụ: Chương 3 — Chuỗi số"
                  />
                </label>
              </div>
              <div className="selftest-button-row">
                {focusTimer && (
                  <button
                    type="button"
                    className="selftest-action-btn"
                    onClick={() =>
                      focusTimer.openFocusForTarget({
                        target: {
                          kind: 'study',
                          id: `study_${(focusSubject || selectedSubject || 'chung').trim().toLowerCase()}_${(focusTopic || 'on_tap').trim().toLowerCase()}`,
                          title:
                            focusTopic.trim() ||
                            `Học ${focusSubject.trim() || selectedSubject || subjects[0] || 'tập trung'}`,
                          category: 'study',
                          subject:
                            focusSubject.trim() ||
                            selectedSubject ||
                            subjects[0] ||
                            'Học tập',
                        },
                        minutes: focusPresetMin,
                        autoStart: true,
                      })
                    }
                  >
                    ⏱ Bắt đầu đồng hồ TFT ({focusPresetMin}p)
                  </button>
                )}
                <button
                  type="button"
                  className={focusTimer ? 'theme-toggle-btn' : 'selftest-action-btn'}
                  onClick={() => setFocusRunning((running) => !running)}
                >
                  {focusRunning
                    ? 'Tạm dừng'
                    : focusRemainingSec < focusPresetMin * 60 && focusRemainingSec > 0
                      ? 'Tiếp tục'
                      : 'Đếm tại chỗ'}
                </button>
                <button
                  type="button"
                  className="theme-toggle-btn"
                  onClick={() => selectFocusPreset(focusPresetMin)}
                >
                  Đặt lại
                </button>
                <button
                  type="button"
                  className="theme-toggle-btn"
                  onClick={openNoteFromFocusSession}
                >
                  Ghi chú phiên này
                </button>
                <button
                  type="button"
                  className="theme-toggle-btn"
                  onClick={() => void handleStageStudyQuest()}
                  disabled={stagingStudyQuest || !vaultKey}
                >
                  {stagingStudyQuest ? 'Đang lập Quest…' : 'Tạo Đề xuất Quest Học tập'}
                </button>
              </div>
            </div>
          </details>
          {!loading && notes.length > 0 && (
            <div className="module-toolbar">
              <div className="module-search-wrap">
                <input
                  type="search"
                  className="form-input module-search-input"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Tìm ghi chú theo tiêu đề, môn học hoặc nội dung…"
                  aria-label="Tìm ghi chú học tập"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="module-search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Xóa từ khóa tìm kiếm"
                  >
                    ×
                  </button>
                )}
              </div>
              {subjects.length > 0 && (
                <div className="filter-chip-row" role="group" aria-label="Lọc theo môn học">
                  <button
                    type="button"
                    className="filter-chip"
                    aria-pressed={selectedSubject === ''}
                    onClick={() => setSelectedSubject('')}
                  >
                    <span>Tất cả môn</span>
                    <span className="filter-chip-count">{notes.length}</span>
                  </button>
                  {subjects.map((subj) => (
                    <button
                      key={subj}
                      type="button"
                      className="filter-chip"
                      aria-pressed={selectedSubject === subj}
                      onClick={() => setSelectedSubject(selectedSubject === subj ? '' : subj)}
                    >
                      <span>{subj}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {loading ? <p className="brand-subtitle" aria-live="polite">Đang tải ghi chú…</p> : notes.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Chưa có ghi chú học tập</span><span className="module-item-desc">Bấm “+ Thêm ghi chú” ở góc trên để lưu ghi chú đầu tiên.</span></div> : filteredNotes.length === 0 ? <div className="journal-empty-state"><span className="module-item-name">Không có ghi chú phù hợp</span><span className="module-item-desc">Thử đổi môn học hoặc xóa từ khóa tìm kiếm.</span><button type="button" className="theme-toggle-btn" onClick={() => { setSelectedSubject(''); setSearchQuery('') }}>Hiện tất cả ghi chú</button></div> : (
            <ul className="study-note-list">{filteredNotes.map((note) => {
              const canExpand = isLongNote(note.content)
              const expanded = Boolean(expandedIds[note.id])
              return <li key={note.id} className="study-note-item">
                <div className="study-note-heading"><div><h3 className="module-item-name">{note.title}</h3><span className="module-item-desc">{note.subject || 'Chưa gắn môn học'} · Cập nhật {formatDate(note.updatedAt)}</span></div></div>
                <p className={canExpand && !expanded ? 'study-note-preview study-note-preview-collapsed' : 'study-note-preview'}>{note.content}</p>
                {canExpand && (
                  <button
                    type="button"
                    className="dashboard-link-btn"
                    aria-expanded={expanded}
                    onClick={() => setExpandedIds((current) => ({ ...current, [note.id]: !expanded }))}
                  >
                    {expanded ? 'Thu gọn' : 'Xem thêm'}
                  </button>
                )}
                <div className="selftest-button-row"><button type="button" className="theme-toggle-btn" onClick={() => edit(note)} disabled={saving}>Sửa</button><button type="button" className="journal-danger-outline-btn" onClick={() => setDeleteId(deleteId === note.id ? null : note.id)} disabled={saving}>Xóa</button></div>
                {deleteId === note.id && <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa ghi chú"><span className="module-item-desc">Xóa ghi chú này?</span><div className="selftest-button-row"><button type="button" className="journal-danger-btn" onClick={() => void remove(note.id)} disabled={saving}>Xóa ghi chú</button><button type="button" className="theme-toggle-btn" onClick={() => setDeleteId(null)} disabled={saving}>Giữ lại</button></div></div>}
              </li>
            })}</ul>
          )}
        </>
      )}
    </section>
  )
}

/**
 * MyLife – Personal OS | Minimal Encrypted Journal UI (Milestone 0.6)
 *
 * Tính năng:
 * - Tạo, xem danh sách (mới cập nhật lên trước), xem chi tiết, sửa và xóa mục nhật ký.
 * - Yêu cầu xác nhận rõ ràng trước khi xóa.
 * - Chỉ đọc và hiển thị dữ liệu khi Vault đang mở khóa (status === 'unlocked' && vaultKey !== null).
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import type { JournalEntry } from '../../types/models'
import { countJournalTextStats, filterJournalEntries } from '../moduleFilters'
import {
  createJournalEntry,
  deleteJournalEntry,
  listJournalEntriesWithEnvelopeMeta,
  updateJournalEntry,
} from './journalService'
import { MutationConflictError } from '../mutationGuard'

type JournalViewMode = 'list' | 'create' | 'view' | 'edit'

function formatJournalTimestamp(isoString: string): string {
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return isoString
  }
  return new Intl.DateTimeFormat('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(parsed)
}

export function JournalSection() {
  const { status, vaultKey, vaultMeta, repository, refreshVaultState } =
    useVault()

  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [envelopeVersions, setEnvelopeVersions] = useState<Record<string, string>>({})
  const [loadedGeneration, setLoadedGeneration] = useState<number | undefined>(undefined)
  const [editingEnvelopeUpdatedAt, setEditingEnvelopeUpdatedAt] = useState<string | undefined>(undefined)
  const [editingGeneration, setEditingGeneration] = useState<number | undefined>(undefined)
  const [isLoading, setIsLoading] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [mode, setMode] = useState<JournalViewMode>('list')
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const [titleInput, setTitleInput] = useState('')
  const [contentInput, setContentInput] = useState('')

  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')

  const filteredEntries = useMemo(
    () => filterJournalEntries(entries, searchQuery),
    [entries, searchQuery]
  )
  const editorStats = useMemo(
    () => countJournalTextStats(contentInput),
    [contentInput]
  )

  const loadEntries = useCallback(async () => {
    if (status !== 'unlocked' || !vaultKey) {
      setEntries([])
      setEnvelopeVersions({})
      return
    }

    const capturedGeneration = vaultMeta?.activeGeneration
    setIsLoading(true)
    setErrorMessage(null)
    try {
      const result = await listJournalEntriesWithEnvelopeMeta({
        vaultKey,
        repository,
      })
      setEntries(result.entries)
      setEnvelopeVersions(result.envelopeUpdatedAtById)
      setLoadedGeneration(capturedGeneration)
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Không thể tải danh sách nhật ký đã mã hóa.'
      )
    } finally {
      setIsLoading(false)
    }
  }, [status, vaultKey, repository, vaultMeta?.activeGeneration])

  // Tải lại danh sách khi mở khóa hoặc khi activeGeneration / currentRevision thay đổi (ví dụ sau Restore)
  useEffect(() => {
    let cancelled = false
    if (status !== 'unlocked' || !vaultKey) {
      queueMicrotask(() => {
        if (cancelled) return
        setEntries([])
        setEnvelopeVersions({})
        setSelectedEntryId(null)
        setConfirmDeleteId(null)
        setTitleInput('')
        setContentInput('')
        setMode('list')
      })
      return () => {
        cancelled = true
      }
    }

    const capturedGeneration = vaultMeta?.activeGeneration
    void listJournalEntriesWithEnvelopeMeta({ vaultKey, repository })
      .then((result) => {
        if (!cancelled) {
          setErrorMessage(null)
          setEntries(result.entries)
          setEnvelopeVersions(result.envelopeUpdatedAtById)
          setLoadedGeneration(capturedGeneration)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : 'Không thể tải danh sách nhật ký đã mã hóa.'
          )
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    status,
    vaultKey,
    repository,
    vaultMeta?.activeGeneration,
    vaultMeta?.currentRevision,
  ])

  if (status !== 'unlocked' || !vaultKey) {
    return null
  }

  const selectedEntry =
    entries.find((item) => item.id === selectedEntryId) ?? null

  const handleOpenCreateForm = () => {
    setErrorMessage(null)
    setStatusMessage(null)
    setConfirmDeleteId(null)
    setTitleInput('')
    setContentInput('')
    setMode('create')
  }

  const handleOpenViewEntry = (entry: JournalEntry) => {
    setErrorMessage(null)
    setStatusMessage(null)
    setConfirmDeleteId(null)
    setSelectedEntryId(entry.id)
    setMode('view')
  }

  const handleOpenEditForm = (entry: JournalEntry) => {
    setErrorMessage(null)
    setStatusMessage(null)
    setConfirmDeleteId(null)
    setSelectedEntryId(entry.id)
    setEditingEnvelopeUpdatedAt(envelopeVersions[entry.id])
    setEditingGeneration(loadedGeneration ?? vaultMeta?.activeGeneration)
    setTitleInput(entry.title ?? '')
    setContentInput(entry.content)
    setMode('edit')
  }

  const handleBackToList = () => {
    setErrorMessage(null)
    setConfirmDeleteId(null)
    setEditingEnvelopeUpdatedAt(undefined)
    setEditingGeneration(undefined)
    setTitleInput('')
    setContentInput('')
    setMode('list')
  }

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setErrorMessage('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setErrorMessage(null)
    setStatusMessage(null)
    setIsSubmitting(true)

    try {
      const { entry } = await createJournalEntry({
        vaultKey,
        repository,
        input: {
          title: titleInput,
          content: contentInput,
        },
        expectedGeneration: sessionGeneration,
      })

      setTitleInput('')
      setContentInput('')
      await refreshVaultState()
      await loadEntries()
      setSelectedEntryId(entry.id)
      setMode('view')
      setStatusMessage('Đã tạo và mã hóa mục nhật ký mới.')
    } catch (err) {
      if (err instanceof MutationConflictError && err.message.includes('phiên bản Vault')) {
        setErrorMessage(
          'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
        )
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Không thể lưu mục nhật ký mới.'
        )
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleEditSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedEntryId) {
      return
    }
    const sessionGeneration =
      editingGeneration ?? loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setErrorMessage('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setErrorMessage(null)
    setStatusMessage(null)
    setIsSubmitting(true)

    try {
      const { entry } = await updateJournalEntry({
        vaultKey,
        repository,
        input: {
          id: selectedEntryId,
          title: titleInput,
          content: contentInput,
        },
        expectedEnvelopeUpdatedAt: editingEnvelopeUpdatedAt,
        expectedGeneration: sessionGeneration,
      })

      setEditingEnvelopeUpdatedAt(undefined)
      setEditingGeneration(undefined)
      setTitleInput('')
      setContentInput('')
      await refreshVaultState()
      await loadEntries()
      setSelectedEntryId(entry.id)
      setMode('view')
      setStatusMessage('Đã cập nhật và mã hóa lại mục nhật ký.')
    } catch (err) {
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setErrorMessage(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác vừa rồi đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setErrorMessage('Mục nhật ký đã thay đổi ở nơi khác. Danh sách vừa được tải lại.')
          await loadEntries()
        }
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Không thể cập nhật mục nhật ký.'
        )
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleConfirmDelete = async (entryId: string) => {
    const sessionGeneration = loadedGeneration ?? vaultMeta?.activeGeneration
    if (typeof sessionGeneration !== 'number') {
      setErrorMessage('Chưa xác định được phiên bản Vault hiện tại. Vui lòng tải lại trang.')
      return
    }
    setErrorMessage(null)
    setStatusMessage(null)
    setIsSubmitting(true)

    try {
      await deleteJournalEntry({
        vaultKey,
        repository,
        id: entryId,
        expectedEnvelopeUpdatedAt: envelopeVersions[entryId],
        expectedGeneration: sessionGeneration,
      })

      setConfirmDeleteId(null)
      if (selectedEntryId === entryId) {
        setSelectedEntryId(null)
        setMode('list')
      }

      await refreshVaultState()
      await loadEntries()
      setStatusMessage('Đã xóa mục nhật ký khỏi kho lưu trữ.')
    } catch (err) {
      setConfirmDeleteId(null)
      if (err instanceof MutationConflictError) {
        if (err.message.includes('phiên bản Vault')) {
          setErrorMessage(
            'Phiên Vault đã thay đổi ở nơi khác. Thao tác xóa đã bị từ chối để bảo vệ dữ liệu; vui lòng tải lại trang hoặc mở khóa lại Vault.'
          )
        } else {
          setErrorMessage('Mục nhật ký vừa được thay đổi ở nơi khác nên chưa xóa. Danh sách vừa được tải lại.')
          await loadEntries()
        }
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Không thể xóa mục nhật ký.'
        )
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="journal-section-heading">
      <div className="card-header">
        <div className="brand-group">
          <h2 id="journal-section-heading" className="card-title">
            Nhật ký cá nhân
          </h2>
          <span className="brand-subtitle">
            {entries.length} mục nhật ký · mới cập nhật hiển thị trước
          </span>
        </div>

        {mode === 'list' ? (
          <button
            type="button"
            className="selftest-action-btn"
            onClick={handleOpenCreateForm}
            disabled={isLoading || isSubmitting}
          >
            + Viết mục mới
          </button>
        ) : (
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={handleBackToList}
            disabled={isSubmitting}
          >
            ← Danh sách
          </button>
        )}
      </div>

      {errorMessage && (
        <div className="vault-error-banner" role="alert">
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="vault-info-banner" role="status">
          {statusMessage}
        </div>
      )}

      {/* Chế độ 1: Tạo mới hoặc Chỉnh sửa mục nhật ký */}
      {(mode === 'create' || mode === 'edit') && (
        <form
          className="vault-form journal-form"
          onSubmit={mode === 'create' ? handleCreateSubmit : handleEditSubmit}
          noValidate
        >
          <h3 className="module-item-name">
            {mode === 'create'
              ? 'Viết mục nhật ký mới'
              : 'Chỉnh sửa mục nhật ký'}
          </h3>

          <div className="form-field">
            <label htmlFor="journal-title-input" className="form-label">
              Tiêu đề (Tùy chọn)
            </label>
            <input
              id="journal-title-input"
              type="text"
              className="form-input"
              placeholder="Ví dụ: Ghi chú cuối ngày..."
              value={titleInput}
              onChange={(e) => {
                if (errorMessage) setErrorMessage(null)
                setTitleInput(e.target.value)
              }}
              disabled={isSubmitting}
            />
          </div>

          <div className="form-field">
            <label htmlFor="journal-content-input" className="form-label">
              Nội dung nhật ký (Bắt buộc)
            </label>
            <textarea
              id="journal-content-input"
              className="form-input journal-textarea"
              rows={6}
              placeholder="Nhập suy nghĩ, sự việc hoặc ghi chép cá nhân của bạn..."
              value={contentInput}
              onChange={(e) => {
                if (errorMessage) setErrorMessage(null)
                setContentInput(e.target.value)
              }}
              disabled={isSubmitting}
              required
            />
            <span className="journal-editor-meta" aria-live="polite">
              {editorStats.words} từ · {editorStats.chars} ký tự
            </span>
          </div>

          <div className="selftest-button-row">
            <button
              type="submit"
              className="selftest-action-btn"
              disabled={isSubmitting}
            >
              {isSubmitting
                ? 'Đang mã hóa & lưu...'
                : mode === 'create'
                  ? 'Lưu mục nhật ký'
                  : 'Lưu thay đổi'}
            </button>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={
                mode === 'edit' && selectedEntry
                  ? () => handleOpenViewEntry(selectedEntry)
                  : handleBackToList
              }
              disabled={isSubmitting}
            >
              Hủy
            </button>
          </div>
        </form>
      )}

      {/* Chế độ 2: Xem chi tiết một mục nhật ký */}
      {mode === 'view' && selectedEntry && (
        <article
          className="journal-detail-card"
          aria-labelledby="journal-detail-title"
        >
          <div className="card-header">
            <h3 id="journal-detail-title" className="card-title">
              {selectedEntry.title ?? 'Không có tiêu đề'}
            </h3>
          </div>

          <div className="journal-timestamps">
            <span>
              Cập nhật: {formatJournalTimestamp(selectedEntry.updatedAt)}
            </span>
            <span>
              Tạo lúc: {formatJournalTimestamp(selectedEntry.createdAt)}
            </span>
          </div>

          <div className="journal-content-body">{selectedEntry.content}</div>

          {confirmDeleteId === selectedEntry.id ? (
            <div
              className="journal-delete-confirm"
              role="alertdialog"
              aria-labelledby="confirm-delete-heading"
            >
              <p id="confirm-delete-heading" className="module-item-name">
                Xác nhận xóa mục nhật ký này? Thao tác này không thể hoàn tác.
              </p>
              <div className="selftest-button-row">
                <button
                  type="button"
                  className="journal-danger-btn"
                  onClick={() => handleConfirmDelete(selectedEntry.id)}
                  disabled={isSubmitting}
                >
                  {isSubmitting ? 'Đang xóa...' : 'Xác nhận xóa vĩnh viễn'}
                </button>
                <button
                  type="button"
                  className="theme-toggle-btn"
                  onClick={() => setConfirmDeleteId(null)}
                  disabled={isSubmitting}
                >
                  Giữ lại
                </button>
              </div>
            </div>
          ) : (
            <div className="selftest-button-row">
              <button
                type="button"
                className="selftest-action-btn"
                onClick={() => handleOpenEditForm(selectedEntry)}
                disabled={isSubmitting}
              >
                Sửa mục này
              </button>
              <button
                type="button"
                className="journal-danger-outline-btn"
                onClick={() => setConfirmDeleteId(selectedEntry.id)}
                disabled={isSubmitting}
              >
                Xóa mục này
              </button>
            </div>
          )}
        </article>
      )}

      {/* Chế độ 3: Danh sách mục nhật ký (mới cập nhật hiển thị trước) */}
      {mode === 'list' && (
        <>
          {!isLoading && entries.length > 0 && (
            <div className="module-toolbar">
              <div className="module-search-wrap">
                <input
                  type="search"
                  className="form-input module-search-input"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="Tìm trong nhật ký (tiêu đề hoặc nội dung)…"
                  aria-label="Tìm kiếm nhật ký"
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
            </div>
          )}
          {isLoading ? (
            <p className="card-description" aria-live="polite">
              Đang đọc và giải mã danh sách nhật ký...
            </p>
          ) : entries.length === 0 ? (
            <div className="journal-empty-state">
              <p className="module-item-name">Chưa có mục nhật ký nào.</p>
              <p className="module-item-desc">
                Bấm nút &ldquo;+ Viết mục mới&rdquo; ở góc trên để tạo mục nhật
                ký đầu tiên.
              </p>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="journal-empty-state">
              <p className="module-item-name">Không tìm thấy mục nhật ký phù hợp.</p>
              <button
                type="button"
                className="theme-toggle-btn"
                onClick={() => setSearchQuery('')}
              >
                Xóa bộ lọc tìm kiếm
              </button>
            </div>
          ) : (
            <ul className="journal-list" aria-label="Danh sách mục nhật ký">
              {filteredEntries.map((entry) => {
                const isConfirmingDelete = confirmDeleteId === entry.id
                const previewText =
                  entry.content.length > 120
                    ? `${entry.content.slice(0, 120)}...`
                    : entry.content

                return (
                  <li key={entry.id} className="journal-list-item">
                    <div className="journal-item-header">
                      <span className="module-item-name">
                        {entry.title ?? 'Không có tiêu đề'}
                      </span>
                      <span className="phase-tag">
                        {formatJournalTimestamp(entry.updatedAt)}
                      </span>
                    </div>

                    <p className="journal-item-preview">{previewText}</p>

                    <div className="journal-timestamps">
                      <span>
                        Ngày tạo: {formatJournalTimestamp(entry.createdAt)}
                      </span>
                    </div>

                    {isConfirmingDelete ? (
                      <div
                        className="journal-delete-confirm"
                        role="alertdialog"
                        aria-label="Xác nhận xóa mục nhật ký"
                      >
                        <span className="module-item-name">
                          Bạn có chắc chắn muốn xóa mục này?
                        </span>
                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className="journal-danger-btn"
                            onClick={() => handleConfirmDelete(entry.id)}
                            disabled={isSubmitting}
                          >
                            {isSubmitting ? 'Đang xóa...' : 'Xác nhận xóa'}
                          </button>
                          <button
                            type="button"
                            className="theme-toggle-btn"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={isSubmitting}
                          >
                            Hủy
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="selftest-button-row">
                        <button
                          type="button"
                          className="theme-toggle-btn"
                          onClick={() => handleOpenViewEntry(entry)}
                          disabled={isSubmitting}
                        >
                          Xem chi tiết
                        </button>
                        <button
                          type="button"
                          className="theme-toggle-btn"
                          onClick={() => handleOpenEditForm(entry)}
                          disabled={isSubmitting}
                        >
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="journal-danger-outline-btn"
                          onClick={() => setConfirmDeleteId(entry.id)}
                          disabled={isSubmitting}
                        >
                          Xóa
                        </button>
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


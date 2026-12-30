/**
 * MyLife – Personal OS | Savings-Only Finance Module (Ví Tiết Kiệm)
 *
 * Tập trung hoàn toàn vào Ví tiết kiệm (bỏ phần chi tiêu hằng ngày / ví sinh hoạt).
 * Bảo toàn 100% schema Finance v2, công thức `calculateSavingsWalletBalance`,
 * mã hóa Vault và dữ liệu lịch sử cũ (không xóa bản ghi cũ khỏi Vault).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
} from 'react'
import { useVault } from '../app/vaultContextInstance'
import { RollingDigits } from '../components/LucianMotionPrimitives'
import type {
  FinanceRecord,
  FinanceWalletTransaction,
} from '../types/models'
import { focusAndScrollField } from '../utils/focusField'
import {
  calculateSavingsWalletBalance,
  createWalletTransaction,
  deleteWalletTransaction,
  getLocalFinanceDate,
  initializeFinanceWallet,
  listFinanceRecords,
  reconcileFinanceWeeks,
  resolveIncomeDestinationWallet,
  updateWalletTransaction,
} from './financeService'

function isWalletTransaction(record: FinanceRecord): record is FinanceWalletTransaction {
  return (
    'financeModelVersion' in record &&
    record.type !== 'wallet_initialization' &&
    record.type !== 'weekly_period'
  )
}

function isSavingsTransaction(transaction: FinanceWalletTransaction): boolean {
  if (transaction.type === 'transfer') return true
  return transaction.type === 'income' && resolveIncomeDestinationWallet(transaction) === 'savings'
}

function formatMoney(amount: number): string {
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(amount)
}

function formatDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat('vi-VN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(year, month - 1, day))
}

export function FinanceSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [records, setRecords] = useState<FinanceRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [initialSavings, setInitialSavings] = useState('')
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(getLocalFinanceDate())
  const [category, setCategory] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingType, setEditingType] = useState<'income' | 'transfer'>('income')
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  const hasLoadedRef = useRef(false)
  const actionInFlightRef = useRef(false)
  const mountedRef = useRef(true)
  const vaultKeyRef = useRef<CryptoKey | null>(vaultKey)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    vaultKeyRef.current = vaultKey
  }, [vaultKey])

  const reload = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!vaultKey) return
      if (!options?.silent) setLoading(true)
      setError(null)
      try {
        let next = await listFinanceRecords({ vaultKey, repository })
        if (!mountedRef.current || vaultKeyRef.current !== vaultKey) return
        if (
          next.some(
            (record) =>
              'financeModelVersion' in record && record.type === 'wallet_initialization'
          )
        ) {
          await reconcileFinanceWeeks({ vaultKey, repository })
          next = await listFinanceRecords({ vaultKey, repository })
        }
        if (!mountedRef.current || vaultKeyRef.current !== vaultKey) return
        hasLoadedRef.current = true
        setHasLoadedOnce(true)
        setRecords(next)
      } catch (err) {
        if (mountedRef.current && vaultKeyRef.current === vaultKey) {
          setError(
            err instanceof Error ? err.message : 'Không thể tải dữ liệu Ví tiết kiệm.'
          )
        }
      } finally {
        if (mountedRef.current && vaultKeyRef.current === vaultKey) {
          setLoading(false)
        }
      }
    },
    [repository, vaultKey]
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void reload({ silent: hasLoadedRef.current })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [reload, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const initialization = records.find(
    (record) =>
      'financeModelVersion' in record && record.type === 'wallet_initialization'
  )
  const walletTransactions = useMemo(
    () => records.filter(isWalletTransaction),
    [records]
  )
  const savingsTransactions = useMemo(
    () =>
      walletTransactions
        .filter(isSavingsTransaction)
        .sort(
          (a, b) =>
            b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)
        ),
    [walletTransactions]
  )
  const savingsBalance = calculateSavingsWalletBalance(
    walletTransactions,
    initialization && 'savingsOpeningBalance' in initialization
      ? initialization.savingsOpeningBalance
      : 0
  )

  const currentMonth = getLocalFinanceDate().slice(0, 7)
  const savedThisMonth = useMemo(
    () =>
      savingsTransactions
        .filter((t) => t.date.startsWith(currentMonth))
        .reduce((sum, t) => sum + t.amount, 0),
    [savingsTransactions, currentMonth]
  )

  const resetForm = () => {
    setTitle('')
    setAmount('')
    setDate(getLocalFinanceDate())
    setCategory('')
    setEditingId(null)
    setEditingType('income')
  }

  const runAndReload = async (
    action: () => Promise<unknown>,
    successMessage: string
  ): Promise<boolean> => {
    if (!vaultKey || !hasLoadedRef.current || actionInFlightRef.current) return false
    const capturedKey = vaultKey
    actionInFlightRef.current = true
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      if (!mountedRef.current || vaultKeyRef.current !== capturedKey) return false
      await refreshVaultState()
      await reload({ silent: true })
      if (!mountedRef.current || vaultKeyRef.current !== capturedKey) return false
      setNotice(successMessage)
      return true
    } catch (err) {
      if (mountedRef.current && vaultKeyRef.current === capturedKey) {
        setError(
          err instanceof Error
            ? err.message
            : 'Không thể lưu thay đổi Ví tiết kiệm.'
        )
      }
      return false
    } finally {
      actionInFlightRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const activateSavings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const opening = initialSavings.trim() ? Number(initialSavings) : 0
    if (!Number.isSafeInteger(opening) || opening < 0) {
      setError('Nhập số dư tiết kiệm nguyên VND lớn hơn hoặc bằng 0.')
      return
    }
    const ok = await runAndReload(async () => {
      await initializeFinanceWallet({
        vaultKey,
        repository,
        livingOpeningBalance: 0,
      })
      if (opening > 0) {
        await createWalletTransaction({
          vaultKey,
          repository,
          input: {
            type: 'income',
            destinationWallet: 'savings',
            title: 'Số dư tiết kiệm ban đầu',
            amount: opening,
            date: getLocalFinanceDate(),
            category: 'Khởi tạo',
          },
        })
      }
    }, 'Đã khởi tạo Ví tiết kiệm thành công.')
    if (ok) setInitialSavings('')
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey || actionInFlightRef.current) return
    const numericAmount = Number(amount)
    const ok = await runAndReload(
      async () => {
        if (editingId) {
          const input =
            editingType === 'transfer'
              ? {
                  type: 'transfer' as const,
                  title,
                  amount: numericAmount,
                  date,
                  category: category.trim() || 'Tiết kiệm',
                }
              : {
                  type: 'income' as const,
                  destinationWallet: 'savings' as const,
                  title,
                  amount: numericAmount,
                  date,
                  category: category.trim() || 'Tiết kiệm',
                }
          await updateWalletTransaction({
            vaultKey,
            repository,
            id: editingId,
            input,
          })
        } else {
          await createWalletTransaction({
            vaultKey,
            repository,
            input: {
              type: 'income',
              destinationWallet: 'savings',
              title,
              amount: numericAmount,
              date,
              category: category.trim() || 'Tiết kiệm',
            },
          })
        }
      },
      editingId
        ? 'Đã cập nhật khoản tiết kiệm và tính lại số dư.'
        : 'Đã ghi nhận khoản gửi vào Ví tiết kiệm.'
    )
    if (ok) resetForm()
  }

  const edit = (transaction: FinanceWalletTransaction) => {
    setEditingId(transaction.id)
    setEditingType(transaction.type === 'transfer' ? 'transfer' : 'income')
    setTitle(transaction.title)
    setAmount(String(transaction.amount))
    setDate(transaction.date)
    setCategory(transaction.category)
    setError(null)
    setNotice(null)
    focusAndScrollField('finance-title')
  }

  const remove = async (transaction: FinanceWalletTransaction) => {
    await runAndReload(
      () =>
        deleteWalletTransaction({
          vaultKey,
          repository,
          id: transaction.id,
        }),
      'Đã xóa khoản tiết kiệm và cập nhật lại số dư.'
    )
    setDeleteId(null)
    if (editingId === transaction.id) resetForm()
  }

  return (
    <section className="finance-redesign" aria-labelledby="finance-heading">
      <header className="finance-hero">
        <div className="finance-hero-copy">
          <span className="finance-eyebrow">TBE · TÍCH LŨY CÁ NHÂN</span>
          <h2 id="finance-heading">Ví tiết kiệm</h2>
          <p>Theo dõi gọn gàng toàn bộ khoản tích lũy của bạn, mã hóa riêng tư trên thiết bị.</p>
        </div>
      </header>

      {loading && !hasLoadedOnce ? (
        <section className="finance-setup-card" aria-busy="true">
          <p className="brand-subtitle" aria-live="polite">
            Đang tải dữ liệu Ví tiết kiệm…
          </p>
        </section>
      ) : !initialization ? (
        <section className="finance-setup-card" aria-labelledby="finance-setup-title">
          <span className="finance-setup-mark" aria-hidden="true">
            ◇
          </span>
          <h3 id="finance-setup-title">Bắt đầu Ví tiết kiệm</h3>
          <p>
            Nhập số tiền tiết kiệm bạn đang có (hoặc để 0₫ nếu bắt đầu từ hôm nay).
          </p>
          <form
            onSubmit={(event) => void activateSavings(event)}
            className="finance-entry-form"
          >
            <label className="form-field">
              <span className="form-label">Số dư tiết kiệm hiện có (₫)</span>
              <input
                className="form-input"
                type="number"
                min="0"
                max="1000000000000"
                step="1"
                placeholder="VD: 5000000"
                value={initialSavings}
                onChange={(event) => setInitialSavings(event.target.value)}
                inputMode="numeric"
                disabled={saving}
              />
            </label>
            <button
              className="finance-primary-action"
              type="submit"
              disabled={saving}
            >
              {saving ? 'Đang khởi tạo…' : 'Mở Ví tiết kiệm'}
            </button>
          </form>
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
        </section>
      ) : (
        <>
          <article
            className="finance-wallet-card finance-wallet-savings finance-savings-hero-card lucian-glow-card"
            onPointerMove={(event: PointerEvent<HTMLElement>) => {
              const rect = event.currentTarget.getBoundingClientRect()
              if (rect.width <= 0 || rect.height <= 0) return
              event.currentTarget.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`)
              event.currentTarget.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`)
              event.currentTarget.style.setProperty('--glow-o', '1')
            }}
            onPointerLeave={(event: PointerEvent<HTMLElement>) => {
              event.currentTarget.style.setProperty('--glow-o', '0')
            }}
          >
            <div className="finance-wallet-top">
              <span className="finance-wallet-symbol" aria-hidden="true">
                ◇
              </span>
              <span className="finance-wallet-tag">TỔNG TÍCH LŨY</span>
            </div>
            <p>Ví tiết kiệm</p>
            <strong className="finance-wallet-balance">
              <RollingDigits value={formatMoney(savingsBalance)} />
            </strong>
            <div className="finance-savings-submetrics">
              <span>
                Tháng này: <strong>+{formatMoney(savedThisMonth)}</strong>
              </span>
              <span>
                Số lần gửi: <strong>{savingsTransactions.length} khoản</strong>
              </span>
            </div>
          </article>

          <section
            className="finance-entry-card"
            aria-labelledby="finance-entry-title"
          >
            <div className="finance-section-heading">
              <div>
                <span className="finance-eyebrow">GỬI TIẾT KIỆM</span>
                <h3 id="finance-entry-title">
                  {editingId ? 'Sửa khoản tiết kiệm' : 'Thêm khoản gửi tiết kiệm'}
                </h3>
              </div>
            </div>

            <form
              className="finance-entry-form"
              onSubmit={(event) => void submit(event)}
            >
              {editingId && (
                <div className="edit-mode-banner" role="status">
                  <span>Đang sửa: {title || 'khoản tiết kiệm'}</span>
                </div>
              )}
              <label className="form-field">
                <span className="form-label">Tên khoản gửi</span>
                <input
                  id="finance-title"
                  className="form-input"
                  required
                  maxLength={120}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Ví dụ: Gửi tiết kiệm lương tháng 12"
                  disabled={saving}
                />
              </label>
              <div className="finance-form-grid">
                <label className="form-field">
                  <span className="form-label">Số tiền (VND)</span>
                  <input
                    className="form-input"
                    type="number"
                    min="1"
                    max="1000000000000"
                    step="1"
                    required
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    inputMode="numeric"
                    disabled={saving}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Ngày gửi</span>
                  <input
                    className="form-input"
                    type="date"
                    required
                    min={
                      initialization && 'effectiveDate' in initialization
                        ? initialization.effectiveDate
                        : undefined
                    }
                    max={getLocalFinanceDate()}
                    value={date}
                    onChange={(event) => setDate(event.target.value)}
                    disabled={saving}
                  />
                </label>
              </div>
              <label className="form-field">
                <span className="form-label">Nguồn / Mục đích (tùy chọn)</span>
                <input
                  className="form-input"
                  maxLength={60}
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  placeholder="Ví dụ: Lương, Thưởng, Quỹ dự phòng"
                  disabled={saving}
                />
              </label>
              <div className="selftest-button-row">
                <button
                  className="finance-primary-action"
                  type="submit"
                  disabled={saving}
                >
                  {saving
                    ? 'Đang lưu…'
                    : editingId
                      ? 'Lưu thay đổi'
                      : '+ Gửi vào Ví tiết kiệm'}
                </button>
                {editingId && (
                  <button
                    className="theme-toggle-btn"
                    type="button"
                    onClick={resetForm}
                    disabled={saving}
                  >
                    Hủy sửa
                  </button>
                )}
              </div>
            </form>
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
          </section>

          <section
            className="finance-history-section"
            aria-labelledby="finance-history-heading"
          >
            <div className="finance-section-heading">
              <div>
                <span className="finance-eyebrow">SỔ TÍCH LŨY</span>
                <h3 id="finance-history-heading">Lịch sử gửi tiết kiệm</h3>
              </div>
              <span className="phase-tag">
                {savingsTransactions.length} khoản
              </span>
            </div>

            {savingsTransactions.length === 0 ? (
              <p className="finance-empty">
                Chưa có khoản gửi tiết kiệm nào. Hãy thêm khoản đầu tiên ở trên.
              </p>
            ) : (
              <ul className="finance-transaction-list">
                {savingsTransactions.map((transaction) => (
                  <li key={transaction.id} className="finance-transaction">
                    <div className="finance-transaction-heading">
                      <div>
                        <span className="finance-transaction-kind finance-savings-text">
                          Gửi tiết kiệm
                        </span>
                        <strong>{transaction.title}</strong>
                        <span className="module-item-desc">
                          {transaction.category} · {formatDate(transaction.date)}
                        </span>
                      </div>
                      <strong className="finance-income">
                        +{formatMoney(transaction.amount)}
                      </strong>
                    </div>
                    <div className="selftest-button-row">
                      <button
                        type="button"
                        className="theme-toggle-btn"
                        onClick={() => edit(transaction)}
                        disabled={saving}
                      >
                        Sửa
                      </button>
                      <button
                        type="button"
                        className="journal-danger-outline-btn"
                        onClick={() =>
                          setDeleteId(
                            deleteId === transaction.id ? null : transaction.id
                          )
                        }
                        disabled={saving}
                      >
                        Xóa
                      </button>
                    </div>
                    {deleteId === transaction.id && (
                      <div
                        className="journal-delete-confirm"
                        role="alertdialog"
                        aria-label="Xác nhận xóa khoản tiết kiệm"
                      >
                        <span className="module-item-desc">
                          Xóa khoản tiết kiệm này và tính lại tổng số dư?
                        </span>
                        <div className="selftest-button-row">
                          <button
                            type="button"
                            className="journal-danger-btn"
                            onClick={() => void remove(transaction)}
                            disabled={saving}
                          >
                            Xóa khoản này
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
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <p className="finance-privacy-note">
        Dữ liệu Ví tiết kiệm được mã hóa cục bộ và riêng tư trên thiết bị này.
      </p>
    </section>
  )
}

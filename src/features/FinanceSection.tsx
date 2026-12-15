import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useVault } from '../app/vaultContextInstance'
import type {
  FinanceRecord,
  FinanceTransaction,
  FinanceWalletDestination,
  FinanceWalletTransaction,
  FinanceWeekRecord,
} from '../types/models'
import { focusAndScrollField } from '../utils/focusField'
import {
  calculateSavingsWalletBalance,
  createWalletTransaction,
  deleteFinanceTransaction,
  deleteWalletTransaction,
  getFinanceWeekId,
  getLocalFinanceDate,
  initializeFinanceWallet,
  listFinanceRecords,
  reconcileFinanceWeeks,
  resolveIncomeDestinationWallet,
  updateFinanceTransaction,
  updateWalletTransaction,
} from './financeService'

type EntryType = FinanceWalletTransaction['type']
type EditableTransaction = FinanceTransaction | FinanceWalletTransaction

function isLegacy(record: FinanceRecord): record is FinanceTransaction {
  return !('financeModelVersion' in record)
}

function isWalletTransaction(record: FinanceRecord): record is FinanceWalletTransaction {
  return 'financeModelVersion' in record && record.type !== 'wallet_initialization' && record.type !== 'weekly_period'
}

function isWeek(record: FinanceRecord): record is FinanceWeekRecord {
  return 'financeModelVersion' in record && record.type === 'weekly_period'
}

function formatMoney(amount: number): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(amount)
}

function formatSignedMoney(amount: number, sign: '+' | '−'): string {
  return amount === 0 ? formatMoney(amount) : `${sign}${formatMoney(amount)}`
}

function formatDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(year, month - 1, day))
}

function formatWeekRange(weekId: string): string {
  const [year, month, day] = weekId.split('-').map(Number)
  const monday = new Date(year, month - 1, day)
  const sunday = new Date(year, month - 1, day + 6)
  const format = (date: Date) => new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'short' }).format(date)
  return `${format(monday)} – ${format(sunday)}`
}

function transactionLabel(transaction: FinanceWalletTransaction): string {
  if (transaction.type === 'income') {
    return resolveIncomeDestinationWallet(transaction) === 'savings'
      ? 'Thu nhập · Ví tiết kiệm'
      : 'Thu nhập · Ví sinh hoạt'
  }
  if (transaction.type === 'expense') return 'Chi tiêu'
  return 'Chuyển sang Tiết kiệm'
}

export function FinanceSection() {
  const { vaultKey, vaultMeta, repository, refreshVaultState } = useVault()
  const [records, setRecords] = useState<FinanceRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [initialBalance, setInitialBalance] = useState('')
  const [type, setType] = useState<EntryType>('expense')
  const [destinationWallet, setDestinationWallet] = useState<FinanceWalletDestination>('living')
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(getLocalFinanceDate())
  const [category, setCategory] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingLegacy, setEditingLegacy] = useState(false)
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

  const reload = useCallback(async (options?: { silent?: boolean }) => {
    if (!vaultKey) return
    if (!options?.silent) setLoading(true)
    setError(null)
    try {
      let next = await listFinanceRecords({ vaultKey, repository })
      if (!mountedRef.current || vaultKeyRef.current !== vaultKey) return
      if (next.some((record) => 'financeModelVersion' in record && record.type === 'wallet_initialization')) {
        await reconcileFinanceWeeks({ vaultKey, repository })
        next = await listFinanceRecords({ vaultKey, repository })
      }
      if (!mountedRef.current || vaultKeyRef.current !== vaultKey) return
      hasLoadedRef.current = true
      setHasLoadedOnce(true)
      setRecords(next)
    } catch (err) {
      if (mountedRef.current && vaultKeyRef.current === vaultKey) {
        setError(err instanceof Error ? err.message : 'Không thể tải số liệu tài chính.')
      }
    } finally {
      if (mountedRef.current && vaultKeyRef.current === vaultKey) {
        setLoading(false)
      }
    }
  }, [repository, vaultKey])

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload({ silent: hasLoadedRef.current }) }, 0)
    return () => window.clearTimeout(timer)
  }, [reload, vaultMeta?.activeGeneration, vaultMeta?.currentRevision])

  const initialization = records.find((record) => 'financeModelVersion' in record && record.type === 'wallet_initialization')
  const walletTransactions = useMemo(() => records.filter(isWalletTransaction), [records])
  const legacyTransactions = useMemo(() => records.filter(isLegacy).sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt)), [records])
  const weeks = useMemo(() => records.filter(isWeek).sort((a, b) => b.weekId.localeCompare(a.weekId)), [records])
  const currentWeekId = initialization ? getFinanceWeekId(getLocalFinanceDate()) : ''
  const currentWeek = weeks.find((week) => week.weekId === currentWeekId)
  const livingBalance = currentWeek?.closingLivingBalance ?? (initialization && 'livingOpeningBalance' in initialization ? initialization.livingOpeningBalance : 0)
  const savingsBalance = calculateSavingsWalletBalance(
    walletTransactions,
    initialization && 'savingsOpeningBalance' in initialization ? initialization.savingsOpeningBalance : 0,
  )

  const resetForm = () => {
    setType('expense'); setDestinationWallet('living'); setTitle(''); setAmount(''); setDate(getLocalFinanceDate()); setCategory('')
    setEditingId(null); setEditingLegacy(false)
  }

  const runAndReload = async (action: () => Promise<unknown>, successMessage: string): Promise<boolean> => {
    if (!vaultKey || !hasLoadedRef.current || actionInFlightRef.current) return false
    const capturedKey = vaultKey
    actionInFlightRef.current = true
    setSaving(true); setError(null); setNotice(null)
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
        setError(err instanceof Error ? err.message : 'Không thể lưu thay đổi tài chính.')
      }
      return false
    } finally {
      actionInFlightRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const activate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const ok = await runAndReload(() => initializeFinanceWallet({ vaultKey, repository, livingOpeningBalance: Number(initialBalance) }), 'Đã khởi tạo Ví sinh hoạt. Lịch sử tháng cũ vẫn được giữ riêng.')
    if (ok) setInitialBalance('')
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!vaultKey || actionInFlightRef.current) return
    const numericAmount = Number(amount)
    const ok = await runAndReload(async () => {
      if (editingId && editingLegacy) {
        if (type === 'transfer') throw new Error('Giao dịch tháng cũ chỉ hỗ trợ thu hoặc chi.')
        await updateFinanceTransaction({ vaultKey, repository, id: editingId, input: { type, title, amount: numericAmount, date, category } })
      } else {
        const input = type === 'income'
          ? { type, title, amount: numericAmount, date, category, destinationWallet }
          : { type, title, amount: numericAmount, date, category }
        if (editingId) {
          await updateWalletTransaction({ vaultKey, repository, id: editingId, input })
        } else {
          await createWalletTransaction({ vaultKey, repository, input })
        }
      }
    }, editingId ? 'Đã cập nhật giao dịch và tính lại các tuần liên quan.' : 'Đã thêm giao dịch và cập nhật số dư ví.')
    if (ok) resetForm()
  }

  const edit = (transaction: EditableTransaction) => {
    setEditingId(transaction.id)
    setEditingLegacy(!('financeModelVersion' in transaction))
    setType(transaction.type)
    setDestinationWallet(!isLegacy(transaction) && transaction.type === 'income' ? resolveIncomeDestinationWallet(transaction) : 'living')
    setTitle(transaction.title)
    setAmount(String(transaction.amount))
    setDate(transaction.date)
    setCategory(transaction.category)
    setError(null); setNotice(null)
    focusAndScrollField('finance-title')
  }

  const remove = async (transaction: EditableTransaction) => {
    await runAndReload(() => isLegacy(transaction)
      ? deleteFinanceTransaction({ vaultKey, repository, id: transaction.id })
      : deleteWalletTransaction({ vaultKey, repository, id: transaction.id }), 'Đã xóa giao dịch và tính lại số dư các tuần liên quan.')
    setDeleteId(null)
    if (editingId === transaction.id) resetForm()
  }

  const weekTransactions = (weekId: string) => walletTransactions
    .filter((transaction) => transaction.weekId === weekId)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))

  return (
    <section className="finance-redesign" aria-labelledby="finance-heading">
      <header className="finance-hero">
        <div className="finance-hero-copy">
          <span className="finance-eyebrow">MYLIFE · QUẢN LÝ TÀI CHÍNH</span>
          <h2 id="finance-heading">Tài chính cá nhân</h2>
          <p>Hai chiếc ví riêng biệt, theo nhịp tuần của bạn.</p>
        </div>
        {initialization && 'effectiveDate' in initialization && (
          <div className="finance-week-chip"><span>Tuần hiện tại</span><strong>{formatWeekRange(currentWeekId)}</strong><small>Thứ Hai – Chủ nhật</small></div>
        )}
      </header>

      {loading && !hasLoadedOnce ? (
        <section className="finance-setup-card" aria-busy="true">
          <p className="brand-subtitle" aria-live="polite">Đang tải dữ liệu tài chính…</p>
        </section>
      ) : !initialization ? (
        <section className="finance-setup-card" aria-labelledby="finance-setup-title">
          <span className="finance-setup-mark" aria-hidden="true">✦</span>
          <h3 id="finance-setup-title">Bắt đầu Ví sinh hoạt</h3>
          <p>Nhập số tiền thực tế đang có để mở đầu mô hình mới. Giao dịch tháng cũ vẫn được giữ nguyên trong lịch sử và không cộng lại vào ví.</p>
          <form onSubmit={(event) => void activate(event)} className="finance-entry-form">
            <label className="form-field"><span className="form-label">Số dư Ví sinh hoạt hiện tại (₫)</span><input className="form-input" type="number" min="0" max="1000000000000" step="1" required value={initialBalance} onChange={(event) => setInitialBalance(event.target.value)} inputMode="numeric" disabled={saving} /></label>
            <button className="finance-primary-action" type="submit" disabled={saving}>{saving ? 'Đang khởi tạo…' : 'Khởi tạo hai ví'}</button>
          </form>
          {error && <div className="vault-error-banner" role="alert">{error}</div>}
          {notice && <div className="vault-info-banner" role="status">{notice}</div>}
          <p className="finance-setup-footnote">Ví Tiết kiệm bắt đầu từ 0₫. Tiền chỉ chuyển sang đó khi bạn chủ động thực hiện.</p>
        </section>
      ) : (
        <>
          <div className="finance-wallet-grid">
            <article className="finance-wallet-card finance-wallet-living">
              <div className="finance-wallet-top"><span className="finance-wallet-symbol" aria-hidden="true">◈</span><span className="finance-wallet-tag">ĐANG SỬ DỤNG</span></div>
              <p>Ví sinh hoạt</p><strong className="finance-wallet-balance">{formatMoney(livingBalance)}</strong>
              <small>Số dư sẽ được mang sang tuần kế tiếp.</small>
            </article>
            <article className="finance-wallet-card finance-wallet-savings">
              <div className="finance-wallet-top"><span className="finance-wallet-symbol" aria-hidden="true">◇</span><span className="finance-wallet-tag">TÍCH LŨY</span></div>
              <p>Ví tiết kiệm</p><strong className="finance-wallet-balance">{formatMoney(savingsBalance)}</strong>
              <small>Tăng khi nhận thu nhập hoặc chuyển vào.</small>
            </article>
          </div>

          {currentWeek && (
            <section className="finance-week-summary" aria-label="Tổng kết tuần hiện tại">
              <div className="finance-week-summary-heading"><div><span className="finance-eyebrow">TỔNG QUAN TUẦN</span><h3>{formatWeekRange(currentWeek.weekId)}</h3></div><span className="finance-open-status">{currentWeek.isClosed ? 'Đã chốt' : 'Đang diễn ra'}</span></div>
              <div className="finance-week-metrics">
                <div><span>Đầu tuần</span><strong>{formatMoney(currentWeek.openingLivingBalance)}</strong></div>
                <div><span>Thu sinh hoạt</span><strong className="finance-income">{formatSignedMoney(currentWeek.incomeTotal, '+')}</strong></div>
                <div><span>Chi</span><strong className="finance-expense">{formatSignedMoney(currentWeek.expenseTotal, '−')}</strong></div>
                <div><span>Chuyển tiết kiệm</span><strong className="finance-savings-text">{formatSignedMoney(currentWeek.transferTotal, '−')}</strong></div>
              </div>
            </section>
          )}

          <section className="finance-entry-card" aria-labelledby="finance-entry-title">
            <div className="finance-section-heading"><div><span className="finance-eyebrow">GHI NHẬN GIAO DỊCH</span><h3 id="finance-entry-title">{editingId ? 'Sửa giao dịch' : 'Thêm giao dịch'}</h3></div></div>
            <div className="finance-action-switch" role="group" aria-label="Loại giao dịch">
              {(['expense', 'income', 'transfer'] as const).map((item) => <button key={item} type="button" className={`finance-action-choice${type === item ? ` finance-action-${item}-selected` : ''}`} aria-pressed={type === item} onClick={() => { setType(item); if (item !== 'income') setDestinationWallet('living') }} disabled={saving || (editingLegacy && item === 'transfer')}>
                <span aria-hidden="true">{item === 'expense' ? '−' : item === 'income' ? '+' : '↗'}</span>{item === 'expense' ? 'Chi tiêu' : item === 'income' ? 'Thu nhập' : 'Chuyển ví'}
              </button>)}
            </div>
            {type === 'transfer' && <p className="finance-transfer-hint">Chuyển từ Ví sinh hoạt sang Ví tiết kiệm. Giao dịch này không tính vào thu hoặc chi.</p>}
            <form className="finance-entry-form" onSubmit={(event) => void submit(event)}>
              {editingId && (
                <div className="edit-mode-banner" role="status">
                  <span>Đang sửa: {title || 'giao dịch'}</span>
                </div>
              )}
              {type === 'income' && !editingLegacy && (
                <div className="finance-wallet-target-group">
                  <span className="form-label">Nhận vào ví</span>
                  <div className="finance-wallet-target-switch" role="group" aria-label="Ví nhận thu nhập">
                    <button
                      type="button"
                      className={`finance-wallet-target-choice${destinationWallet === 'living' ? ' finance-wallet-target-living-selected' : ''}`}
                      aria-pressed={destinationWallet === 'living'}
                      onClick={() => setDestinationWallet('living')}
                      disabled={saving}
                    >
                      <span aria-hidden="true">◈</span>
                      <span>Ví sinh hoạt</span>
                    </button>
                    <button
                      type="button"
                      className={`finance-wallet-target-choice${destinationWallet === 'savings' ? ' finance-wallet-target-savings-selected' : ''}`}
                      aria-pressed={destinationWallet === 'savings'}
                      onClick={() => setDestinationWallet('savings')}
                      disabled={saving}
                    >
                      <span aria-hidden="true">◇</span>
                      <span>Ví tiết kiệm</span>
                    </button>
                  </div>
                </div>
              )}
              <label className="form-field"><span className="form-label">Tên giao dịch</span><input id="finance-title" className="form-input" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={type === 'income' ? (destinationWallet === 'savings' ? 'Ví dụ: Thưởng gửi Tiết kiệm' : 'Ví dụ: Tiền sinh hoạt tuần') : type === 'transfer' ? 'Ví dụ: Chuyển tiết kiệm' : 'Ví dụ: Ăn trưa'} disabled={saving} /></label>
              <div className="finance-form-grid">
                <label className="form-field"><span className="form-label">Số tiền (VND nguyên)</span><input className="form-input" type="number" min="1" max="1000000000000" step="1" required value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="numeric" disabled={saving} /></label>
                <label className="form-field"><span className="form-label">Ngày</span><input className="form-input" type="date" required min={initialization && 'effectiveDate' in initialization ? initialization.effectiveDate : undefined} max={getLocalFinanceDate()} value={date} onChange={(event) => setDate(event.target.value)} disabled={saving} /></label>
              </div>
              <label className="form-field"><span className="form-label">Danh mục</span><input className="form-input" required maxLength={60} value={category} onChange={(event) => setCategory(event.target.value)} placeholder={type === 'income' ? (destinationWallet === 'savings' ? 'Ví dụ: Thưởng / Tiết kiệm' : 'Ví dụ: Tiền sinh hoạt') : type === 'transfer' ? 'Ví dụ: Tiết kiệm' : 'Ví dụ: Ăn uống'} disabled={saving} /></label>
              <div className="selftest-button-row"><button className="finance-primary-action" type="submit" disabled={saving}>{saving ? 'Đang lưu…' : editingId ? 'Lưu và tính lại số dư' : type === 'transfer' ? 'Chuyển sang Tiết kiệm' : type === 'income' ? (destinationWallet === 'savings' ? 'Thêm thu vào Ví tiết kiệm' : 'Thêm thu vào Ví sinh hoạt') : 'Thêm khoản chi'}</button>{editingId && <button className="theme-toggle-btn" type="button" onClick={resetForm} disabled={saving}>Hủy sửa</button>}</div>
            </form>
            {error && <div className="vault-error-banner" role="alert">{error}</div>}
            {notice && <div className="vault-info-banner" role="status">{notice}</div>}
          </section>

          <section className="finance-history-section" aria-labelledby="finance-history-heading">
            <div className="finance-section-heading"><div><span className="finance-eyebrow">SỔ TAY TÀI CHÍNH</span><h3 id="finance-history-heading">Lịch sử theo tuần</h3></div><span className="phase-tag">{weeks.length} tuần</span></div>
            {loading ? <p className="brand-subtitle" aria-live="polite">Đang tải dữ liệu tài chính…</p> : weeks.length === 0 ? <p className="finance-empty">Chưa có kỳ tuần nào.</p> : <div className="finance-week-list">
              {weeks.map((week) => <details key={week.id} className="finance-week-details" open={week.weekId === currentWeekId}>
                <summary><span><strong>{formatWeekRange(week.weekId)}</strong><small>{week.isClosed ? 'Tuần đã chốt' : 'Tuần hiện tại'}</small></span><span><small>Số dư cuối tuần</small><strong>{formatMoney(week.closingLivingBalance)}</strong></span></summary>
                <div className="finance-week-detail-body"><div className="finance-week-detail-totals"><span>Đầu tuần <strong>{formatMoney(week.openingLivingBalance)}</strong></span><span className="finance-income">Thu sinh hoạt <strong>{formatMoney(week.incomeTotal)}</strong></span><span className="finance-expense">Chi <strong>{formatMoney(week.expenseTotal)}</strong></span><span className="finance-savings-text">Chuyển <strong>{formatMoney(week.transferTotal)}</strong></span></div>
                  {weekTransactions(week.weekId).length === 0 ? <p className="finance-empty">Không có giao dịch trong tuần này.</p> : <ul className="finance-transaction-list">{weekTransactions(week.weekId).map((transaction) => <li key={transaction.id} className="finance-transaction">
                    <div className="finance-transaction-heading"><div><span className={`finance-transaction-kind${transaction.type === 'income' && resolveIncomeDestinationWallet(transaction) === 'savings' ? ' finance-savings-text' : ''}`}>{transactionLabel(transaction)}</span><strong>{transaction.title}</strong><span className="module-item-desc">{transaction.category} · {formatDate(transaction.date)}</span></div><strong className={transaction.type === 'income' ? 'finance-income' : transaction.type === 'expense' ? 'finance-expense' : 'finance-savings-text'}>{formatSignedMoney(transaction.amount, transaction.type === 'income' ? '+' : '−')}</strong></div>
                    <div className="selftest-button-row"><button type="button" className="theme-toggle-btn" onClick={() => edit(transaction)} disabled={saving}>Sửa</button><button type="button" className="journal-danger-outline-btn" onClick={() => setDeleteId(deleteId === transaction.id ? null : transaction.id)} disabled={saving}>Xóa</button></div>
                    {deleteId === transaction.id && <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa giao dịch"><span className="module-item-desc">Xóa giao dịch này? Các tuần liên quan sẽ được tính lại.</span><div className="selftest-button-row"><button type="button" className="journal-danger-btn" onClick={() => void remove(transaction)} disabled={saving}>Xóa giao dịch</button><button type="button" className="theme-toggle-btn" onClick={() => setDeleteId(null)} disabled={saving}>Giữ lại</button></div></div>}
                  </li>)}</ul>}
                </div>
              </details>)}
            </div>}
          </section>
        </>
      )}

      <section className="finance-legacy-section" aria-labelledby="finance-legacy-heading">
        <details>
          <summary id="finance-legacy-heading"><span><strong>Lịch sử thu chi tháng cũ</strong><small>Được giữ riêng, không cộng vào số dư hai ví</small></span><span className="phase-tag">{legacyTransactions.length} giao dịch</span></summary>
          {legacyTransactions.length === 0 ? <p className="finance-empty">Chưa có giao dịch tháng cũ.</p> : <ul className="finance-transaction-list">{legacyTransactions.map((transaction) => <li key={transaction.id} className="finance-transaction">
            <div className="finance-transaction-heading"><div><span className="finance-transaction-kind">{transaction.type === 'income' ? 'Thu nhập · lịch sử cũ' : 'Chi tiêu · lịch sử cũ'}</span><strong>{transaction.title}</strong><span className="module-item-desc">{transaction.category} · {formatDate(transaction.date)}</span></div><strong className={transaction.type === 'income' ? 'finance-income' : 'finance-expense'}>{formatSignedMoney(transaction.amount, transaction.type === 'income' ? '+' : '−')}</strong></div>
            <div className="selftest-button-row"><button type="button" className="theme-toggle-btn" onClick={() => edit(transaction)} disabled={saving}>Sửa</button><button type="button" className="journal-danger-outline-btn" onClick={() => setDeleteId(deleteId === transaction.id ? null : transaction.id)} disabled={saving}>Xóa</button></div>
            {deleteId === transaction.id && <div className="journal-delete-confirm" role="alertdialog" aria-label="Xác nhận xóa giao dịch lịch sử"><span className="module-item-desc">Xóa bản ghi lịch sử này?</span><div className="selftest-button-row"><button type="button" className="journal-danger-btn" onClick={() => void remove(transaction)} disabled={saving}>Xóa giao dịch</button><button type="button" className="theme-toggle-btn" onClick={() => setDeleteId(null)} disabled={saving}>Giữ lại</button></div></div>}
          </li>)}</ul>}
        </details>
      </section>

      <p className="finance-privacy-note">Dữ liệu Tài chính được lưu cục bộ và riêng tư trên thiết bị này.</p>
    </section>
  )
}

/**
 * MyLife – Personal OS | DEV Self-Tests Panel (M0.2 – M0.6)
 *
 * Extracted from App.tsx into Settings > Hệ thống > Tự kiểm thử (DEV only).
 */

import { useState } from 'react'
import { runJournalSelfTest } from '../journal/journalSelfTest'
import { runBackupSelfTest } from '../../services/backup/backupSelfTest'
import {
  runCryptoSelfTest,
  type SelfTestSuiteReport,
} from '../../services/encryption/cryptoSelfTest'
import { runVaultLockSelfTest } from '../../services/encryption/vaultLockSelfTest'
import { runStorageSelfTest } from '../../services/storage/storageSelfTest'
import { runFinanceSelfTest } from '../../services/finance/financeSelfTest'
import { runGoogleCalendarSelfTest } from '../../services/googleCalendarSelfTest'

type SuiteId = 'journal' | 'backup' | 'lock' | 'storage' | 'crypto' | 'finance' | 'calendar'

interface SuiteConfig {
  id: SuiteId
  code: string
  title: string
  buttonLabel: string
  runningLabel: string
  primary?: boolean
  showDetails?: boolean
  run: () => Promise<SelfTestSuiteReport>
}

const SELF_TEST_SUITES: SuiteConfig[] = [
  {
    id: 'journal',
    code: 'M0.6',
    title: 'M0.6 (Journal)',
    buttonLabel: 'Chạy tự kiểm thử M0.6 (Journal)',
    runningLabel: 'Đang chạy M0.6...',
    primary: true,
    showDetails: true,
    run: runJournalSelfTest,
  },
  {
    id: 'backup',
    code: 'M0.5',
    title: 'M0.5 (Backup)',
    buttonLabel: 'Kiểm thử M0.5 (Backup)',
    runningLabel: 'Đang chạy M0.5...',
    run: runBackupSelfTest,
  },
  {
    id: 'lock',
    code: 'M0.4',
    title: 'M0.4 (Lock)',
    buttonLabel: 'Kiểm thử M0.4 (Lock)',
    runningLabel: 'Đang chạy M0.4...',
    run: runVaultLockSelfTest,
  },
  {
    id: 'storage',
    code: 'M0.3',
    title: 'M0.3 (Storage)',
    buttonLabel: 'Kiểm thử M0.3 (Storage)',
    runningLabel: 'Đang chạy M0.3...',
    run: runStorageSelfTest,
  },
  {
    id: 'crypto',
    code: 'M0.2',
    title: 'M0.2 (Crypto)',
    buttonLabel: 'Kiểm thử M0.2 (Crypto)',
    runningLabel: 'Đang chạy M0.2...',
    run: runCryptoSelfTest,
  },  {
    id: 'finance',
    code: 'P3',
    title: 'Phase 3 (Finance)',
    buttonLabel: 'Kiểm thử Finance',
    runningLabel: 'Đang chạy Finance...',
    showDetails: true,
    run: runFinanceSelfTest,
  },
  {
    id: 'calendar',
    code: 'P3.1',
    title: 'Google Calendar session',
    buttonLabel: 'Kiểm thử Google Calendar (mock)',
    runningLabel: 'Đang chạy mock Calendar...',
    showDetails: true,
    run: runGoogleCalendarSelfTest,
  },
]

export function DevSelfTestsSection() {
  const [runningId, setRunningId] = useState<SuiteId | null>(null)
  const [reports, setReports] = useState<Partial<Record<SuiteId, SelfTestSuiteReport>>>({})
  const [errors, setErrors] = useState<Partial<Record<SuiteId, string>>>({})

  const handleRunSuite = async (suite: SuiteConfig) => {
    setRunningId(suite.id)
    setErrors((prev) => ({ ...prev, [suite.id]: undefined }))
    try {
      const report = await suite.run()
      setReports((prev) => ({ ...prev, [suite.id]: report }))
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : `Đã xảy ra lỗi khi chạy bộ tự kiểm thử ${suite.code}.`
      setErrors((prev) => ({ ...prev, [suite.id]: message }))
    } finally {
      setRunningId(null)
    }
  }

  return (
    <section className="surface-card" aria-labelledby="dev-selftest-heading">
      <div className="card-header">
        <h2 id="dev-selftest-heading" className="card-title">
          Bộ Tự Kiểm Thử M0.2 – M0.6 (DB tạm an toàn)
        </h2>
        <span className="phase-tag">Chỉ bật ở DEV</span>
      </div>
      <p className="card-description">
        Chạy kiểm thử độc lập trên RAM và DB tạm có tên ngẫu nhiên; xóa DB tạm
        không bị chặn trước khi báo đạt và không chạm vào{' '}
        <code>mylife_db</code> thật.
      </p>

      <div className="selftest-button-row">
        {SELF_TEST_SUITES.map((suite) => {
          const isRunning = runningId === suite.id
          return (
            <button
              key={suite.id}
              type="button"
              className={suite.primary ? 'selftest-action-btn' : 'theme-toggle-btn'}
              onClick={() => void handleRunSuite(suite)}
              disabled={runningId !== null}
            >
              {isRunning ? suite.runningLabel : suite.buttonLabel}
            </button>
          )
        })}
      </div>

      {SELF_TEST_SUITES.map((suite) => {
        const testError = errors[suite.id]
        const report = reports[suite.id]
        return (
          <div key={suite.id}>
            {testError && (
              <div className="selftest-summary-bar" role="alert">
                <span>
                  Lỗi {suite.code}: {testError}
                </span>
                <span className="status-pill-fail">THẤT BẠI</span>
              </div>
            )}

            {report && (
              <>
                <div className="selftest-summary-bar" role="status">
                  <span>
                    Kết quả {suite.title}: {report.passedCount}/
                    {report.totalCount} phép kiểm tra ({report.durationMs} ms)
                  </span>
                  <span className={report.allPassed ? 'status-pill' : 'status-pill-fail'}>
                    {report.allPassed
                      ? `ĐẠT ${report.passedCount}/${report.totalCount}`
                      : 'CÓ LỖI'}
                  </span>
                </div>

                {suite.showDetails && (
                  <ul className="module-grid">
                    {report.results.map((item) => (
                      <li key={item.id} className="module-item">
                        <div className="module-item-info">
                          <span className="module-item-name">{item.name}</span>
                          <span className="module-item-desc">{item.detail}</span>
                        </div>
                        <span className={item.passed ? 'status-pill' : 'status-pill-fail'}>
                          {item.passed ? 'ĐẠT' : 'THẤT BẠI'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}



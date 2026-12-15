/**
 * MyLife – Personal OS | Settings Master-Detail Navigation (Phase 2)
 */

import { useState } from 'react'
import { useVault } from '../../app/VaultContext'
import { AnalyticsSection } from '../AnalyticsSection'
import { FinanceSection } from '../FinanceSection'
import { GoalSection } from '../GoalSection'
import { HabitSection } from '../HabitSection'
import { JournalSection } from '../journal/JournalSection'
import { StudyNotesSection } from '../StudyNotesSection'
import { TaskSection } from '../TaskSection'
import { BackupRestoreSection } from './BackupRestoreSection'
import { DevSelfTestsSection } from './DevSelfTestsSection'
import { ProfileSection } from './ProfileSection'
import { PwaStatusSection } from './PwaStatusSection'
import {
  ACCENT_OPTIONS,
  type AccentChoice,
  type SettingsModuleId,
  type ThemeChoice,
} from './settingsConstants'
import { VaultPassphraseSection } from './VaultPassphraseSection'

export interface SettingsSectionProps {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
  activeModule?: SettingsModuleId | null
  onActiveModuleChange?: (id: SettingsModuleId | null) => void
}

interface SettingsItem {
  id: SettingsModuleId
  label: string
  description: string
  devOnly?: boolean
}

interface SettingsGroup {
  id: string
  label: string
  items: SettingsItem[]
}

const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    id: 'personal',
    label: 'Cá nhân',
    items: [
      { id: 'profile', label: 'Hồ sơ cá nhân', description: 'Tên hiển thị và ảnh đại diện' },
      { id: 'appearance', label: 'Giao diện & Màu sắc', description: 'Chế độ sáng/tối và màu nhấn' },
    ],
  },
  {
    id: 'data',
    label: 'Dữ liệu & Modules',
    items: [
      { id: 'tasks', label: 'Công việc', description: 'Quản lý danh sách công việc' },
      { id: 'goals', label: 'Mục tiêu', description: 'Mục tiêu và mốc tiến độ' },
      { id: 'habits', label: 'Thói quen', description: 'Theo dõi thói quen hàng ngày' },
      { id: 'finance', label: 'Tài chính', description: 'Ghi lại thu chi cá nhân' },
      { id: 'journal', label: 'Nhật ký', description: 'Ghi chép riêng tư được mã hóa' },
      { id: 'study-notes', label: 'Ghi chú học tập', description: 'Lưu ghi chú theo môn học' },
      { id: 'calendar', label: 'Google Calendar', description: 'Kết nối và quản lý lịch' },
    ],
  },
  {
    id: 'analytics',
    label: 'Phân tích',
    items: [
      { id: 'analytics', label: 'Phân tích cá nhân', description: 'Tổng hợp dữ liệu theo tháng' },
    ],
  },
  {
    id: 'system',
    label: 'Hệ thống',
    items: [
      { id: 'vault-passphrase', label: 'Bảo mật Vault', description: 'Đổi mật khẩu Vault' },
      { id: 'backup-restore', label: 'Sao lưu & Khôi phục', description: 'Xuất và nhập dữ liệu' },
      { id: 'pwa-status', label: 'Trạng thái ứng dụng', description: 'Trạng thái PWA và cập nhật' },
      {
        id: 'dev-selftests',
        label: 'Tự kiểm thử (DEV)',
        description: 'Chạy bộ self-test M0.2–M0.6',
        devOnly: true,
      },
    ],
  },
]

function getModuleLabel(id: SettingsModuleId): string {
  for (const group of SETTINGS_GROUPS) {
    for (const item of group.items) {
      if (item.id === id) return item.label
    }
  }
  return id
}

const isDev = import.meta.env.DEV

// ── Appearance Panel ─────────────────────────────────────────────────────────
function AppearancePanel({
  theme,
  setTheme,
  accent,
  setAccent,
}: {
  theme: ThemeChoice
  setTheme: (t: ThemeChoice) => void
  accent: AccentChoice
  setAccent: (a: AccentChoice) => void
}) {
  return (
    <section className="surface-card" aria-labelledby="appearance-heading">
      <div className="card-header">
        <h2 id="appearance-heading" className="card-title">
          Giao diện &amp; Màu sắc
        </h2>
      </div>
      <p className="card-description">
        Chọn chế độ sáng/tối và màu nhấn chủ đạo. Thay đổi có hiệu lực ngay lập tức.
      </p>

      {/* Theme toggle */}
      <div className="appearance-row">
        <span className="form-label">Chế độ hiển thị</span>
        <button
          type="button"
          className="theme-toggle-btn"
          onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          aria-label={
            theme === 'light'
              ? 'Chuyển sang giao diện tối'
              : 'Chuyển sang giao diện sáng'
          }
        >
          <span aria-hidden="true">{theme === 'light' ? '🌙' : '☀️'}</span>
          <span>{theme === 'light' ? 'Chuyển sang Tối' : 'Chuyển sang Sáng'}</span>
        </button>
      </div>

      {/* Accent colour */}
      <div className="token-control-group">
        <span className="token-label" id="settings-accent-label">
          Màu nhấn chủ đạo:
        </span>
        <div
          className="accent-button-row"
          role="group"
          aria-labelledby="settings-accent-label"
        >
          {ACCENT_OPTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="accent-chip"
              aria-pressed={accent === item.id}
              onClick={() => setAccent(item.id)}
            >
              <span
                className="accent-dot"
                style={{ backgroundColor: item.swatch }}
                aria-hidden="true"
              />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

export function SettingsSection({
  theme,
  setTheme,
  accent,
  setAccent,
  activeModule: controlledModule,
  onActiveModuleChange,
}: SettingsSectionProps) {
  const { autoLockPolicy } = useVault()
  const [uncontrolledModule, setUncontrolledModule] =
    useState<SettingsModuleId | null>(null)
  const activeModule =
    controlledModule !== undefined ? controlledModule : uncontrolledModule

  const setModule = (next: SettingsModuleId | null) => {
    if (controlledModule === undefined) {
      setUncontrolledModule(next)
    }
    onActiveModuleChange?.(next)
  }

  const renderModuleContent = (id: SettingsModuleId) => {
    switch (id) {
      case 'profile':
        return <ProfileSection />
      case 'appearance':
        return (
          <AppearancePanel
            theme={theme}
            setTheme={setTheme}
            accent={accent}
            setAccent={setAccent}
          />
        )
      case 'tasks':
        return <TaskSection />
      case 'goals':
        return <GoalSection />
      case 'habits':
        return <HabitSection />
      case 'finance':
        return <FinanceSection />
      case 'journal':
        return <JournalSection />
      case 'study-notes':
        return <StudyNotesSection />
      case 'analytics':
        return <AnalyticsSection />
      case 'vault-passphrase':
        return (
          <>
            <div className="vault-info-banner">
              Chế độ tự khóa hiện tại: sau{' '}
              <strong>{autoLockPolicy.idleLockMinutes} phút</strong> không tương
              tác; <strong>không tự khóa</strong> khi chuyển sang nền.
            </div>
            <VaultPassphraseSection />
          </>
        )
      case 'backup-restore':
        return <BackupRestoreSection />
      case 'pwa-status':
        return <PwaStatusSection />
      case 'dev-selftests':
        return isDev ? <DevSelfTestsSection /> : null
      case 'calendar':
        return null
    }
  }

  if (activeModule !== null) {
    return (
      <div className="settings-module-view">
        <div className="settings-module-header">
          <button
            type="button"
            className="settings-back-btn"
            onClick={() => setModule(null)}
            aria-label="Quay về danh sách cài đặt"
          >
            ← Cài đặt
          </button>
          <span className="settings-module-title">
            {getModuleLabel(activeModule)}
          </span>
        </div>
        {/* GoogleCalendarSection mounts persistently in App.tsx shell to preserve RAM OAuth state */}
        {activeModule !== 'calendar' && (
          <div className="settings-module-content">
            {renderModuleContent(activeModule)}
          </div>
        )}
      </div>
    )
  }

  return (
    <nav className="settings-list" aria-label="Danh mục cài đặt">
      {SETTINGS_GROUPS.map((group) => {
        const visibleItems = group.items.filter(
          (item) => !item.devOnly || isDev,
        )
        if (visibleItems.length === 0) return null
        return (
          <section
            key={group.id}
            className="settings-group"
            aria-labelledby={`settings-group-${group.id}-heading`}
          >
            <h2
              id={`settings-group-${group.id}-heading`}
              className="settings-group-label"
            >
              {group.label}
            </h2>
            <ul className="settings-item-list">
              {visibleItems.map((item) => (
                <li key={item.id} className="settings-item">
                  <button
                    type="button"
                    className="settings-item-btn"
                    onClick={() => setModule(item.id)}
                  >
                    <div className="settings-item-info">
                      <span className="settings-item-label">{item.label}</span>
                      <span className="settings-item-desc">{item.description}</span>
                    </div>
                    <span className="settings-item-chevron" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </nav>
  )
}

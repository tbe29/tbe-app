import { useCallback, useEffect, useRef, useState } from 'react'
import { useVault } from '../../app/vaultContextInstance'
import { TacticianTierGem } from '../../components/TftVisualIcons'
import {
  getTacticianTier,
  type TacticianTierId,
} from '../../components/tacticianTier'
import type {
  CharacterAccentFrame,
  CharacterAvatarConfig,
  CharacterAvatarStyle,
  CharacterEquippedCosmetics,
  EvaluatedSkillTreeNode,
  RPGStateProjection,
  SkillDomainId,
} from '../../domain/quest'
import { rebuildRpgProfileFromLedger } from '../quest/questExecutionService'
import {
  loadRpgProjection,
  redeemRewardUnlockRecord,
  updateCharacterProfileRecord,
  updateRewardUnlockTitleRecord,
} from '../quest/rpgProfileService'

const AVATAR_STYLE_OPTIONS: Array<{
  id: CharacterAvatarStyle
  glyph: string
  label: string
}> = [
  { id: 'arcane_crest', glyph: '✦', label: 'Ấn Ký Tinh Tú' },
  { id: 'minimal_sigil', glyph: '◆', label: 'Ký Hiệu Tối Giản' },
  { id: 'study_owl', glyph: '🦉', label: 'Cú Tri Thức' },
  { id: 'strategy_rook', glyph: '♜', label: 'Quân Xe Chiến Thuật' },
  { id: 'life_sprout', glyph: '🌱', label: 'Mầm Cân Bằng' },
]

const ACCENT_FRAME_OPTIONS: Array<{
  id: CharacterAccentFrame
  label: string
}> = [
  { id: 'navy_gold', label: 'Vàng Hoàng Kim' },
  { id: 'cyan_astral', label: 'Lam Ngọc Tĩnh' },
  { id: 'violet_rune', label: 'Tím Cổ Điển' },
]

const SKILL_BRANCH_ORDER: readonly SkillDomainId[] = ['study', 'tft', 'life']

const DIFFICULTY_LABELS: Record<string, string> = {
  easy: 'Dễ',
  normal: 'Vừa',
  hard: 'Khó',
  epic: 'Sử thi',
}

function getAvatarGlyph(style: CharacterAvatarStyle): string {
  return AVATAR_STYLE_OPTIONS.find((item) => item.id === style)?.glyph ?? '✦'
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '—'
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(ts))
}

function buildLockedReasons(
  node: EvaluatedSkillTreeNode,
  nodeNameById: ReadonlyMap<string, string>
): string[] {
  const reasons: string[] = []
  if (!node.prerequisitesMet) {
    const prereqLabels = node.prerequisites.map((id) => nodeNameById.get(id) ?? id)
    reasons.push(`Cần mở trước: ${prereqLabels.join(', ')}`)
  }
  const c = node.unlockConditions
  const p = node.progressSummary
  if (p.skillLevel < c.minSkillLevel) {
    reasons.push(`Cần Skill Lv.${c.minSkillLevel} (hiện Lv.${p.skillLevel})`)
  }
  if (p.completedQuests < c.minCompletedQuests) {
    reasons.push(`Cần ${c.minCompletedQuests} Quest (hiện ${p.completedQuests})`)
  }
  if (c.minTotalMinutes !== undefined && p.totalMinutes < c.minTotalMinutes) {
    reasons.push(`Cần ${c.minTotalMinutes} phút tích lũy (hiện ${p.totalMinutes})`)
  }
  if (c.minUniqueTitles !== undefined && p.uniqueTitles < c.minUniqueTitles) {
    reasons.push(`Cần ${c.minUniqueTitles} chủ đề khác nhau (hiện ${p.uniqueTitles})`)
  }
  if (c.minDistinctGoals !== undefined && p.distinctGoals < c.minDistinctGoals) {
    reasons.push(`Cần gắn ${c.minDistinctGoals} mục tiêu khác nhau (hiện ${p.distinctGoals})`)
  }
  if (c.minDifficultyCount) {
    reasons.push(
      `Cần ${c.minDifficultyCount.count} Quest độ khó ${
        DIFFICULTY_LABELS[c.minDifficultyCount.difficulty] ?? c.minDifficultyCount.difficulty
      } trở lên`
    )
  }
  return reasons
}

export function RpgDashboardSection() {
  const { status, vaultKey, vaultMeta } = useVault()
  const sessionKey = `${status}:${vaultMeta?.activeGeneration ?? 0}:${vaultKey ? 'keyed' : 'empty'}`

  if (status !== 'unlocked' || !vaultKey) {
    return (
      <section className="surface-card" aria-label="Hồ sơ RPG & Kỹ năng">
        <p className="card-description">
          Vault đang khóa. Mở khóa Vault để xem và cập nhật hồ sơ RPG cá nhân.
        </p>
      </section>
    )
  }

  return <RpgDashboardContent key={sessionKey} />
}

function RpgDashboardContent() {
  const { repository, status, vaultKey, vaultMeta, refreshVaultState } = useVault()
  const [projection, setProjection] = useState<RPGStateProjection | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [selectedBranch, setSelectedBranch] = useState<'all' | SkillDomainId>('all')

  // Character editor modal state
  const [isEditorOpen, setIsEditorOpen] = useState(false)
  const [draftDisplayName, setDraftDisplayName] = useState('')
  const [draftAvatarConfig, setDraftAvatarConfig] = useState<CharacterAvatarConfig>({
    style: 'arcane_crest',
    accentFrame: 'navy_gold',
  })
  const [draftCosmetics, setDraftCosmetics] = useState<CharacterEquippedCosmetics>({})

  // Reward interaction state
  const [editingTicketId, setEditingTicketId] = useState<string | null>(null)
  const [draftRewardTitle, setDraftRewardTitle] = useState('')
  const [redeemingTicketId, setRedeemingTicketId] = useState<string | null>(null)
  const [draftRedeemNote, setDraftRedeemNote] = useState('')

  const mountedRef = useRef(true)
  const vaultRef = useRef({ vaultKey, status, activeGeneration: vaultMeta?.activeGeneration })
  const sessionEpochRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)
  const actionInFlightRef = useRef(false)

  useEffect(() => {
    vaultRef.current = { vaultKey, status, activeGeneration: vaultMeta?.activeGeneration }
  }, [vaultKey, status, vaultMeta?.activeGeneration])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      sessionEpochRef.current += 1
      abortControllerRef.current?.abort()
    }
  }, [])

  const reloadProjection = useCallback(async () => {
    if (!vaultKey || status !== 'unlocked') {
      return
    }
    const capturedEpoch = sessionEpochRef.current
    try {
      const next = await loadRpgProjection({ vaultKey, repository })
      if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) return
      setProjection(next)
      setError(null)
    } catch (err) {
      if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) return
      setError(
        err instanceof Error
          ? err.message
          : 'Không thể tải dữ liệu hồ sơ RPG từ Vault.'
      )
    } finally {
      if (mountedRef.current && sessionEpochRef.current === capturedEpoch) {
        setIsLoading(false)
      }
    }
  }, [repository, status, vaultKey])

  useEffect(() => {
    let cancelled = false
    if (!vaultKey || status !== 'unlocked') return
    void loadRpgProjection({ vaultKey, repository })
      .then((next) => {
        if (!cancelled && mountedRef.current) {
          setProjection(next)
          setError(null)
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : 'Không thể tải dữ liệu hồ sơ RPG từ Vault.'
          )
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) {
          setIsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [repository, status, vaultKey, vaultMeta?.currentRevision])

  useEffect(() => {
    if (!isEditorOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsEditorOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isEditorOpen])

  const runVaultMutation = async (
    actionKey: string,
    fn: (args: {
      activeKey: CryptoKey
      expectedGeneration: number
      abortSignal: AbortSignal
      assertSessionActiveBeforeCommit: () => boolean
    }) => Promise<void>
  ) => {
    if (status !== 'unlocked' || !vaultKey) {
      setError('Vault đang khóa. Vui lòng mở khóa trước khi cập nhật.')
      return
    }
    if (isLoading || actionInFlightRef.current || busyAction !== null) return
    const capturedGeneration = vaultMeta?.activeGeneration
    if (typeof capturedGeneration !== 'number') {
      setError('Không xác định được thế hệ Vault hiện hành.')
      return
    }

    actionInFlightRef.current = true
    setBusyAction(actionKey)
    setError(null)
    setNotice(null)

    const capturedEpoch = sessionEpochRef.current
    const controller = new AbortController()
    abortControllerRef.current = controller

    try {
      await fn({
        activeKey: vaultKey,
        expectedGeneration: capturedGeneration,
        abortSignal: controller.signal,
        assertSessionActiveBeforeCommit: () =>
          mountedRef.current &&
          sessionEpochRef.current === capturedEpoch &&
          vaultRef.current.status === 'unlocked' &&
          vaultRef.current.vaultKey === vaultKey &&
          vaultRef.current.activeGeneration === capturedGeneration,
      })
      if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) return
      await reloadProjection()
      await refreshVaultState()
    } catch (err) {
      if (!mountedRef.current || sessionEpochRef.current !== capturedEpoch) return
      setError(err instanceof Error ? err.message : 'Thao tác RPG thất bại.')
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      actionInFlightRef.current = false
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const openCharacterEditor = () => {
    if (!projection || projection.consistency.requiresExplicitConfirmation) return
    setDraftDisplayName(projection.character.displayName)
    setDraftAvatarConfig(projection.character.avatarConfig)
    setDraftCosmetics({
      ...(projection.character.equippedTitle
        ? { titleRewardId: projection.character.equippedTitle.rewardId }
        : {}),
      ...(projection.character.equippedBadge
        ? { badgeRewardId: projection.character.equippedBadge.rewardId }
        : {}),
      ...(projection.character.equippedFrame
        ? { frameRewardId: projection.character.equippedFrame.rewardId }
        : {}),
      ...(projection.character.equippedTheme
        ? { themeRewardId: projection.character.equippedTheme.rewardId }
        : {}),
    })
    setIsEditorOpen(true)
    setError(null)
    setNotice(null)
  }

  const handleSaveCharacter = async (event: React.FormEvent) => {
    event.preventDefault()
    await runVaultMutation('save_character', async (ctx) => {
      await updateCharacterProfileRecord({
        vaultKey: ctx.activeKey,
        repository,
        expectedGeneration: ctx.expectedGeneration,
        displayName: draftDisplayName,
        avatarConfig: draftAvatarConfig,
        equippedCosmetics: draftCosmetics,
        abortSignal: ctx.abortSignal,
        assertSessionActiveBeforeCommit: ctx.assertSessionActiveBeforeCommit,
      })
      setIsEditorOpen(false)
      setNotice('Đã lưu tùy chỉnh nhân vật vào Vault.')
    })
  }

  const handleRebuildRpg = async (allowOverwriteInvalid: boolean) => {
    await runVaultMutation('rebuild_rpg', async (ctx) => {
      await rebuildRpgProfileFromLedger({
        vaultKey: ctx.activeKey,
        repository,
        expectedGeneration: ctx.expectedGeneration,
        allowOverwriteInvalidProfile: allowOverwriteInvalid,
        abortSignal: ctx.abortSignal,
        assertSessionActiveBeforeCommit: ctx.assertSessionActiveBeforeCommit,
      })
      setNotice('Đã đồng bộ lại hồ sơ RPG từ XP Ledger.')
    })
  }

  const handleConfirmRedeem = async (ticketId: string) => {
    await runVaultMutation(`redeem:${ticketId}`, async (ctx) => {
      const res = await redeemRewardUnlockRecord({
        vaultKey: ctx.activeKey,
        repository,
        ticketId,
        expectedGeneration: ctx.expectedGeneration,
        selfConfirmedNote: draftRedeemNote.trim() || undefined,
        abortSignal: ctx.abortSignal,
        assertSessionActiveBeforeCommit: ctx.assertSessionActiveBeforeCommit,
      })
      setRedeemingTicketId(null)
      setDraftRedeemNote('')
      setNotice(
        res.alreadyRedeemed
          ? 'Phần thưởng này đã được ghi nhận trước đó.'
          : `Đã đánh dấu tự thưởng: "${res.rewardUnlock.title}".`
      )
    })
  }

  const handleSaveRewardTitle = async (ticketId: string) => {
    await runVaultMutation(`rename:${ticketId}`, async (ctx) => {
      const res = await updateRewardUnlockTitleRecord({
        vaultKey: ctx.activeKey,
        repository,
        ticketId,
        title: draftRewardTitle,
        expectedGeneration: ctx.expectedGeneration,
        abortSignal: ctx.abortSignal,
        assertSessionActiveBeforeCommit: ctx.assertSessionActiveBeforeCommit,
      })
      setEditingTicketId(null)
      setDraftRewardTitle('')
      setNotice(`Đã cập nhật tên phần thưởng: "${res.rewardUnlock.title}".`)
    })
  }

  if (status !== 'unlocked' || !vaultKey) {
    return (
      <section className="surface-card" aria-label="Hồ sơ RPG & Kỹ năng">
        <p className="card-description">
          Vault đang khóa. Mở khóa Vault để xem và cập nhật hồ sơ RPG cá nhân.
        </p>
      </section>
    )
  }

  if (isLoading && !projection) {
    return (
      <section className="surface-card" aria-busy="true" aria-label="Đang tải hồ sơ RPG">
        <p className="brand-subtitle" aria-live="polite">
          Đang tải hồ sơ RPG từ Vault…
        </p>
      </section>
    )
  }

  if (!projection) {
    return (
      <section className="surface-card" aria-label="Lỗi tải hồ sơ RPG">
        {error && (
          <div className="vault-error-banner" role="alert">
            {error}
          </div>
        )}
        <button
          type="button"
          className="action-btn-secondary"
          onClick={() => void reloadProjection()}
        >
          Thử tải lại
        </button>
      </section>
    )
  }

  const { character, overall, skills, skillTree, achievements, rewards, consistency } =
    projection
  const nodeNameById = new Map(skillTree.nodes.map((n) => [n.nodeId, n.name]))
  const mutationsBlocked = consistency.requiresExplicitConfirmation
  const isBusy = isLoading || busyAction !== null

  const unlockedTitles = rewards.catalogRewards.filter(
    (r) => r.unlocked && r.category === 'character_title'
  )
  const unlockedBadges = rewards.catalogRewards.filter(
    (r) => r.unlocked && r.category === 'cosmetic_badge'
  )
  const unlockedFrames = rewards.catalogRewards.filter(
    (r) => r.unlocked && r.category === 'profile_decoration'
  )
  const unlockedThemes = rewards.catalogRewards.filter(
    (r) => r.unlocked && r.category === 'visual_theme'
  )

  const visibleBranches =
    selectedBranch === 'all' ? SKILL_BRANCH_ORDER : [selectedBranch]

  return (
    <div className="rpg-dashboard" data-rpg-frame={character.avatarConfig.accentFrame}>
      {/* Consistency Alerts */}
      {consistency.status === 'PROFILE_INVALID' && (
        <div className="vault-error-banner rpg-consistency-box" role="alert">
          <p>{consistency.reason}</p>
          <button
            type="button"
            className="rpg-danger-action-btn"
            disabled={isBusy}
            onClick={() => void handleRebuildRpg(true)}
          >
            {busyAction === 'rebuild_rpg'
              ? 'Đang khôi phục…'
              : 'Khôi phục RPG Profile từ XP Ledger'}
          </button>
        </div>
      )}

      {(consistency.status === 'ORPHAN_COMPLETED_QUEST' ||
        consistency.status === 'INVALID_LEDGER_DATA') && (
        <div className="vault-error-banner rpg-consistency-box" role="alert">
          <p>{consistency.reason}</p>
        </div>
      )}

      {(consistency.status === 'PROFILE_MISSING' ||
        consistency.status === 'PROFILE_STALE_OR_MISMATCHED') && (
        <div className="edit-mode-banner rpg-consistency-box" role="status">
          <span>{consistency.reason}</span>
          <button
            type="button"
            className="rpg-secondary-btn"
            disabled={isBusy}
            onClick={() => void handleRebuildRpg(false)}
          >
            {busyAction === 'rebuild_rpg' ? 'Đang đồng bộ…' : 'Đồng bộ lại từ XP Ledger'}
          </button>
        </div>
      )}

      {error && (
        <div className="vault-error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="vault-info-banner" role="status" aria-live="polite">
          {notice}
        </div>
      )}

      {/* 1. CHARACTER DASHBOARD (Dark Navy / Purple + Gold) */}
      <section
        className={`rpg-character-hero rpg-frame-${character.avatarConfig.accentFrame}`}
        aria-labelledby="rpg-character-heading"
      >
        <div className="rpg-hero-top">
          <div className="rpg-avatar-cluster">
            <div
              className="rpg-avatar-medallion"
              aria-label={`Biểu tượng nhân vật: ${character.avatarConfig.style}`}
            >
              {character.avatarConfig.style === 'arcane_crest' &&
              character.fallbackPersonalAvatarDataUrl ? (
                <img
                  src={character.fallbackPersonalAvatarDataUrl}
                  alt={character.displayName}
                  className="rpg-avatar-img"
                />
              ) : (
                <span aria-hidden="true">
                  {getAvatarGlyph(character.avatarConfig.style)}
                </span>
              )}
            </div>
            <div className="rpg-character-meta">
              <span className="rpg-eyebrow">NHÂN VẬT PERSONAL RPG</span>
              <h2 id="rpg-character-heading" className="rpg-character-name">
                {character.displayName}
              </h2>
              <div className="rpg-equipped-strip">
                {character.equippedTitle ? (
                  <span className="rpg-gold-pill">{character.equippedTitle.name}</span>
                ) : (
                  <span className="rpg-subtle-pill">Chưa gắn danh hiệu</span>
                )}
                {character.equippedBadge && (
                  <span className="rpg-cyan-pill">{character.equippedBadge.name}</span>
                )}
                {character.equippedFrame && (
                  <span className="rpg-subtle-pill">{character.equippedFrame.name}</span>
                )}
                {character.equippedTheme && (
                  <span className="rpg-subtle-pill">{character.equippedTheme.name}</span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="rpg-hero-edit-btn"
            disabled={isBusy || mutationsBlocked}
            onClick={openCharacterEditor}
          >
            Tùy chỉnh
          </button>
        </div>

        <div className="rpg-level-panel">
          <div className="rpg-level-row">
            <div>
              <strong className="rpg-level-number">Cấp {overall.overallLevel}</strong>
              <span className="rpg-total-xp">{overall.totalXp} XP tích lũy</span>
            </div>
            <span className="rpg-level-next">
              Còn {overall.remainingXpToNextLevel} XP lên Cấp {overall.overallLevel + 1}
            </span>
          </div>

          <div
            className="rpg-progress-track"
            role="progressbar"
            aria-label="Tiến độ cấp độ tổng thể"
            aria-valuemin={0}
            aria-valuemax={overall.nextLevelXpRequired}
            aria-valuenow={overall.currentLevelXp}
          >
            <div
              className="rpg-progress-fill-gold"
              style={{ width: `${overall.progressPercent}%` }}
            />
          </div>

          <div className="rpg-overall-metrics">
            <span>
              Tiến độ cấp: <strong>{overall.currentLevelXp}/{overall.nextLevelXpRequired} XP</strong> ({overall.progressPercent}%)
            </span>
            <span>
              Hôm nay: <strong>{overall.dailyXpRemainingToday}/{overall.dailyXpCap} XP</strong> còn lại
            </span>
            <span>
              Quest xác minh: <strong>{projection.completedQuestCount}</strong>
            </span>
          </div>

          <div className="rpg-tactician-ladder" aria-label="Thang bậc Linh Thú TFT">
            {(
              [
                { id: 'standard', label: 'Standard', min: 'Lv.1+' },
                { id: 'legendary', label: 'Legendary', min: 'Lv.5+' },
                { id: 'mythic', label: 'Mythic', min: 'Lv.10+' },
                { id: 'prestige', label: 'Prestige', min: 'Lv.20+' },
              ] as Array<{ id: TacticianTierId; label: string; min: string }>
            ).map((step) => {
              const currentTier = getTacticianTier(overall.overallLevel).id
              const isCurrent = currentTier === step.id
              return (
                <div
                  key={step.id}
                  className={
                    isCurrent
                      ? 'rpg-ladder-step rpg-ladder-step-active'
                      : 'rpg-ladder-step'
                  }
                >
                  <TacticianTierGem tier={step.id} size={22} />
                  <strong>{step.label}</strong>
                  <span>{step.min}</span>
                </div>
              )
            })}
          </div>
        </div>

        {projection.completedQuestCount === 0 && (
          <p className="rpg-empty-hint">
            Hoàn thành Quest đầu tiên tại mục <strong>Đề xuất Quest</strong> để bắt đầu tích lũy XP và mở nhánh kỹ năng.
          </p>
        )}
      </section>

      {/* 2. SKILL DASHBOARD (3 Domains — Cyan highlights) */}
      <section className="surface-card" aria-labelledby="rpg-skills-heading">
        <div className="card-header">
          <h3 id="rpg-skills-heading" className="card-title">
            Kỹ năng &amp; Lĩnh vực
          </h3>
          <span className="phase-tag">3 lĩnh vực</span>
        </div>

        <div className="rpg-skill-grid">
          {SKILL_BRANCH_ORDER.map((domain) => {
            const sk = skills[domain]
            const branch = skillTree.branches[domain]
            return (
              <article key={domain} className="rpg-skill-card">
                <div className="rpg-skill-head">
                  <div>
                    <h4 className="rpg-skill-title">{sk.displayName}</h4>
                    <p className="rpg-skill-desc">{sk.description}</p>
                  </div>
                  <div className="rpg-skill-badge-col">
                    <span className="rpg-skill-level-badge">Lv.{sk.level}</span>
                    <small className="rpg-skill-total">{sk.totalXp} XP</small>
                  </div>
                </div>

                <div
                  className="rpg-progress-track"
                  role="progressbar"
                  aria-label={`Tiến độ kỹ năng ${sk.displayName}`}
                  aria-valuemin={0}
                  aria-valuemax={sk.nextLevelXpRequired}
                  aria-valuenow={sk.currentLevelXp}
                >
                  <div
                    className="rpg-progress-fill-cyan"
                    style={{ width: `${sk.progressPercent}%` }}
                  />
                </div>

                <div className="rpg-skill-foot">
                  <span>
                    {sk.currentLevelXp}/{sk.nextLevelXpRequired} XP ({sk.progressPercent}%)
                  </span>
                  <span>
                    {sk.questsCompleted} Quest · {branch.unlockedCount}/{branch.totalCount} nút kỹ năng
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* 3. SKILL TREE UI (Option B DAG — Read-Only Deterministic Unlocks) */}
      <section className="surface-card" aria-labelledby="rpg-skilltree-heading">
        <div className="card-header">
          <h3 id="rpg-skilltree-heading" className="card-title">
            Cây kỹ năng ({skillTree.totalUnlockedCount}/{skillTree.totalNodeCount})
          </h3>
          <span className="phase-tag">Tự động theo XP Ledger</span>
        </div>
        <p className="card-description">
          Nút mở khóa tự động khi đạt tiên quyết và điều kiện từ Quest đã xác minh; AI không thể tự mở khóa.
        </p>

        <div className="rpg-branch-tabs" role="tablist" aria-label="Lọc nhánh kỹ năng">
          <button
            type="button"
            role="tab"
            aria-selected={selectedBranch === 'all'}
            className="rpg-branch-tab"
            onClick={() => setSelectedBranch('all')}
          >
            Tất cả
          </button>
          {SKILL_BRANCH_ORDER.map((domain) => (
            <button
              key={domain}
              type="button"
              role="tab"
              aria-selected={selectedBranch === domain}
              className="rpg-branch-tab"
              onClick={() => setSelectedBranch(domain)}
            >
              {domain.toUpperCase()} ({skillTree.branches[domain].unlockedCount}/
              {skillTree.branches[domain].totalCount})
            </button>
          ))}
        </div>

        <div className="rpg-tree-branches">
          {visibleBranches.map((domain) => {
            const branch = skillTree.branches[domain]
            return (
              <div key={domain} className="rpg-tree-branch">
                <div className="rpg-tree-branch-head">
                  <strong>{skills[domain].displayName}</strong>
                  <span className="rpg-tree-count">
                    {branch.unlockedCount}/{branch.totalCount} đã mở
                  </span>
                </div>

                <ul className="rpg-tree-node-list">
                  {branch.nodes.map((node) => {
                    const nodeState = node.unlocked
                      ? 'unlocked'
                      : node.prerequisitesMet
                        ? 'available'
                        : 'locked'
                    const stateLabel =
                      nodeState === 'unlocked'
                        ? 'Đã mở khóa'
                        : nodeState === 'available'
                          ? 'Có thể tiến tới'
                          : 'Đang khóa'
                    const lockReasons = node.unlocked
                      ? []
                      : buildLockedReasons(node, nodeNameById)

                    return (
                      <li
                        key={node.nodeId}
                        className={`rpg-tree-node rpg-node-${nodeState}`}
                        data-node-state={nodeState}
                      >
                        <div className="rpg-tree-node-top">
                          <div>
                            <span className="rpg-node-tier">Bậc {node.tier}</span>
                            <strong className="rpg-node-name">{node.name}</strong>
                          </div>
                          <span className={`rpg-node-state-pill rpg-state-${nodeState}`}>
                            {stateLabel}
                          </span>
                        </div>
                        <p className="rpg-node-desc">{node.description}</p>
                        {node.prerequisites.length > 0 && (
                          <p className="rpg-node-prereq">
                            Tiên quyết:{' '}
                            {node.prerequisites.map((id) => nodeNameById.get(id) ?? id).join(' + ')}
                          </p>
                        )}
                        {lockReasons.length > 0 && (
                          <p className="rpg-node-lock-reason">
                            Lý do chưa mở: {lockReasons.join(' · ')}
                          </p>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
        </div>
      </section>

      {/* 4. ACHIEVEMENTS (Unlocked vs Locked) */}
      <section className="surface-card" aria-labelledby="rpg-ach-heading">
        <div className="card-header">
          <h3 id="rpg-ach-heading" className="card-title">
            Thành tích ({achievements.unlockedCount}/{achievements.totalCount})
          </h3>
          <span className="phase-tag">Xác minh Ledger</span>
        </div>

        <div className="rpg-subblock">
          <h4 className="rpg-subblock-title">Đã mở khóa ({achievements.unlockedCount})</h4>
          {achievements.items.filter((a) => a.unlocked).length === 0 ? (
            <p className="rpg-muted-note">Chưa có thành tích nào được mở khóa.</p>
          ) : (
            <ul className="rpg-list">
              {achievements.items
                .filter((a) => a.unlocked)
                .map((ach) => (
                  <li key={ach.achievementId} className="rpg-item-card rpg-item-unlocked">
                    <div className="rpg-item-head">
                      <strong>{ach.title}</strong>
                      <span className="status-pill">Đã mở · {formatShortDate(ach.unlockedAt)}</span>
                    </div>
                    <p className="rpg-item-desc">{ach.description}</p>
                  </li>
                ))}
            </ul>
          )}
        </div>

        <div className="rpg-subblock">
          <h4 className="rpg-subblock-title">
            Chưa mở khóa ({achievements.totalCount - achievements.unlockedCount})
          </h4>
          {achievements.items.filter((a) => !a.unlocked).length === 0 ? (
            <p className="rpg-muted-note">Bạn đã mở khóa toàn bộ thành tích hiện tại.</p>
          ) : (
            <ul className="rpg-list">
              {achievements.items
                .filter((a) => !a.unlocked)
                .map((ach) => (
                  <li key={ach.achievementId} className="rpg-item-card rpg-item-locked">
                    <div className="rpg-item-head">
                      <strong>{ach.title}</strong>
                      <span className="phase-tag">Chưa đạt</span>
                    </div>
                    <p className="rpg-item-desc">{ach.description}</p>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </section>

      {/* 5. REWARDS & COSMETICS (Available, Redeemed, Equipped Cosmetics) */}
      <section className="surface-card" aria-labelledby="rpg-rewards-heading">
        <div className="card-header">
          <h3 id="rpg-rewards-heading" className="card-title">
            Phần thưởng &amp; Trang bị
          </h3>
          <span className="phase-tag">Phi tài chính</span>
        </div>
        <p className="card-description">
          Phần thưởng hoàn toàn là tự thưởng cá nhân và trang trí hồ sơ, không gắn tiền tệ hay mua bán.
        </p>

        {/* Available Reward Tickets */}
        <div className="rpg-subblock">
          <h4 className="rpg-subblock-title">
            Phần thưởng khả dụng ({rewards.availableTickets.length})
          </h4>
          {rewards.availableTickets.length === 0 ? (
            <p className="rpg-muted-note">Chưa có phiếu tự thưởng đang chờ nhận.</p>
          ) : (
            <ul className="rpg-list">
              {rewards.availableTickets.map((ticket) => {
                const isEditing = editingTicketId === ticket.ticketId
                const isRedeeming = redeemingTicketId === ticket.ticketId
                return (
                  <li key={ticket.ticketId} className="rpg-item-card rpg-item-available">
                    <div className="rpg-item-head">
                      <strong>{ticket.title}</strong>
                      <span className="rpg-gold-pill">Khả dụng</span>
                    </div>
                    <p className="rpg-item-desc">
                      Mở khóa ngày {formatShortDate(ticket.unlockedAt)}
                    </p>

                    {isEditing ? (
                      <div className="rpg-inline-form">
                        <label className="form-label" htmlFor={`reward-title-${ticket.ticketId}`}>
                          Tên tự thưởng
                        </label>
                        <input
                          id={`reward-title-${ticket.ticketId}`}
                          type="text"
                          className="form-input"
                          value={draftRewardTitle}
                          maxLength={100}
                          onChange={(e) => setDraftRewardTitle(e.target.value)}
                          placeholder="Ví dụ: Uống trà sữa cuối tuần"
                        />
                        <div className="rpg-inline-actions">
                          <button
                            type="button"
                            className="rpg-primary-btn"
                            disabled={isBusy || mutationsBlocked || !draftRewardTitle.trim()}
                            onClick={() => void handleSaveRewardTitle(ticket.ticketId)}
                          >
                            {busyAction === `rename:${ticket.ticketId}` ? 'Đang lưu…' : 'Lưu tên'}
                          </button>
                          <button
                            type="button"
                            className="rpg-secondary-btn"
                            disabled={isBusy}
                            onClick={() => {
                              setEditingTicketId(null)
                              setDraftRewardTitle('')
                            }}
                          >
                            Hủy
                          </button>
                        </div>
                      </div>
                    ) : isRedeeming ? (
                      <div className="rpg-inline-form">
                        <label className="form-label" htmlFor={`reward-note-${ticket.ticketId}`}>
                          Ghi chú tự xác nhận (tùy chọn)
                        </label>
                        <input
                          id={`reward-note-${ticket.ticketId}`}
                          type="text"
                          className="form-input"
                          value={draftRedeemNote}
                          maxLength={200}
                          onChange={(e) => setDraftRedeemNote(e.target.value)}
                          placeholder="Ví dụ: Đã nghỉ ngơi trọn vẹn buổi tối"
                        />
                        <div className="rpg-inline-actions">
                          <button
                            type="button"
                            className="rpg-primary-btn"
                            disabled={isBusy || mutationsBlocked}
                            onClick={() => void handleConfirmRedeem(ticket.ticketId)}
                          >
                            {busyAction === `redeem:${ticket.ticketId}`
                              ? 'Đang xác nhận…'
                              : 'Xác nhận đã nhận thưởng'}
                          </button>
                          <button
                            type="button"
                            className="rpg-secondary-btn"
                            disabled={isBusy}
                            onClick={() => {
                              setRedeemingTicketId(null)
                              setDraftRedeemNote('')
                            }}
                          >
                            Hủy
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="rpg-inline-actions">
                        <button
                          type="button"
                          className="rpg-primary-btn"
                          disabled={isBusy || mutationsBlocked}
                          onClick={() => {
                            setEditingTicketId(null)
                            setRedeemingTicketId(ticket.ticketId)
                            setDraftRedeemNote('')
                          }}
                        >
                          Nhận thưởng
                        </button>
                        <button
                          type="button"
                          className="rpg-secondary-btn"
                          disabled={isBusy || mutationsBlocked}
                          onClick={() => {
                            setRedeemingTicketId(null)
                            setEditingTicketId(ticket.ticketId)
                            setDraftRewardTitle(ticket.title)
                          }}
                        >
                          Đặt tên tự thưởng
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* Redeemed Rewards */}
        <div className="rpg-subblock">
          <h4 className="rpg-subblock-title">
            Phần thưởng đã nhận ({rewards.redeemedTickets.length})
          </h4>
          {rewards.redeemedTickets.length === 0 ? (
            <p className="rpg-muted-note">Chưa có phần thưởng nào được xác nhận nhận.</p>
          ) : (
            <ul className="rpg-list">
              {rewards.redeemedTickets.map((ticket) => (
                <li key={ticket.ticketId} className="rpg-item-card rpg-item-unlocked">
                  <div className="rpg-item-head">
                    <strong>{ticket.title}</strong>
                    <span className="status-pill">Đã nhận · {formatShortDate(ticket.redeemedAt)}</span>
                  </div>
                  {ticket.selfConfirmedNote && (
                    <p className="rpg-item-desc">Ghi chú: {ticket.selfConfirmedNote}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Equipped & Catalog Cosmetics */}
        <div className="rpg-subblock">
          <h4 className="rpg-subblock-title">
            Trang bị &amp; Kho trang trí ({rewards.unlockedCatalogCount}/{rewards.totalCatalogCount})
          </h4>
          <div className="rpg-equipped-grid">
            <div className="rpg-equipped-slot">
              <span>Danh hiệu</span>
              <strong>{character.equippedTitle?.name ?? 'Mặc định'}</strong>
            </div>
            <div className="rpg-equipped-slot">
              <span>Huy hiệu</span>
              <strong>{character.equippedBadge?.name ?? 'Chưa gắn'}</strong>
            </div>
            <div className="rpg-equipped-slot">
              <span>Khung hồ sơ</span>
              <strong>{character.equippedFrame?.name ?? 'Cơ bản'}</strong>
            </div>
            <div className="rpg-equipped-slot">
              <span>Bảng sắc</span>
              <strong>{character.equippedTheme?.name ?? 'Tối mặc định'}</strong>
            </div>
          </div>

          <ul className="rpg-cosmetic-catalog">
            {rewards.catalogRewards.map((item) => (
              <li
                key={item.rewardId}
                className={`rpg-cosmetic-row ${item.unlocked ? 'rpg-cosmetic-open' : 'rpg-cosmetic-locked'}`}
              >
                <div className="rpg-cosmetic-info">
                  <strong>{item.name}</strong>
                  <span>{item.description}</span>
                </div>
                <span className={item.unlocked ? 'status-pill' : 'phase-tag'}>
                  {item.unlocked ? 'Đã mở khóa' : 'Chưa mở'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* CHARACTER EDITOR MODAL */}
      {isEditorOpen && (
        <div
          className="rpg-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isBusy) {
              setIsEditorOpen(false)
            }
          }}
        >
          <section
            className="rpg-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rpg-editor-title"
          >
            <div className="rpg-modal-header">
              <h3 id="rpg-editor-title" className="card-title">
                Tùy chỉnh nhân vật RPG
              </h3>
              <button
                type="button"
                className="rpg-secondary-btn"
                disabled={isBusy}
                onClick={() => setIsEditorOpen(false)}
              >
                Đóng
              </button>
            </div>

            <form className="vault-form" onSubmit={(e) => void handleSaveCharacter(e)}>
              <div className="form-field">
                <label className="form-label" htmlFor="rpg-character-name-input">
                  Tên nhân vật
                </label>
                <input
                  id="rpg-character-name-input"
                  type="text"
                  className="form-input"
                  value={draftDisplayName}
                  maxLength={50}
                  onChange={(e) => setDraftDisplayName(e.target.value)}
                  placeholder="Để trống để dùng tên Hồ sơ cá nhân"
                />
              </div>

              <div className="form-field">
                <span className="form-label">Biểu tượng đại diện</span>
                <div className="rpg-option-grid">
                  {AVATAR_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="rpg-choice-chip"
                      aria-pressed={draftAvatarConfig.style === opt.id}
                      onClick={() =>
                        setDraftAvatarConfig((prev) => ({ ...prev, style: opt.id }))
                      }
                    >
                      <span aria-hidden="true">{opt.glyph}</span>
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-field">
                <span className="form-label">Sắc khung nhân vật</span>
                <div className="rpg-option-grid">
                  {ACCENT_FRAME_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="rpg-choice-chip"
                      aria-pressed={draftAvatarConfig.accentFrame === opt.id}
                      onClick={() =>
                        setDraftAvatarConfig((prev) => ({ ...prev, accentFrame: opt.id }))
                      }
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="rpg-equip-title">
                  Danh hiệu ({unlockedTitles.length} đã mở)
                </label>
                <select
                  id="rpg-equip-title"
                  className="form-input"
                  value={draftCosmetics.titleRewardId ?? ''}
                  onChange={(e) =>
                    setDraftCosmetics((prev) => ({
                      ...prev,
                      titleRewardId: e.target.value || undefined,
                    }))
                  }
                >
                  <option value="">Không gắn</option>
                  {unlockedTitles.map((item) => (
                    <option key={item.rewardId} value={item.rewardId}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="rpg-equip-badge">
                  Huy hiệu ({unlockedBadges.length} đã mở)
                </label>
                <select
                  id="rpg-equip-badge"
                  className="form-input"
                  value={draftCosmetics.badgeRewardId ?? ''}
                  onChange={(e) =>
                    setDraftCosmetics((prev) => ({
                      ...prev,
                      badgeRewardId: e.target.value || undefined,
                    }))
                  }
                >
                  <option value="">Không gắn</option>
                  {unlockedBadges.map((item) => (
                    <option key={item.rewardId} value={item.rewardId}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="rpg-equip-frame">
                  Khung trang trí ({unlockedFrames.length} đã mở)
                </label>
                <select
                  id="rpg-equip-frame"
                  className="form-input"
                  value={draftCosmetics.frameRewardId ?? ''}
                  onChange={(e) =>
                    setDraftCosmetics((prev) => ({
                      ...prev,
                      frameRewardId: e.target.value || undefined,
                    }))
                  }
                >
                  <option value="">Không gắn</option>
                  {unlockedFrames.map((item) => (
                    <option key={item.rewardId} value={item.rewardId}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="rpg-equip-theme">
                  Bảng màu mô tả ({unlockedThemes.length} đã mở)
                </label>
                <select
                  id="rpg-equip-theme"
                  className="form-input"
                  value={draftCosmetics.themeRewardId ?? ''}
                  onChange={(e) =>
                    setDraftCosmetics((prev) => ({
                      ...prev,
                      themeRewardId: e.target.value || undefined,
                    }))
                  }
                >
                  <option value="">Không gắn</option>
                  {unlockedThemes.map((item) => (
                    <option key={item.rewardId} value={item.rewardId}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rpg-inline-actions">
                <button type="submit" className="rpg-primary-btn" disabled={isBusy}>
                  {busyAction === 'save_character' ? 'Đang lưu…' : 'Lưu thay đổi'}
                </button>
                <button
                  type="button"
                  className="rpg-secondary-btn"
                  disabled={isBusy}
                  onClick={() => setIsEditorOpen(false)}
                >
                  Hủy
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

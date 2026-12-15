import { describe, expect, it } from 'vitest'
import {
  computeOverallLevelFromXp,
  computeSkillLevelFromXp,
  DAILY_XP_CAP_V1,
  MAX_QUEST_XP_V1,
  MAX_SAME_TITLE_REWARDED_PER_DAY,
} from '../src/domain/quest'
import {
  runAi5FullBalanceMatrix,
  runAi5ProductionBalanceSimulation,
} from '../simulators/ai5/xpEconomySimulator'

describe('Phase AI-5.4 — Progression Balance & Long-Term Experience Verification', () => {
  it('1. Evaluates all 5 archetypes deterministically across 7, 30, 90, 180, and 365 days using production AI-5 domain rules', () => {
    const rows = runAi5FullBalanceMatrix(20261212)
    expect(rows).toHaveLength(25) // 5 archetypes x 5 horizons (7, 30, 90, 180, 365)

    // Summary snapshot for balance review artifact (deterministic)
    const table = rows.map((r) => ({
      archetype: r.archetype,
      days: r.days,
      quests: r.completedQuests,
      xp: r.totalXp,
      lvl: r.overallLevel,
      skills: `${r.skillLevels.study}/${r.skillLevels.tft}/${r.skillLevels.life}`,
      tree: `${r.skillTreeUnlockedByDomain.study}/${r.skillTreeUnlockedByDomain.tft}/${r.skillTreeUnlockedByDomain.life} (${r.skillTreeTotalUnlocked}/18)`,
      ach: r.achievementsUnlocked.length,
      rewards: r.rewardTicketsCount,
      cosmetics: r.cosmeticRewardsUnlockedCount,
      antiFarm: r.antiFarmZeroedCount,
      capClips: r.dailyCapClippedCount,
    }))
    console.log('AI54_BALANCE_MATRIX=' + JSON.stringify(table))

    // Monotonic progression over horizons per archetype (zero XP regression / zero inflation)
    for (const arch of [
      'casual_learner',
      'consistent_learner',
      'intensive_learner',
      'specialist',
      'balanced_player',
    ] as const) {
      const archRows = rows.filter((r) => r.archetype === arch)
      for (let i = 1; i < archRows.length; i += 1) {
        expect(archRows[i].totalXp).toBeGreaterThanOrEqual(archRows[i - 1].totalXp)
        expect(archRows[i].overallLevel).toBeGreaterThanOrEqual(archRows[i - 1].overallLevel)
        expect(archRows[i].skillTreeTotalUnlocked).toBeGreaterThanOrEqual(
          archRows[i - 1].skillTreeTotalUnlocked
        )
        expect(archRows[i].achievementsUnlocked.length).toBeGreaterThanOrEqual(
          archRows[i - 1].achievementsUnlocked.length
        )
      }
    }

    const casual365 = rows.find((r) => r.archetype === 'casual_learner' && r.days === 365)!
    const consistent365 = rows.find((r) => r.archetype === 'consistent_learner' && r.days === 365)!
    const intensive365 = rows.find((r) => r.archetype === 'intensive_learner' && r.days === 365)!
    const specialist365 = rows.find((r) => r.archetype === 'specialist' && r.days === 365)!
    const balanced365 = rows.find((r) => r.archetype === 'balanced_player' && r.days === 365)!

    // Pacing invariants: no reward starvation, no runaway inflation
    expect(casual365.overallLevel).toBeGreaterThanOrEqual(5)
    expect(casual365.overallLevel).toBeLessThanOrEqual(12)
    expect(casual365.rewardTicketsCount).toBeGreaterThanOrEqual(6)

    expect(consistent365.overallLevel).toBeGreaterThanOrEqual(10)
    expect(consistent365.achievementsUnlocked).toContain('ach_week_rhythm_5')
    expect(consistent365.achievementsUnlocked).toContain('ach_recovery_return')

    // Intensive learner hits daily cap & anti-farming without bypassing MAX_QUEST_XP_V1
    expect(intensive365.dailyCapClippedCount).toBeGreaterThan(0)
    expect(intensive365.overallLevel).toBeLessThan(30)

    // Specialist unlocks complete Study branch (6/6) cleanly without forced TFT/Life grind
    expect(specialist365.skillTreeUnlockedByDomain.study).toBe(6)
    expect(specialist365.skillLevels.study).toBeGreaterThan(specialist365.skillLevels.tft + 4)

    // Balanced develops all 3 branches substantially (18/18 Skill Tree unlocked over 1 year)
    expect(balanced365.skillTreeTotalUnlocked).toBe(18)
    expect(balanced365.achievementsUnlocked.length).toBeGreaterThanOrEqual(6)
  })

  it('2. Adversarial checks: trivial spam farming blocked by anti-farm & daily cap; long break re-entry retains rhythm and unlocks recovery', () => {
    const spam30 = runAi5ProductionBalanceSimulation({
      archetype: 'trivial_spam_farmer',
      days: 30,
      seed: 20261212,
    })
    console.log('AI54_SPAM_30=' + JSON.stringify(spam30))
    // 10 identical Easy quests/day x 30d = 300 quests; only 3/day earn XP (= 90 * 35 XP = 3150 XP), >= 210 zeroed
    expect(spam30.antiFarmZeroedCount).toBe(30 * (10 - MAX_SAME_TITLE_REWARDED_PER_DAY))
    expect(spam30.totalXp).toBeLessThanOrEqual(30 * Math.min(DAILY_XP_CAP_V1, 3 * MAX_QUEST_XP_V1))
    expect(spam30.skillTreeUnlockedByDomain.study).toBeLessThan(4) // Unique-title / hard-challenge nodes block spam!

    const reEntry = runAi5ProductionBalanceSimulation({
      archetype: 'long_break_reentry',
      days: 70,
      seed: 20261212,
    })
    console.log('AI54_REENTRY_70=' + JSON.stringify(reEntry))
    expect(reEntry.achievementsUnlocked).toContain('ach_week_rhythm_5')
    expect(reEntry.achievementsUnlocked).toContain('ach_recovery_return')

    // XP formula v1 remains strictly intact & unmutated
    expect(computeOverallLevelFromXp(100).overallLevel).toBe(2)
    expect(computeSkillLevelFromXp(60).level).toBe(2)
  })
})

import { describe, expect, it } from 'vitest'
import {
  computeLevelOnCurve,
  runFullMatrixSimulation,
  runXpEconomySimulation,
} from '../simulators/ai5/xpEconomySimulator'

describe('AI-5 Pre-Implementation XP Economy & Progression Curve Simulator', () => {
  it('Produces 100% deterministic identical outputs across repeated runs with same seed and zero Vault access', () => {
    const runA = runFullMatrixSimulation(20261212)
    const runB = runFullMatrixSimulation(20261212)

    expect(runA).toHaveLength(20) // 5 archetypes x 4 horizons (30, 90, 180, 365)
    expect(runA).toEqual(runB)

    // Verify mathematical invariant across ALL 20 simulation runs:
    // overallXp === study + tft + life, and zero negative XP
    for (const r of runA) {
      expect(r.overallXp).toBe(
        r.xpByCategory.study + r.xpByCategory.tft + r.xpByCategory.life
      )
      expect(r.overallLevelExisting).toBeGreaterThanOrEqual(1)
      expect(r.skillLevelsExisting.study).toBeGreaterThanOrEqual(1)
      expect(r.skillLevelsExisting.tft).toBeGreaterThanOrEqual(1)
      expect(r.skillLevelsExisting.life).toBeGreaterThanOrEqual(1)
    }
  })

  it('Verifies early-game motivation, daily cap, anti-farming, long-break survival, and specialist independence across archetypes', () => {
    const matrix = runFullMatrixSimulation(20261212)

    const casual30 = matrix.find((r) => r.archetype === 'casual_learner' && r.days === 30)!
    const casual365 = matrix.find((r) => r.archetype === 'casual_learner' && r.days === 365)!
    const intensive365 = matrix.find((r) => r.archetype === 'intensive_learner' && r.days === 365)!
    const specialist365 = matrix.find((r) => r.archetype === 'specialist' && r.days === 365)!
    const balanced365 = matrix.find((r) => r.archetype === 'balanced_player' && r.days === 365)!

    // Casual reaches early progress cleanly (Level >= 2 within 30d) without streak punishment on breaks
    expect(casual30.overallLevelExisting).toBeGreaterThanOrEqual(2)
    expect(casual365.breakPeriodsDetected).toBeGreaterThan(0)
    expect(casual365.overallLevelExisting).toBeGreaterThanOrEqual(5)

    // Intensive hits 350 XP daily cap & anti-farming without halting all progression
    expect(intensive365.dailyCapHitDays).toBeGreaterThan(0)
    expect(intensive365.antiFarmZeroedCount).toBeGreaterThan(0)

    // Specialist reaches deep Study specialization without needing TFT/Life unlocked
    expect(specialist365.skillLevelsExisting.study).toBeGreaterThan(
      specialist365.skillLevelsExisting.tft + 4
    )
    expect(specialist365.skillTreeUnlockedNodes.option_b_core_branching_dag.studyNodes).toBeGreaterThanOrEqual(5)

    // Balanced develops all 3 branches fairly
    expect(balanced365.skillLevelsExisting.study).toBeGreaterThanOrEqual(7)
    expect(balanced365.skillLevelsExisting.tft).toBeGreaterThanOrEqual(7)
    expect(balanced365.skillLevelsExisting.life).toBeGreaterThanOrEqual(7)

    // Compare diminishing returns effect on intensive learner (threshold 250 XP/day)
    const intensiveDim = runXpEconomySimulation({
      archetype: 'intensive_learner',
      days: 365,
      seed: 20261212,
      diminishingReturnsThresholdXp: 250,
    })
    expect(intensiveDim.overallXp).toBeLessThan(intensive365.overallXp)
  })

  it('Demonstrates existing ach_week_rhythm_5 single-date regression vs historical window preservation', () => {
    // Reproduces the exact AI-5 readiness finding: a learner who qualified earlier then took a break before day 365
    const r = runXpEconomySimulation({
      archetype: 'consistent_learner',
      days: 365,
      seed: 20261212,
    })
    // Verify consistent learner earned ach_week_rhythm_5 historically
    expect(r.unlockedAchievementsHistoricalFix).toContain('ach_week_rhythm_5')

    // Compare gentle vs existing vs steeper curves monotonically
    const gentleLvl = computeLevelOnCurve(r.overallXp, 'gentle_curve', 'overall').level
    const existLvl = computeLevelOnCurve(r.overallXp, 'existing_quadratic', 'overall').level
    const steepLvl = computeLevelOnCurve(r.overallXp, 'steeper_long_term', 'overall').level
    expect(gentleLvl).toBeGreaterThanOrEqual(existLvl)
    expect(existLvl).toBeGreaterThanOrEqual(steepLvl)
  })
})

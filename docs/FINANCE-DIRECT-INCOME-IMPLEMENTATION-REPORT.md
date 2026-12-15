# FINANCE DIRECT-INCOME ALLOCATION — IMPLEMENTATION REPORT

**Project:** `D:\MyLife` (MyLife Personal OS)  
**Scope:** Local-only Finance enhancement — Direct Income to Living Wallet (default) or Savings Wallet  
**Deploy Status:** Local only (`NOT deployed to Netlify`, `0 VND`, no cloud/Gemini/billing changes)

---

## 1. Root Design & Compatibility Decisions

- **Data model (`src/types/models.ts`):** Added `FinanceWalletDestination = 'living' | 'savings'` and optional `destinationWallet?: FinanceWalletDestination` on `FinanceWalletTransaction`.
  - Omitted `destinationWallet` on existing v2 `income` records continues to resolve to `'living'` via `resolveIncomeDestinationWallet()`.
  - Legacy monthly `FinanceTransaction` records remain untouched.
  - IndexedDB schema version and Encrypted Backup format version remain unchanged.
- **Validation (`src/services/validation/validators.ts`):** Updated `validateFinanceWalletTransaction` whitelist to accept optional `destinationWallet`:
  - Rejects `destinationWallet` on non-`'income'` records (`'expense'`, `'transfer'`).
  - Rejects values other than `'living' | 'savings'` on `'income'`.
  - Accepts historical `'income'` records where `destinationWallet === undefined`.

---

## 2. Finance Service, Projections & Analytics

- **`src/features/financeService.ts`:**
  - Added `destinationWallet?: FinanceWalletDestination` to `FinanceWalletTransactionInput`.
  - `normalizeWalletInput()` rejects invalid destination wallet values and destination wallets on non-income types; defaults omitted `income` destination to `'living'`; omits `destinationWallet` for `'expense'` and `'transfer'`.
  - `updateWalletTransaction()` rebuilds normalized fields explicitly so editing a direct Savings `'income'` into `'expense'` or `'transfer'` strips any prior `destinationWallet` cleanly before validation.
  - `resolveIncomeDestinationWallet()` returns `'savings'` only when `type === 'income' && destinationWallet === 'savings'`, otherwise `'living'`.
  - `calculateSavingsWalletBalance()` sums `'transfer'` amounts plus `'income'` amounts with `destinationWallet === 'savings'` on top of `savingsOpeningBalance`.
  - `calculateFinanceWalletProjection()` routes `'living'` income into `livingBalance` and weekly `incomeTotal` (Living weekly spending allowance), while routing `'savings'` income exclusively into `savingsBalance` without incrementing `livingBalance` or weekly `incomeTotal`. Weekly rollover preserves Living carryover independently.
  - `summarizeMonthlyFinance()` counts both Living and Savings `'income'` transactions once in total monthly `income` and `incomeCount` while keeping internal `'transfer'` transactions strictly separate in `transfers`.
- **`src/features/homeFinanceProjection.ts` & `src/features/AnalyticsSection.tsx`:**
  - `selectHomeWalletBalances()` reuses `calculateFinanceWalletProjection()` directly (no duplicated balance formula).
  - `AnalyticsSection.tsx` reuses `summarizeMonthlyFinance()` cleanly.

---

## 3. UI & Interaction Changes

- **`src/features/FinanceSection.tsx` & `src/App.css`:**
  - Income entry form displays a two-option selector **Nhận vào ví**: **Ví sinh hoạt** (default, amber/gold styling using `--warning-*` theme tokens) and **Ví tiết kiệm** (cyan styling using `--savings-text`).
  - Edit mode (`edit()`) initializes the selector from `resolveIncomeDestinationWallet(transaction)` and locks Savings targeting when editing legacy monthly transactions.
  - Weekly overview labels Living income clearly (`Thu sinh hoạt`); history rows tag direct Savings income as `Thu nhập · Ví tiết kiệm` vs `Thu nhập · Ví sinh hoạt`.
  - `calculateSavingsWalletBalance()` supplies the Savings Wallet card balance directly.
  - Synchronous `actionInFlightRef` guard added alongside `saving` state in `runAndReload()` and `submit()` to prevent double-submission before React re-renders.
  - No income entry form or financial clutter was added to Home.

---

## 4. Modified & Added Files

- Modified:
  - `src/types/models.ts`
  - `src/services/validation/validators.ts`
  - `src/features/financeService.ts`
  - `src/features/AnalyticsSection.tsx`
  - `src/features/FinanceSection.tsx`
  - `src/App.css`
- Added:
  - `tests/phase-finance-direct-income.test.ts`
  - `docs/FINANCE-DIRECT-INCOME-IMPLEMENTATION-REPORT.md`

---

## 5. Verification Results (Observed After Final Code Edits)

- `npm.cmd run lint` (`eslint .`): **PASS** (0 errors/warnings).
- `npm.cmd run build` (`tsc -b && vite build`): **PASS** (`✓ 90 modules transformed`, `✓ built in 366ms`).
- Production bundle isolation check on `dist/assets/*.js`: verified (0 matches for `testFixtures`, `InMemoryVaultRepository`, `fake-indexeddb`).
- `npm.cmd test` (`vitest run`): **22/22 test files passed, 124/124 tests passed**:
  - `tests/phase-finance-direct-income.test.ts`: **9/9 test blocks passed** covering all 15 scenarios across both `InMemoryVaultRepository` and `EncryptedRepository` (`fake-indexeddb`), including Living/Savings allocation, Living weekly allowance & expense isolation, internal transfers, Analytics parity, editing/deleting & type conversion, weekly rollover, historical records without `destinationWallet`, encrypted Backup/Restore round-trip, revision-conflict retry without double-counting, invalid wallet target rejection, and `runFinanceSelfTest()` (`21/21` passed).
  - Note: React DOM rendering/clicking inside `FinanceSection.tsx` was verified via TypeScript compilation, ESLint, and production build (no headless browser click run was executed).

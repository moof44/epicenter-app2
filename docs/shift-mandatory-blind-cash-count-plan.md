# Mandatory Blind Denomination Cash Count — Implementation Plan

> **Date**: 2026-12-29  
> **Scope**: `ShiftControlModal`, `CashRegisterService`, `ShiftSession` model  
> **Goal**: Enforce physical denomination cash counting for non-admin staff during both Shift Opening and Shift Closing, eliminate bypass shortcuts, hide expected cash balances from non-admin staff (blind count), and implement a blind recount prompt + mandatory discrepancy remarks + admin notification on mismatch.

---

## 1. Approved Requirements

1. **Mandatory Denomination Count for Staff (No Skip Checkbox)**:
   - Remove/hide the *"Enter total cash directly (Skip denomination breakdown)"* manual override checkbox for non-admin staff on both **Opening Shift** and **Closing Shift**.
   - Retain manual override strictly for **Admins** (`authService.isAdmin()`).
2. **Remove "Same as Previous Handover" Shortcut & `Prev: X` Hints**:
   - Remove the 1-click **"Same as Previous Handover"** button completely so incoming cashiers must count bills and coins themselves.
   - Hide `Prev: X` denomination counts, per-row diff badges (`+1` / `-1`), previous shift ending float amount, and live handover audit status pills for non-admin staff.
   - Fix the pre-filled `openingBalance` loophole: initialize `openingBalance = 0` so staff cannot submit the previous shift's balance without entering denomination counts.
3. **Blind Cash Count for Non-Admin Staff (Admin Sees Expected Cash)**:
   - **Opening Shift**:
     - Non-Admin: Does NOT see previous shift's ending float, `Prev: X` counts, or live variance while counting.
     - Admin: Sees previous shift's ending float, `Prev: X` counts, live handover audit status, and may use manual override.
   - **Closing Shift — Step 1 (`SUMMARY`)**:
     - Non-Admin: Sees staff identity, shift start time, and a clean Blind Cash Count policy card (hiding `Starting Float`, `Cash Sales`, `Expenses`, `Float In/Out`, and `Expected Drawer Cash Balance` so expected cash cannot be reverse-calculated).
     - Admin: Sees the full Financial Breakdown Grid, `Expected Drawer Cash Balance` callout, and `Re-sync Totals` action.
   - **Closing Shift — Step 2 (`COUNT`)**:
     - Non-Admin: Sees only denomination inputs, `Total Cash Pieces`, and `Actual Counted Total`. Hides `Expected Cash`, live `Variance`, and `Closing Discrepancy`.
     - Admin: Sees `Expected Cash`, live `Variance`, `Closing Discrepancy`, and Admin-only manual override option.
4. **Mismatch Handling — Option A (Blind Recount Prompt + Mandatory Remark + Admin Notification)**:
   - **First Submit with Mismatch** (non-admin or admin):
     - If counted total does not match expected cash (`openingBalance !== prevClosingCash` on Open when a previous closed shift exists, or `actualClosingBalance !== expectedClosingBalance` on Close):
       - **Do NOT immediately submit**.
       - Display a prominent in-modal **Cash Count Mismatch — Please Recount** warning banner.
       - For non-admins, **do NOT reveal the expected cash amount or exact variance** in the recount warning so they perform an honest recount.
       - Reveal a **Required Discrepancy Remarks** input field.
   - **After Editing / Recounting**:
     - If the user recounts and the total now **matches** expected cash, the mismatch warning clears automatically and submission succeeds immediately.
     - If the user clicks Submit a **second time** while still mismatched:
       - Require a non-empty remark explaining the discrepancy before allowing submission.
       - Save `openingRemarks` / `closingRemarks` to Firestore.
       - Notify Admins via `NotificationService.notifyAdmins(...)` with staff name, expected vs. actual cash, variance, and remark.
       - Inform the staff member via snackbar that the shift was opened/closed with a recorded discrepancy and that management has been notified.

---

## 2. Files to Modify

1. `src/app/core/models/cash-register.model.ts`:
   - Add optional `closingRemarks?: string;` to `ShiftSession`.
2. `src/app/core/services/cash-register.service.ts`:
   - Accept optional `closingRemarks = ''` in `closeShift(...)` and persist it to Firestore.
3. `src/app/features/store/components/shift-control-modal/shift-control-modal.ts`:
   - Expose `isAdmin = this.authService.isAdmin;` signal.
   - Stop pre-filling `openingBalance = this.suggestedBalance` in `loadSuggestedBalance()` (keep `openingBalance = 0` until counted).
   - Remove `copyPreviousHandover()` shortcut usage.
   - Add blind recount state (`openingMismatchPrompted`, `closingMismatchPrompted`, `closingRemarks`) and validation logic for Option A on both `openShift()` and `closeShift()`.
   - Send `notifyAdmins` on opening or closing cash mismatch.
4. `src/app/features/store/components/shift-control-modal/shift-control-modal.html`:
   - Gate expected cash, previous handover amounts, `Prev: X` tags, live variance, and manual override checkboxes behind `isAdmin()`.
   - Add Blind Cash Count info card on Closing Step 1 for non-admins.
   - Add styled in-modal recount warning banners and required discrepancy remark inputs for Opening and Closing.
5. `src/app/features/store/components/shift-control-modal/shift-control-modal.css`:
   - Add dark-mode high-contrast, token-bound styles for `.blind-count-notice-card`, `.recount-warning-banner`, and `.required-remarks-block` following 4-screen responsive rules.

---

## 3. Verification Plan

- Run `npx ng build` (Gym App) and `npx ng build members-portal` to ensure zero TypeScript or template errors.
- Audit all added CSS classes against the HTML template and verify WCAG dark-mode contrast and token usage.
- Verify no existing kiosk check-in, POS, or shift calculation logic is broken.

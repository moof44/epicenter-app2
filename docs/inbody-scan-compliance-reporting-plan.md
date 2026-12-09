# InBody Scan Compliance Reporting & Daily Notifications (Days 1–10) — Implementation Plan (Rev 2)

> **Status**: Implemented & Build-Verified (Ready to Deploy)  
> **Created**: 2026-12-09 | **Revised**: 2026-12-09 (Addressed Codex Architecture Review)  
> **Scope**: Daily/Weekly/Monthly Reports (`/reports`), Nightly Notifications (`onDailySummaryReport`), and Optional Non-Blocking Kiosk Reminder

---

## 1. Objective

Provide automated, accurate visibility into whether gym staff are conducting **InBody body composition scans** for active (non-walk-in) members during the **1st–10th of every month**:

1. **Daily Notifications (9:00 PM PHT, Days 1–10 only)**: Automatically notify `ADMIN` and `MANAGER` roles each night with **aggregate** scanned/missed counts, compliance %, and staff scan counts — linking to `/reports` for member-level details.
2. **Reports Dashboard (`/reports`) — Daily, Weekly & Monthly**: Add a dedicated **InBody Scan Compliance** component integrated into the existing Daily, Weekly, and Monthly report views (and AI export).
3. **Optional Non-Blocking Kiosk Reminder**: During days 1–10, display a subtle informational badge (`InBody Scan Due`) on check-in when an active member has no scan recorded yet for the current month.

---

## 2. Data Definitions, Eligibility & Compliance Rules

All date calculations use **`Asia/Manila` (GMT+8)** calendar dates (`YYYY-MM-DD`).

### 2.1 Point-in-Time Historical Eligibility
To prevent retroactive misclassification when a member renews or lapses later:
1. **Primary Source**: Use the attendance record's point-in-time snapshot `attendance.memberExpiration` (`>= attendance.date`).
2. **Fallback (Legacy Records Without Snapshot)**: If `attendance.memberExpiration` is absent, fall back to `members/{id}.membershipExpiration >= attendance.date`.
3. **Exclusions**: Walk-ins and expired memberships on the check-in date are excluded from compliance counts.

### 2.2 Scan Timing & Attribution Rule
- **Window Rule**: A measurement in `members/{id}/measurements` counts as **On-Time** if its `date` falls within the same month's compliance window (`YYYY-MM-01 <= scanDate <= YYYY-MM-10`) for any member who had an eligible check-in during that window.
- **Late Catch-Up Rule**: A measurement with `YYYY-MM-11 <= scanDate <= YYYY-MM-31` is classified as **`SCANNED_LATE`** — displayed for operational visibility but **strictly excluded** from the on-time compliance numerator.
- **Staff Attribution**: Strictly read `measurement.createdBy?.name` (fallback: `'Unknown'`).

### 2.3 Explicit Outcome Classification & Formula
For any eligible checked-in member in a compliance window:
- **`SCANNED_ON_TIME`**: Has a measurement within `YYYY-MM-01..YYYY-MM-10` (and within the queried sub-range for Daily/Weekly).
- **`EXEMPT_ALREADY_SCANNED`**: Checked in during the queried Daily/Weekly sub-range, no scan on that specific day/week, but already has a `SCANNED_ON_TIME` measurement earlier in the same month's `1–10` window.
- **`MISSED`**: Checked in during the window and has **no** measurement in `YYYY-MM-01..YYYY-MM-10` (or up to `today` if the window is still in progress).
- **`SCANNED_LATE`** *(Monthly view only)*: `MISSED` during days `1–10`, but received a catch-up scan during days `11–31`.
- **`PENDING_NOT_CHECKED_IN`** *(Current month, in-progress Days 1–10 only)*: Currently active member (`membershipExpiration >= today`, excluding walk-ins/expired) who has not yet checked in during days `1–10` and has no scan yet this month.

**On-Time Compliance Formula**:
$$\text{On-Time Compliance \%} = \frac{\text{SCANNED\_ON\_TIME}}{\text{SCANNED\_ON\_TIME} + \text{MISSED}} \times 100$$
- If the denominator (`SCANNED_ON_TIME + MISSED`) is `0`, display **`N/A`** (never `0%` or `NaN`).
- `EXEMPT_ALREADY_SCANNED` and `SCANNED_LATE` are **never** added to the on-time numerator.

### 2.4 Daily, Weekly & Monthly View Semantics
- **Daily View**:
  - If selected date is in **Days 1–10**: Shows that day's `SCANNED_ON_TIME`, `MISSED`, and `EXEMPT_ALREADY_SCANNED` counts + member tables.
  - If selected date is in **Days 11–31**: Shows a clear notice (*"Outside the 1st–10th compliance window"*) and lists any `SCANNED_LATE` catch-up scans recorded on that day.
- **Weekly View**:
  - Evaluates only the dates within the selected 7-day range that intersect a `1st–10th` compliance window. If a week spans a month boundary (e.g., Nov 29 – Dec 5), only the days in the `1st–10th` window (Dec 1–5) are scored against that month's window.
- **Monthly View**:
  - Evaluates the full `1st–10th` window for the selected month (`YYYY-MM-01..YYYY-MM-10`).
  - If the selected month is the current month and `day <= 10`, shows an **"In Progress (Day X of 10)"** badge plus the **Pending (Not Yet Checked In)** tab.
  - Shows **Late Catch-Up (Days 11–31)** as a separate informational column on missed members without inflating on-time compliance %.

---

## 3. Architecture & Implementation Details

### 3.1 Backend: Daily Notification (`functions/src/inbody-compliance.ts` + `index.ts`)
- **Schedule**: Hooked into existing `onDailySummaryReport` (`0 21 * * *`, `Asia/Manila`), gated by `dayOfMonth >= 1 && dayOfMonth <= 10`, isolated in its own `try/catch`.
- **Idempotency**: Before sending, check/create a lock doc `system_jobs/inbody_daily_notif/runs/{YYYY-MM-DD}` inside Firestore so Cloud Scheduler retries never send duplicate notifications.
- **Privacy-Safe Payload**: Because `sendNotificationsToRoles` dispatches to push/device tokens, **do NOT include member names or health-adjacent member lists in the notification body or push payload**. Include only aggregate metrics:
  - **Title**: `InBody Scan Compliance (Dec 9)`
  - **Type**: `'warning'` if `missedCount > 0`, else `'info'`
  - **Body**: `Scanned Today: X | Missed Today: Y | Compliance: Z% (Staff: Lauren 2, Kris 0). Open Reports for details.`
  - **Action URL**: `/reports`
  - **Metadata**: Aggregate counts only (`date`, `scannedCount`, `missedCount`, `exemptCount`, `complianceRate`, `staffScans`).

### 3.2 Read Volume & Caching Budget
- **Expected Scale**: ~30–45 active members, ~10–25 check-ins/day (~35–45 unique checked-in active members per 10-day window).
- **Query Budget**:
  - 1 query on `attendance` filtered by `date >= windowStart && date <= windowEnd`.
  - 1 query on `members` (or Dexie `members.toArray()` on frontend = **0 Firestore reads** for member lookup).
  - Subcollection reads on `members/{id}/measurements` (`orderBy('date', 'desc'), limit(5)`) **strictly for the distinct eligible checked-in member IDs** (~10–40 reads per uncached report load, batched with `Promise.all`).
- **Frontend Caching**: Add a dedicated in-memory cache (`Map<string, { data: InBodyComplianceReport; fetchedAt: number }>` with 5-minute TTL + manual Refresh button) inside `ReportsService` rather than overloading `ReportStateService`'s Observable sales streams.

### 3.3 Frontend: Reports Dashboard UI (`/reports`)
- **New Component**: `src/app/features/reports/components/inbody-compliance/inbody-compliance.{ts,html,css}`
- **Integration**: Rendered inside `ReportsDashboardComponent` for Daily, Weekly, and Monthly modes, plus included in `ReportAiExportService`.
- **UI Governance (per `.agents/AGENTS.md`)**:
  - 4-Screen Responsive layout (Mobile `<640px`, Tablet Portrait `640–768px`, Tablet Landscape `769–1024px`, Desktop `>1024px`).
  - Strictly bound to CSS Custom Properties (`docs/DESIGN_SYSTEM_TOKENS.md`), zero hardcoded hex colors, zero magic numbers, WCAG AAA/AA dark-mode contrast.

### 3.4 Optional Enhancement: Non-Blocking Kiosk Reminder (Days 1–10)
- In `CheckInKiosk` (`src/app/features/attendance/components/check-in-kiosk/`), during days `1–10`, display a non-blocking informational pill (`InBody Scan Due`) if the selected active member has no scan yet this month. Never blocks or adds clicks to check-in.

---

## 4. Files to Create / Modify (Upon Approval)

| Action | File | Purpose |
|---|---|---|
| **Create** | `functions/src/inbody-compliance.ts` | Idempotent, privacy-safe daily compliance evaluator & notification helper |
| **Modify** | `functions/src/index.ts` | Hook into `onDailySummaryReport` (days 1–10, isolated `try/catch`) |
| **Modify** | `src/app/core/services/reports.service.ts` | Add `getInBodyComplianceReport(start, end, mode)` with 5-min TTL cache |
| **Modify** | `src/app/core/services/report-ai-export.service.ts` | Include InBody compliance summary in exported reports |
| **Create** | `src/app/features/reports/components/inbody-compliance/` | Standalone responsive component (`.ts`, `.html`, `.css`) |
| **Modify** | `src/app/features/reports/pages/reports-dashboard/` | Render `<app-inbody-compliance>` across Daily, Weekly, and Monthly views |
| *(Optional)* | `src/app/features/attendance/components/check-in-kiosk/` | Non-blocking `InBody Scan Due` badge during days 1–10 |

---

## 5. Verification Plan & Reproducible Baselines

1. **Builds & Lint**:
   - `npm --prefix functions run build` (`tsc`, 0 errors)
   - `npx ng build --configuration production` (0 errors, within CSS budgets)
   - `npm run lint` (0 errors on modified files)
2. **Reproducible Historical Baselines** *(audited directly from Firestore `attendance` + `members/{id}/measurements` on 2026-12-03 & 2026-12-09)*:
   - **September 1–10, 2026**: `12` on-time / `37` eligible checked-in (`32.4%`), `25` missed (`6` late catch-up scans in Sept 11–30). Staff on-time: Aljay 6, Kris 3, Lauren 3.
   - **November 1–10, 2026**: `10` on-time / `38` eligible checked-in (`26.3%`), `28` missed (`0` late catch-up scans). Staff on-time: Lauren 8, Kris 2, Aljay 0.
   - **December 8–9, 2026 (Daily/2-day check)**: `16` active checked-in (`6` exempt scanned Dec 1–7, `2` scanned Dec 8–9 by Lauren, `8` missed → `20.0%`).
3. **Deploy**: `firebase deploy --only functions:onDailySummaryReport,hosting:main`.

# Customer Care Weekly Campaign Automation & SMS Template Refresh — Implementation Plan

> **Status**: Implemented & Build-Verified (Ready to Deploy)  
> **Created**: 2026-12-02  
> **Target Page**: `/customer-care`  
> **Schedule**: Every Sunday at 5:00 PM (`Asia/Manila`, cron `0 17 * * 0`)

---

## 1. Objective

1. **Automate Weekly Call Campaign Generation**: Every Sunday at **5:00 PM PHT**, automatically generate the following 3 Customer Care campaigns in Firestore (`call_campaigns` + `call_campaign_items`):
   - `EXPIRING_SOON` — Expiring Gym Membership (1–7 Days)
   - `RECENTLY_EXPIRED` — Recently Expired Membership (1–30 Days)
   - `LOW_ATTENDANCE` — Active Member Low Attendance Check-In
2. **Unique Campaign Titles per Generation**: Every weekly generation must have a distinct, human-readable date-stamped title so staff and admins never confuse one week's list with another.
3. **One-Time SMS Template Evaluation & Improvement**: Refine the Taglish SMS templates for the 3 presets (and date interpolation) for carrier compatibility (GSM-7), consistent tone, and clean placeholder rendering.

---

## 2. Architecture Assessment: How to Automate Every Sunday at 5:00 PM

The project already runs scheduled server-side jobs in `functions/src/index.ts` using Firebase Pub/Sub Scheduled Functions (`functions.pubsub.schedule(...).timeZone('Asia/Manila').onRun(...)`), such as `autoRolloverWeeklyShiftSchedule` (`0 19 * * 6`).

### Recommended Approach: Scheduled Firebase Cloud Function
Add **`autoGenerateWeeklyCustomerCareCampaigns`** in `functions/src/customer-care-scheduler.ts` and export it from `functions/src/index.ts`.

- **Cron**: `0 17 * * 0` (Every Sunday, 5:00 PM)
- **Timezone**: `Asia/Manila`
- **Why Cloud Functions (instead of client-side)?**
  - Runs reliably even if no staff browser is open on Sunday at 5:00 PM.
  - Zero duplicate runs across multiple open browser tabs.
  - Uses a single read of `members` + 30-day `attendance` to evaluate all 3 presets in one pass.

### Unique Titles & Idempotency
For a run on Manila date `2026-12-06` (formatted as `Dec 6, 2026`):

| Preset | Deterministic Doc ID | Generated Campaign Title |
|--------|---------------------|--------------------------|
| `EXPIRING_SOON` | `auto_2026-12-06_EXPIRING_SOON` | `[Dec 6, 2026] Expiring Gym Membership (1-7 Days)` |
| `RECENTLY_EXPIRED` | `auto_2026-12-06_RECENTLY_EXPIRED` | `[Dec 6, 2026] Recently Expired Membership (1-30 Days)` |
| `LOW_ATTENDANCE` | `auto_2026-12-06_LOW_ATTENDANCE` | `[Dec 6, 2026] Active Member Low Attendance Check-In` |

- **Idempotency**: Before creating each campaign, check `db.collection('call_campaigns').doc(campaignId).get()`. If it already exists, skip it so retries never duplicate lists.
- **Empty-List Guard**: If a preset matches `0` members on a given Sunday, skip creating an empty campaign (log it instead) so `/customer-care` stays clean.
- **Batching**: Write `call_campaigns` + `call_campaign_items` in Firestore batches of max `490` operations (respecting Firestore's 500-op limit), matching the exact schema in `CustomerCareService.createCampaignWithItems()`.
- **Audit Metadata**:
  - `createdByUid`: `'system-scheduler'`
  - `createdByName`: `'Auto Scheduler (Sun 5PM)'`
  - `createdByRole`: `'SYSTEM'`
- **Admin Notification**: Notify `ADMIN`, `MANAGER`, and `CUSTOMER_CARE` users via `functions/src/helpers/notifier.ts` with a summary of the newly generated lists and member counts.
- **Optional Manual Test Trigger**: Add an `ADMIN`/`MANAGER`-only callable function `runWeeklyCustomerCareCampaignsNow` to allow testing or manual re-triggering on demand.

### Exact Server-Side Filter Rules (Parity with `CustomerCareService.filterMembersLocally`)
All date math is performed in `Asia/Manila` calendar days (`todayStart` at `00:00:00 PHT`):
- **Global Exclusion**: Skip members tagged `do_not_contact` or `do not contact` (case-insensitive).
- **Expiration Field**: Strictly use `m.membershipExpiration` (never the 1-year registration `m.expiration`).
- **`EXPIRING_SOON`**: `daysUntilOrSinceExp !== null && daysUntilOrSinceExp >= 0 && daysUntilOrSinceExp <= 7`.
- **`RECENTLY_EXPIRED`**: `daysUntilOrSinceExp !== null && daysUntilOrSinceExp <= -1 && daysUntilOrSinceExp >= -30`.
- **`LOW_ATTENDANCE`**: `daysUntilOrSinceExp !== null && daysUntilOrSinceExp >= 0 && checkInsLast30Days <= 2`.

---

## 3. One-Time SMS Template Evaluation & Proposed Changes

### Findings on Current Templates (`src/app/core/models/customer-care.model.ts`)

1. **SMS Segment Cost (UCS-2 Penalty)**:
   - All 3 templates currently include emojis (`👋`, `💪`, `😊`, `🔥`) and/or an em-dash (`—`).
   - Any non-GSM-7 character switches SMS encoding from **160 chars/segment** down to **70 chars/segment** (67 chars for multi-part), turning a ~260-char message into **4–5 SMS segments** instead of **2**.
2. **Broken `{lastCheckInDate}` Fallback in `LOW_ATTENDANCE`**:
   - Current template: `"...hindi nakakapag-check in since {lastCheckInDate}."`
   - In `CustomerCareService.interpolateScript()`, missing `lastCheckInDate` falls back to `'recently'`, producing broken phrasing: `"...hindi nakakapag-check in since recently."`
   - Also inaccurate when a member visited 1–2 times in the last 30 days.
3. **Inconsistent Politeness in `EXPIRING_SOON`**:
   - Mixes `"lang po"` (formal) with `"mo"` / `"ka"` (casual) in the same sentence.
4. **Robotic Date Format**:
   - `{expirationDate}` interpolates raw `YYYY-MM-DD` (e.g., `on 2026-12-09`) instead of human-friendly `Dec 9, 2026`.

### Proposed Updated SMS Templates (GSM-7 Safe, ~2 Segments, Consistent Polite Taglish)

1. **`EXPIRING_SOON`**:
   > `Hi {firstName}! Friendly reminder po from Epicenter Gym: mag-e-expire na po ang gym membership niyo on {expirationDate}. Tuloy-tuloy lang po para sa {goal} goal niyo - daan lang sa front desk anytime this week para makapag-renew. See you sa gym!`

2. **`RECENTLY_EXPIRED`**:
   > `Hi {firstName}! Na-miss ka na namin sa Epicenter Gym. Nag-expire na po ang membership niyo last {expirationDate}. Sayang po ang nasimulan niyo para sa {goal} - balik na po kayo this week, ready ang team tulungan kayo. Reply lang po if may questions!`

3. **`LOW_ATTENDANCE`**:
   > `Hi {firstName}! Kumusta po? Quick check-in lang from Epicenter Gym. Active pa po ang membership niyo at bihira namin kayong makita lately. Nandito lang po ang team kung kailangan niyo ng tulong sa {goal} routine niyo. Hope to see you sa gym this week!`

4. **Date Formatting in `CustomerCareService.interpolateScript()`**:
   - Format `YYYY-MM-DD` strings for `{expirationDate}`, `{trainingExpirationDate}`, and `{lastCheckInDate}` into readable dates (e.g. `Dec 9, 2026`) when interpolating SMS and Call scripts.

---

## 4. Files to Create / Modify (Upon Approval)

1. **Create `functions/src/customer-care-scheduler.ts`**:
   - Shared helper `generateWeeklyCustomerCareCampaigns(db)` with Manila-timezone date calculation, single-pass `members` + 30-day `attendance` query, idempotent deterministic IDs, batch writer, and notification dispatch.
   - Export `autoGenerateWeeklyCustomerCareCampaigns` (`schedule('0 17 * * 0').timeZone('Asia/Manila')`).
   - Export `runWeeklyCustomerCareCampaignsNow` (Admin/Manager `https.onCall` for manual testing).
2. **Modify `functions/src/index.ts`**:
   - Re-export `autoGenerateWeeklyCustomerCareCampaigns` and `runWeeklyCustomerCareCampaignsNow`.
3. **Modify `src/app/core/models/customer-care.model.ts`**:
   - Update `smsTemplateTaglish` for `EXPIRING_SOON`, `RECENTLY_EXPIRED`, and `LOW_ATTENDANCE`.
4. **Modify `src/app/core/services/customer-care.service.ts`**:
   - Format `YYYY-MM-DD` dates to readable `Mon D, YYYY` in `interpolateScript()`.
5. **Documentation & Session Context**:
   - Update `docs/project-analysis.md`, `docs/ai-session-context/ACTIVE_CONTEXT.md`, and `docs/ai-session-context/SESSION_LOG.md`.

---

## 5. Verification Plan

1. **Functions Build**: `npm --prefix functions run build` (TypeScript compile check).
2. **Angular Build**: `npm run build` (ensure zero template/TS errors).
3. **Deploy**: `firebase deploy --only functions:autoGenerateWeeklyCustomerCareCampaigns,functions:runWeeklyCustomerCareCampaignsNow,hosting:main`.
4. **Live Verification**: Confirm the scheduled function appears in Firebase Console / Cloud Scheduler (`0 17 * * 0`, `Asia/Manila`) and verify template interpolation in `/customer-care`.

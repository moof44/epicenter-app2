# Implementation Plan: Fix `Script error.` (Safari) & Harden Dexie `DatabaseClosedError` Resilience

## 1. Error Reports Analyzed

### Error 1 — `DatabaseClosedError` on `/dashboard`
- **Message**: `UnknownError Internal error opening backing store for indexedDB.open.`
- **Error Name**: `DatabaseClosedError`
- **Page URL**: `/dashboard`
- **Last Occurred**: `11/11/2026, 11:00:37 PM` (Severity: `ERROR`)
- **Browser**: Chrome 156 (Windows 10)
- **Root Cause**:
  1. Chromium failed to open the IndexedDB LevelDB backing store (multi-tab lock contention, temporary disk/profile lock, or corrupted backing store), which Dexie surfaced as `DatabaseClosedError`.
  2. This specific Firestore log occurred on `11/11/2026` — prior to commit `129f9e9` (`2026-12-10`), which hardened `ProductRepository`, `SyncEngineService`, and `GlobalErrorHandler` (downgrading `DatabaseClosedError` to `WARNING` with auto-reload recovery).
  3. **Remaining Codebase Gaps Identified**:
     - `MemberRepository.getMembersLive()` returned `of([])` on IndexedDB error instead of falling back to Firestore `collectionData`, which would leave Check-In Kiosk (`/attendance`) and `/dashboard` with an empty member list when IndexedDB is unavailable.
     - `MemberRepository.saveLocal()`, `removeLocal()`, and `clearLocal()` lacked `try/catch` guards around Dexie writes, allowing `DatabaseClosedError` to escape as unhandled rejections.

### Error 2 — `Script error.` on `/attendance`
- **Message**: `Script error.`
- **Error Name**: `Error`
- **Page URL**: `/attendance`
- **Last Occurred**: `11/7/2026, 4:15:20 PM` (Severity: `ERROR`)
- **Browser**: Safari 27.2 (macOS)
- **Stack Trace**: `r@https://epicenter-app.web.app/chunk-SGK5FIIP.js:4:21047`
- **Root Cause**:
  1. The application loads **no** third-party `<script>` tags (`src/index.html` and feature modules only bundle same-origin scripts and Google Fonts CSS).
  2. When a Safari browser extension, content blocker, password manager autofill script, or WebKit-injected cross-origin script throws an uncaught error, the HTML Same-Origin Policy redacts the `ErrorEvent` to `message: "Script error."`, `error: null`, `lineno: 0`.
  3. Angular's `provideBrowserGlobalErrorListeners()` (`src/app/app.config.ts`) catches this `window` `error` event, wraps the redacted message in `new Error('Script error.')` (producing the single-frame stack trace pointing at Angular's own listener `r`), and forwards it to `GlobalErrorHandler`.
  4. `GlobalErrorHandler` logged these non-actionable cross-origin browser-extension errors to Firestore `system_errors` as `ERROR`.

---

## 2. Proposed Changes

### 2.1 `src/app/core/handlers/global-error-handler.ts`
- Intercept opaque cross-origin `"Script error."` / `"Script error"` events before calling `errorLogger.logError()`, logging a diagnostic `console.warn` instead of polluting `system_errors`.

### 2.2 `src/app/core/repositories/member.repository.ts`
- In `getMembersLive()`, update `catchError` to fall back to live Firestore `collectionData(query(this.membersCollection, orderBy('name')), { idField: 'id' })` (with an inner `catchError(() => of([]))`), achieving full resilience parity with `ProductRepository.getProductsLive()`.
- Wrap `saveLocal()`, `removeLocal()`, and `clearLocal()` in `try/catch` blocks so Dexie `DatabaseClosedError` during optimistic local cache updates never surfaces as an unhandled rejection.

---

## 3. Verification Plan
1. Run `npm run build` (`gym-app`) and confirm zero errors.
2. Run `npx ng build members-portal` (`members-portal`) and confirm zero errors.
3. Audit changes to ensure zero impact on kiosk check-in, bookings, POS, or offline sync.

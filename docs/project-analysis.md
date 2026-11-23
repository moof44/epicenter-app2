# Epicenter Gym Management System — Full Project Analysis

> **Last Updated**: November 23, 2026  
> **Previous Revision**: April 12, 2026  
> **Scope**: Full-stack architecture of `gym-app`, `members-portal`, and Firebase `functions/`

---

## 1. Project Overview

Epicenter is a full-stack gym management and member engagement platform built as a multi-project **Angular 21** workspace backed by **Firebase** (Firestore, Auth, Hosting, Cloud Functions) and **Dexie.js** (IndexedDB offline-first caching).

### Applications

| App | Source Root | Hosting Target | Description |
|-----|-------------|----------------|-------------|
| **`gym-app`** | `src/` | `main` (`https://epicenter-app.web.app`) | Internal operations platform for Admins, Managers, Staff, Trainers, and Customer Care agents: dashboard, member management, kiosk check-in, POS & split payments, cash register shifts, inventory & purchase requests, bills/payables, commissions, financial health, workforce/HR/shift schedules, gamification economy admin, internal chat, notifications, audit/error logs, and Customer Care Call Center. |
| **`members-portal`** | `projects/members-portal/src/` | `portal` | Member-facing web portal: landing page, authentication, member dashboard, body progress tracking, attendance history, profile, workout notebook, gym schedule, daily quests, and gamification rewards ledger. |
| **`functions`** | `functions/src/` | Firebase Cloud Functions | Server-side privileged operations, Firestore triggers, scheduled jobs (daily summaries, monthly badges/ranks, weekly shift rollover, coin pool refresh), and gamification/voucher fulfillment. |

### Technology Stack & Architecture Summary

- **Frontend Framework**: Angular 21 (standalone components, no `NgModule`s, `inject()` DI, Signals + `@ngrx/signals` + RxJS Observables)
- **UI & Styling**: Angular Material 21 (MDC), Tailwind CSS 3.4, CSS Custom Properties Design Token System ([`docs/DESIGN_SYSTEM_TOKENS.md`](DESIGN_SYSTEM_TOKENS.md)), ApexCharts (`ng-apexcharts`)
- **Local-First / Offline Sync**: Dexie.js 4.4 (IndexedDB repositories for `members` and `products`, mutation outbox model) — see [`docs/DEXIE_OFFLINE_SYNC_MASTER.md`](DEXIE_OFFLINE_SYNC_MASTER.md)
- **Backend**: Firebase 12 / `@angular/fire` 21, Cloud Firestore, Firebase Auth (email/password + custom role claims), Firebase Cloud Functions (35 exported functions)
- **Testing & Quality**: Vitest 4 (`@angular/build:unit-test`), ESLint (`angular-eslint`), Husky + `lint-staged`, Prettier

---

## 2. Routing Architecture

### 2.1 `gym-app` Top-Level Routes (`src/app/app.routes.ts`)

All authenticated routes use `authGuard`. Role-restricted routes additionally use `roleGuard` with `data.roles` (`ADMIN`, `MANAGER`, `STAFF`, `TRAINER`, `CUSTOMER_CARE`). All feature routes are lazy-loaded.

| Route | Component / Module | Allowed Roles |
|-------|-------------------|---------------|
| `/` | Redirect → `/dashboard` | Authenticated |
| `/dashboard` | `DashboardComponent` | All Authenticated |
| `/login` | `LoginComponent` | Public |
| `/members` | `MemberList` | `ADMIN`, `MANAGER`, `STAFF`, `TRAINER` |
| `/members/add`, `/members/edit/:id` | `MemberForm` | `ADMIN`, `MANAGER`, `STAFF` |
| `/members/:id/progress`, `/progress/new`, `/progress/edit/:entryId` | `ProgressDashboard`, `ProgressForm` | `ADMIN`, `MANAGER`, `STAFF`, `TRAINER` |
| `/attendance` | `AttendanceLayout` (Kiosk, Active Sessions, History) | `ADMIN`, `MANAGER`, `STAFF`, `TRAINER` |
| `/store/**` | `storeRoutes` (see §2.2) | Varies |
| `/store/redemption-history` | `RedemptionHistoryComponent` | `ADMIN`, `MANAGER` |
| `/customer-care/**` | `customerCareRoutes` (see §2.3) | `ADMIN`, `MANAGER`, `CUSTOMER_CARE` |
| `/economy` | `GamificationAdmin` | `ADMIN`, `MANAGER` |
| `/users` | `UserListComponent` | `ADMIN`, `MANAGER` |
| `/users/:id/profile` | `UserProfileComponent` | `ADMIN`, `MANAGER` |
| `/profile` | `UserProfileComponent` | All Authenticated |
| `/staff-kiosk` | `StaffKioskComponent` | Public / Kiosk |
| `/staff-attendance` | `StaffAttendanceAdminComponent` | `ADMIN`, `MANAGER` |
| `/staff-attendance/my-history` | `MyAttendanceHistoryComponent` | All Authenticated |
| `/shift-schedules` (alias `/schedules`) | `ShiftSchedulesComponent` | All Authenticated |
| `/reports` | `ReportsDashboardComponent` | `ADMIN`, `MANAGER` |
| `/chat/search` | `ChatSearchComponent` | All Authenticated |
| `/notifications` | `NotificationsComponent` | All Authenticated |
| `/audit-log` | `AuditLogComponent` | `ADMIN` |
| `/error-logs` | `ErrorLogsComponent` | `ADMIN` |
| `/settings` | `GeneralSettingsComponent` | `ADMIN` |

### 2.2 `gym-app` Store Sub-Routes (`src/app/features/store/store.routes.ts`)

| Sub-Route (`/store/...`) | Component | Allowed Roles |
|--------------------------|-----------|---------------|
| `pos` (default) | `POS` | `ADMIN`, `MANAGER`, `STAFF` |
| `manage` | `ProductManagement` | `ADMIN`, `MANAGER` |
| `history` | `TransactionHistory` | `ADMIN`, `MANAGER`, `STAFF` |
| `cash` | `CashManagement` | `ADMIN`, `MANAGER`, `STAFF` |
| `payables` | `BillsPayablesComponent` | `ADMIN`, `MANAGER` |
| `commissions` | `CommissionCenter` | `ADMIN`, `MANAGER`, `STAFF`, `TRAINER` |
| `financial-health` | `FinancialHealthComponent` | `ADMIN`, `MANAGER` |
| `stock-take` | `StockTakeComponent` | `ADMIN`, `MANAGER` |
| `restock` | `PurchaseEntryComponent` | `ADMIN`, `MANAGER` |
| `purchases` | `PurchaseHistoryComponent` | `ADMIN`, `MANAGER` |
| `purchase-requests` | `PurchaseRequestListComponent` | `ADMIN`, `MANAGER`, `STAFF`, `TRAINER` |
| `inventory-history` | `InventoryHistoryComponent` | `ADMIN`, `MANAGER` |
| `stats` | `SalesAnalytics` | `ADMIN` |
| `reports` | `ShiftHistory` | `ADMIN` |
| `sales-by-user` | `SalesByUserComponent` | `ADMIN` |
| `monthly-sales` | `MonthlySalesReport` | `ADMIN` |

### 2.3 `gym-app` Customer Care Sub-Routes (`src/app/features/customer-care/customer-care.routes.ts`)

| Sub-Route (`/customer-care/...`) | Component | Allowed Roles |
|----------------------------------|-----------|---------------|
| `` (index) | `CampaignHubComponent` | `ADMIN`, `MANAGER`, `CUSTOMER_CARE` |
| `create` | `CampaignCreatorComponent` | `ADMIN`, `MANAGER` |
| `campaigns/:id` | `CallingWorkspaceComponent` | `ADMIN`, `MANAGER`, `CUSTOMER_CARE` |
| `campaigns/:id/report` | `CampaignReportComponent` | `ADMIN`, `MANAGER`, `CUSTOMER_CARE` |

### 2.4 `members-portal` Routes (`projects/members-portal/src/app/app.routes.ts`)

| Route | Component | Guard |
|-------|-----------|-------|
| `/` | `HomeComponent` | `redirectIfLoggedInGuard` |
| `/login` | `LoginComponent` | `redirectIfLoggedInGuard` |
| `/dashboard/home` | `DashboardHomeComponent` | `authGuard` |
| `/dashboard/progress` | `ProgressComponent` | `authGuard` |
| `/dashboard/attendance` | `AttendanceComponent` | `authGuard` |
| `/dashboard/profile` | `ProfileComponent` | `authGuard` |
| `/dashboard/workout` | `WorkoutNotebookComponent` | `authGuard` |
| `/dashboard/schedule` | `GymScheduleComponent` | `authGuard` |
| `/dashboard/quests` | `DailyQuestsComponent` | `authGuard` |
| `/dashboard/rewards` | `GamificationLedger` | `authGuard` |

---

## 3. Core Services, Repositories & State (`gym-app`)

> **Note**: The legacy `StoreService` monolith has been completely retired and replaced by focused domain services (`ProductService`, `InventoryService`, `CheckoutService`, `TransactionService`, `DailySalesService`, `FinancialAnalyticsService`) and `CartStore`.

### 3.1 Dexie.js Offline Repositories (`src/app/core/repositories/`)
- `member.repository.ts` — IndexedDB cache and `liveQuery` streams for member records.
- `product.repository.ts` — IndexedDB cache and `liveQuery` streams for store products.

### 3.2 Signal Store (`src/app/core/store/`)
- `cart.store.ts` — `@ngrx/signals` singleton store managing POS cart items, price overrides, totals, and item counts.

### 3.3 Core Services (`src/app/core/services/`)

| Domain | Services |
|--------|----------|
| **Auth & Users** | `auth.service.ts` (Firebase Auth, role claims, active-staff protection, emergency logout), `user.service.ts`, `idle-redirect.service.ts` |
| **Members & Progress** | `member.service.ts` (CRUD, renewals, duplicate detection & merge), `progress.service.ts`, `badge.service.ts` |
| **Attendance & Kiosk** | `attendance.service.ts` (member check-in/out, locker tracking), `staff-attendance.service.ts` (staff kiosk & attendance admin) |
| **POS, Store & Inventory** | `checkout.service.ts` (atomic checkout & split payments), `transaction.service.ts`, `product.service.ts`, `inventory.service.ts`, `discount.service.ts`, `purchase.service.ts`, `purchase-request.service.ts` |
| **Cash & Finance** | `cash-register.service.ts` (shift open/close, stale-shift protection, float/expenses, void sync), `daily-sales.service.ts`, `payables.service.ts`, `commission.service.ts`, `financial-analytics.service.ts` |
| **Workforce & HR** | `shift-schedule.service.ts`, `staff-activity.service.ts`, `staff-records.service.ts`, `incident.service.ts` |
| **Customer Care** | `customer-care.service.ts` (call campaigns, local member filtering, 30-day attendance aggregation, call logging, campaign deletion) |
| **Reporting & Export** | `reports.service.ts`, `report.state.service.ts` (cached report streams), `report-ai-export.service.ts` |
| **Communication & System** | `chat.service.ts`, `notification.service.ts`, `settings.service.ts`, `error-logger.service.ts` |

### 3.4 Data Models (`src/app/core/models/`)
22 TypeScript model files covering all Firestore collections:
`attendance`, `badge`, `cash-register`, `chat`, `commission`, `customer-care`, `discount`, `financial-health`, `incident`, `measurement`, `member`, `outbox`, `outflow`, `purchase-request`, `purchase`, `settings`, `shift-schedule`, `staff-attendance`, `staff-records`, `store`, `system-error`, `user`.

---

## 4. Firebase Cloud Functions (`functions/src/`)

### 4.1 `functions/src/index.ts` (Operations, Portal, HR & Reporting)

| Category | Exported Functions |
|----------|--------------------|
| **Staff Account Management** | `createStaffAccount`, `updateStaffAccount`, `toggleStaffStatus`, `emergencyLogoutAll` |
| **Member Portal Lifecycle** | `onMemberCreatedAutoPortal`, `onMemberUpdatedAutoPortal`, `createMemberPortalAccount`, `generatePortalLoginToken`, `deactivateMemberPortalAccount`, `reactivateMemberPortalAccount`, `resetMemberPortalAccount` |
| **Progress & Measurements** | `uploadMemberProgressScan`, `onMeasurementWrite`, `syncAllMembersProgressScans` |
| **POS, Shifts & Attendance Triggers** | `onTransactionCreated`, `onTransactionUpdated`, `onShiftCreated`, `onShiftUpdated`, `onStaffAttendanceAdjustment`, `onMemberCheckInNotification` |
| **Scheduled & Maintenance Jobs** | `onDailySummaryReport` (daily 21:00), `processMonthlyBadgesAndRanks` (1st of month 00:05), `retroactivelyProcessAllBadges`, `autoRolloverWeeklyShiftSchedule`, `purgeLegacyNotificationAndChatSpam` |

### 4.2 `functions/src/gamification.ts` (Economy & Rewards)

| Category | Exported Functions |
|----------|--------------------|
| **Coin Earning Triggers** | `onAttendanceCreatedGamification`, `onMemberCreatedGamification`, `onMemberUpdatedGamification`, `onWorkoutLogCreatedGamification`, `onSomaticAssessmentGamification`, `onPurchaseCreatedGamification` |
| **Reward Store & Vouchers** | `purchaseStoreReward`, `fulfillRedemptionVoucher`, `cancelRedemptionVoucher` |
| **Scheduled Economy** | `refreshGlobalCoinPool` (1st of month 00:00) |

---

## 5. Key Documentation Index

- **AI Context & Continuity**: [`AI_INDEX.md`](../AI_INDEX.md), [`docs/ai-session-context/ACTIVE_CONTEXT.md`](ai-session-context/ACTIVE_CONTEXT.md), [`docs/ai-session-context/SESSION_LOG.md`](ai-session-context/SESSION_LOG.md), [`docs/ai-session-context/BACKLOG_AND_PENDING.md`](ai-session-context/BACKLOG_AND_PENDING.md)
- **Governance & Rules**: [`.agents/AGENTS.md`](../.agents/AGENTS.md)
- **Design System**: [`docs/DESIGN_SYSTEM_TOKENS.md`](DESIGN_SYSTEM_TOKENS.md)
- **Offline Sync Architecture**: [`docs/DEXIE_OFFLINE_SYNC_MASTER.md`](DEXIE_OFFLINE_SYNC_MASTER.md) & [`docs/dexie-architecture/`](dexie-architecture/)
- **Customer Care & AI Call Center**: [`docs/AI_CALL_CENTER_GUIDE.md`](AI_CALL_CENTER_GUIDE.md), [`docs/customer-care-campaign-deletion-plan.md`](customer-care-campaign-deletion-plan.md)
- **Desktop Launchers**: [`docs/desktop-shortcuts-specs.md`](desktop-shortcuts-specs.md)

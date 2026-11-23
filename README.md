# Epicenter Gym Management System

A full-stack gym operations and member engagement platform built with **Angular 21**, **Firebase** (Firestore, Auth, Hosting, Cloud Functions), **Dexie.js** (IndexedDB offline-first sync), **Angular Material 21**, and **Tailwind CSS**.

---

## Applications in This Workspace

| Application | Source Path | Dev Port | Purpose |
|-------------|-------------|----------|---------|
| **Gym App (`gym-app`)** | `src/` | `4200` | Staff, Manager, Admin, Trainer & Customer Care operations: Dashboard, Members & Progress, Kiosk Check-In, POS & Split Payments, Cash Register Shifts, Inventory & Purchase Orders/Requests, Bills/Payables, Commissions, Financial Health, Workforce/HR & Shift Schedules, Gamification Economy Admin, Customer Care Call Center, Internal Chat, Notifications, and Audit/Error Logs. |
| **Members Portal (`members-portal`)** | `projects/members-portal/` | `4300` | Member-facing web app: Home, Login, Dashboard, Body Progress, Attendance History, Profile, Workout Notebook, Gym Schedule, Daily Quests, and Gamification Rewards Ledger. |
| **Cloud Functions (`functions`)** | `functions/src/` | — | Firebase Cloud Functions for staff/portal account management, Firestore triggers, scheduled reporting/badges/shift rollover, and gamification coin/voucher fulfillment. |

---

## Quick Launchers (Windows Desktop Shortcuts)

For 1-click startup without using the terminal:
- **Gym App**: Starts on port `4200` (or next free port) and opens the browser.
- **Members Portal**: Starts on port `4300` (or next free port) and opens the browser.

To generate or re-deploy the desktop shortcuts:
```powershell
powershell -ExecutionPolicy Bypass -File scripts/deploy-shortcuts.ps1
```
See [`docs/desktop-shortcuts-specs.md`](docs/desktop-shortcuts-specs.md) for details.

---

## Common CLI Commands

| Task | Command |
|------|---------|
| Serve Gym App locally | `npm start` (or `npx ng serve`) |
| Serve Members Portal locally | `npm run start:members` |
| Build Gym App (production) | `npm run build` |
| Build Members Portal (production) | `npm run build:members` |
| Run unit tests (Vitest) | `npm test` |
| Run unit tests with coverage | `npm run test:coverage` |
| Lint workspace | `npm run lint` |

---

## Documentation Map

- **Full Project Analysis & Architecture**: [`docs/project-analysis.md`](docs/project-analysis.md)
- **AI Context Hub & Session Continuity**: [`AI_INDEX.md`](AI_INDEX.md), [`docs/ai-session-context/ACTIVE_CONTEXT.md`](docs/ai-session-context/ACTIVE_CONTEXT.md)
- **Engineering & UI Governance**: [`.agents/AGENTS.md`](.agents/AGENTS.md)
- **Design System & CSS Tokens**: [`docs/DESIGN_SYSTEM_TOKENS.md`](docs/DESIGN_SYSTEM_TOKENS.md)
- **Dexie.js Offline Sync Architecture**: [`docs/DEXIE_OFFLINE_SYNC_MASTER.md`](docs/DEXIE_OFFLINE_SYNC_MASTER.md)
- **Customer Care & AI Call Center Guide**: [`docs/AI_CALL_CENTER_GUIDE.md`](docs/AI_CALL_CENTER_GUIDE.md)

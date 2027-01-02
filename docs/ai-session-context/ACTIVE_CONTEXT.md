# Active Context & Current State

> **Last Updated**: 2027-01-02 01:12 PM  
> **Status**: Healthy / Build Verified — Completed all Phase 0 code & config prerequisites (`0.1` transactional `DO_NOT_CONTACT` opt-out persistence on `members/{memberId}`, `0.2` committed `firestore.rules` locking down `sms_*` & `call_campaigns*` and wired into `firebase.json`, `0.3` GSM-7 emoji-free SMS templates across all 10 presets). Ready to deploy `firestore:rules` + `hosting:main` and begin Phase 1 hardware pilot (`0.4`).  
> **Active Milestone**: Customer Care Two-Way SMS Bridge — Phase 0 Complete, Ready for Deploy & Phase 1 Pilot (`docs/sms-bridge-implementation-plan.md`)

---

## 1. Current Application Status

- **Gym App (`gym-app`)**:
  - Live in Production: **`https://epicenter-app.web.app`**.
  - Local Dev Server: Port 4200.
  - Core features: POS, Kiosk check-in, Attendance, Shifts, Cash management, Reports, and **Customer Care Call Center (`/customer-care`)**.

- **Members Portal (`projects/members-portal`)**:
  - Independent Angular project sharing backend and types.
  - Build status: Clean.

---

## 2. Recent Major Changes

1. **Deleted Two Requested Call Campaigns from Firestore**:
   - Permanently removed `Recently Expired Membership (1-30 Days)` (`edHzZsJCrkMT4sDcYofd`, 7 items) and `Expiring Gym Membership (1-7 Days)` (`ryv4tkfbz5k32G7mYe1E`, 12 items) along with all their associated `call_campaign_items` documents.
   - Retained `Long Expired Win-Back (> 30 Days)` (`MOjK8ANJHBgig5ZFVBmV`, 106 members).

2. **Added Self-Service Call List Deletion (`CustomerCareService.deleteCampaign`)**:
   - Added `deleteCampaign(campaignId: string)` to `CustomerCareService` to batch-delete all associated `call_campaign_items` and the parent `call_campaigns/{campaignId}` document.
   - Added a Delete Call List button (`.btn-delete-circle`) with a confirmation dialog (`ConfirmationDialog`) to each campaign card in `CampaignHubComponent` (Active & Archived tabs) and in `CallingWorkspaceComponent` header actions for Admin/Manager users.
   - Documented in [`docs/customer-care-campaign-deletion-plan.md`](../customer-care-campaign-deletion-plan.md).

3. **Fixed `LOW_ATTENDANCE` & Active Subscription Filtering (`CustomerCareService.filterMembersLocally`)**:
   - Fixed `filterMembersLocally()` so `'Active'` subscription status strictly requires an unexpired `m.membershipExpiration` (`>= today`, currently 37 members) rather than `m.membershipStatus === 'Active'` (552 directory records) or falling back to `m.expiration` (1-year registration).
   - Added 30-day attendance aggregation (`checkInsLast30Days` and `lastCheckInDate`) in `filterMembersLocally()` to enforce `checkInsLast30DaysMax` (reducing `LOW_ATTENDANCE` from 552 records to the **6** genuinely active members who visited `<= 2` times in the last 30 days).

---

## 3. Immediate Next Steps / In Progress

- **Project analysis (2027-01-02, Claude Opus 5.6) - fix before SMS Phase 1**: offline POS sales are dropped on reconnect (`SyncEngineService.defaultProcessItem` only handles `CHECKIN`), and the default `ng test` run does not compile. Details in `BACKLOG_AND_PENDING.md` section 1. Also review data privacy of tracked report exports with the owner.

- **SMS Bridge Phase 0 Complete (2027-01-02)**: Completed `0.1` (opt-outs + transactional stats), `0.2` (created `firestore.rules` & wired into `firebase.json` — ready to deploy via `npx firebase-tools deploy --only firestore:rules`), and `0.3` (pure GSM-7 SMS templates). Next: deploy `firestore:rules` + `hosting:main`, then owner preps dedicated Android phone + gym SIM (`0.4`) for Phase 1 two-week pilot.
- Optional data cleanup: Merge 3 duplicate member profiles discovered in October (`Hannah Grace Laguda`, `Ezra Agustin`, `Adrian L. Mendoza`) and populate missing `membershipExpiration` (`2026-11-26`) on `Angeline Reyes` (`UMZTksizaMx3OeXJ6G8o`).

# Active Context & Current State

> **Last Updated**: 2027-01-02 09:08 AM  
> **Status**: Healthy / Ready for Testing & Deployment — Implemented 3-Week Fair Shift Auto-Scheduler (5/5/4 equal 14-shift 3-week rotation, soft-constraint DP solver, Rotation Pool config modal, non-negotiable Pinned Leave days, 3-Week Fairness Monitor, and upgraded Saturday 6:00 AM PHT `autoRolloverWeeklyShiftSchedule` Cloud Function). All builds (`functions`, `gym-app`, `members-portal`) and solver tests passed.  
> **Active Milestone**: 3-Week Fair Shift Auto-Scheduler & Weekly Self-Correction (Built & Verified)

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

- Optional data cleanup: Merge 3 duplicate member profiles discovered in October (`Hannah Grace Laguda`, `Ezra Agustin`, `Adrian L. Mendoza`) and populate missing `membershipExpiration` (`2026-11-26`) on `Angeline Reyes` (`UMZTksizaMx3OeXJ6G8o`).

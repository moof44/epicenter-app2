# Implementation Plan: Call List (Campaign) Deletion in Customer Care Hub

> **Date**: November 17, 2026  
> **Target Application**: `gym-app` (`/customer-care`)  
> **Status**: Implemented  

---

## 1. Objective

1. **Immediate Data Cleanup**: Permanently delete the two unwanted call campaigns (`Recently Expired Membership (1-30 Days)` [`edHzZsJCrkMT4sDcYofd`] and `Expiring Gym Membership (1-7 Days)` [`ryv4tkfbz5k32G7mYe1E`]) and all of their child `call_campaign_items` documents from Firestore, leaving only `Long Expired Win-Back (> 30 Days)` (`MOjK8ANJHBgig5ZFVBmV`).
2. **Self-Service Call List Deletion UI**: Enable Admin and Manager users (`isManagerOrAdmin`) to delete any call list directly from the UI (both in the **Customer Care Hub** cards on Active/Archived tabs and inside the **Calling Workspace** / **Campaign Report** headers) with a confirmation dialog and cascading cleanup of `call_campaign_items`.

---

## 2. Architecture & Data Integrity

### Cascading Batch Deletion (`CustomerCareService.deleteCampaign`)
- **File**: `src/app/core/services/customer-care.service.ts`
- **Behavior**:
  1. Queries `call_campaign_items` where `campaignId == campaignId`.
  2. Chunks deletions into Firestore `writeBatch` instances (max 490 operations per batch to stay safely below the 500-write Firestore batch limit).
  3. Deletes all matching `call_campaign_items` documents and the parent `call_campaigns/{campaignId}` document.

### UI Integration & Confirmation Guard
- **Files**:
  - `src/app/features/customer-care/pages/campaign-hub/campaign-hub.component.ts`
  - `src/app/features/customer-care/pages/campaign-hub/campaign-hub.component.html`
  - `src/app/features/customer-care/pages/campaign-hub/campaign-hub.component.scss`
  - `src/app/features/customer-care/pages/calling-workspace/calling-workspace.component.ts`
  - `src/app/features/customer-care/pages/calling-workspace/calling-workspace.component.html`
  - `src/app/features/customer-care/pages/calling-workspace/calling-workspace.component.scss`
- **Design & Accessibility Compliance**:
  - Uses existing `ConfirmationDialog` (`src/app/shared/components/confirmation-dialog/confirmation-dialog.component.ts`) to prevent accidental deletion.
  - Uses strictly defined CSS Custom Properties (`var(--color-app)`, `var(--color-border)`, `var(--color-rose-danger)`, `var(--color-danger-dim)`, `var(--radius-xl)`, `var(--height-control-md)`) with 44px minimum touch target for 4-screen responsive compliance.

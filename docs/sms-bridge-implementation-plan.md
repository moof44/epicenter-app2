# Epicenter Two-Way SMS Bridge — Final Implementation Plan (v2)

> **Status**: Approved & Ready for Phase 0 Execution  
> **Created**: 2027-01-02  
> **Revised**: 2027-01-02 (Incorporated 2nd-opinion architecture review from [`docs/sms-bridge-claude-review.md`](./sms-bridge-claude-review.md))  
> **Target Modules**:  
> - `src/app/features/customer-care/` (Angular Web App — Opt-out fix, GSM-7 templates, SMS Inbox & Campaign Bridge)  
> - `functions/src/` (Firebase Cloud Functions — `queueSms` callable, gateway sender, signed webhook receiver, opt-out guard)  
> - `firestore.rules` & `firestore.indexes.json` (Committed & tested security rules + indexes)  
> **Production Project**: `epicenter-app` (`https://epicenter-app.web.app`)

---

## 1. Confirmed Architecture & Decisions

| Decision | Final Choice | Rationale |
|---|---|---|
| **Bridge Hardware** | **Dedicated cheap Android phone + dedicated gym SIM** (RCS turned **OFF**) | Protects owner's personal SIM/bank OTPs, prevents locking members onto owner's personal number, avoids RCS invisibility, and stays plugged in at the gym. |
| **Android Gateway App** | Open-source **[SMS Gateway for Android](https://docs.sms-gate.app/)** (Apache 2.0) | Eliminates custom Kotlin app & APK signing/verification maintenance; supports priority replies, random delays, caps, TTL, SIM selection, and signed webhooks out of the box. |
| **Relay / Cloud Mode** | **Public Cloud with End-to-End Encryption** | ₱0 cost, 5-minute setup; Firestore `sms_queue` remains the source of truth so we can self-host or swap providers later. |
| **Inbox Operators** | **`ADMIN` only** for now | Owner monitors real member reply patterns during pilot and initial rollout before expanding to `MANAGER` / `CUSTOMER_CARE` / `STAFF`. |
| **Reply Assistance** | **8–10 Saved Replies** first (defer Gemini AI until reply volume justifies it) | ₱0 cost, zero price-hallucination risk, instant 1-tap Taglish replies. |
| **Contacts Sync** | **Cut automated Google Contacts sync** (optional `.vcf` download later if ever needed) | Unnecessary on a dedicated gym phone; web inbox displays member names directly. |

---

## 2. Critical Fixes & Safeguards Incorporated

1. **Opt-Out Persistence (`DO_NOT_CONTACT`)**: Fix `CustomerCareService.logCallOutcome()` so marking a member `DO_NOT_CONTACT` writes the `do_not_contact` tag onto `members/{memberId}` (not just the campaign item). Enforce opt-out checks **both** when queueing and immediately before sending.
2. **Server-Side Queueing Only**: Browsers never write directly to `sms_queue`. All sends go through a callable Cloud Function (`queueSms`) that accepts `memberId`, looks up the member's phone on the server, verifies role (`ADMIN`), checks `do_not_contact`, and enforces caps/quiet hours.
3. **Shared Phone Numbers (`memberIds: []`)**: Conversations keyed by normalized phone (`09XXXXXXXXX`) store `memberIds: string[]` (not a single `memberId`) because multiple family/couple member records share one number.
4. **Transactional Campaign Stats**: Update `call_campaigns/{id}.stats` using Firestore transactions / `FieldValue.increment()` so concurrent `TEXT_SENT` updates never overwrite staff call outcomes.
5. **No Silent Duplicate Retries (`UNKNOWN` State)**: Jobs stuck in `SENDING` after a crash transition to `UNKNOWN` (never auto-retried); Admin decides whether to resend.
6. **Accurate Pacing, Expiry & Quiet Hours**:
   - Bulk sends respect `30/hr` and `150/day` caps + randomized `20–40s` delay + Quiet Hours (`21:00–07:00 Asia/Manila`).
   - Batch preview displays real finish time dominated by the hourly cap (e.g., 106 members ≈ ~3.5 hours) and sets per-campaign `expiresAt` so jobs never silently expire mid-campaign.
   - Live inbox replies use priority `100+` to bypass bulk delays.
7. **GSM-7 Clean Templates (No Emojis / No Links)**: Remove emojis and em-dashes from `CAMPAIGN_GOAL_PRESETS` (keeping messages to 2–3 GSM-7 segments) and avoid URLs due to Philippine telco link-blocking rules.
8. **Committed Firestore Security Rules**: Export, commit, and verify `firestore.rules` before launching any SMS collection.

---

## 3. Phased Execution Plan

### Phase 0: Prerequisites *(No SMS Bridge Code Yet)*
- [x] **0.1 Fix Opt-Out Persistence**: Updated `CustomerCareService.logCallOutcome()` to run inside `runTransaction`, atomically updating `call_campaigns/{id}.stats` and persisting `'do_not_contact'` onto `members/{memberId}.tags` (plus `smsOptOutAt` / `smsOptOutBy` and immediate Dexie cache sync). Also upgraded `updateItemPriority()` to `runTransaction` + `increment()`.
- [x] **0.2 Export & Commit Firestore Security Rules**: Verified live rules were wide-open (`allow read, write: if true;`). Created `firestore.rules` and wired it into `firebase.json` — strictly locking down `sms_queue`, `sms_conversations`, `sms_bridge_devices`, `sms_config` (`ADMIN` read / Cloud Functions write-only) and `call_campaigns` / `call_campaign_items` (`ADMIN`/`MANAGER`/`CUSTOMER_CARE`) while preserving legacy collections so `/staff-kiosk`, POS, and Members Portal do not break. Ready to deploy via `npx firebase-tools deploy --only firestore:rules`.
- [x] **0.3 Clean SMS Templates (GSM-7 Safe)**: Removed all emojis and em-dashes from `CAMPAIGN_GOAL_PRESETS` in `src/app/core/models/customer-care.model.ts` (verified `Non-ASCII count: 0` across all 10 presets; 186–258 chars / 2 GSM-7 segments).
- [ ] **0.4 Hardware Prep (Owner)**: Acquire/prepare a dedicated cheap Android phone + registered gym SIM, turn **RCS chat OFF** in Google Messages, disable battery optimization, and keep plugged in on gym Wi-Fi.

---

### Phase 1: Two-Week Live Pilot *(Zero Custom App Code)*
- [ ] **1.1 Gateway Setup**: Install [SMS Gateway for Android](https://docs.sms-gate.app/) on the dedicated gym phone, enable **Cloud mode + End-to-End Encryption**, and configure random delay + hourly/daily limits.
- [ ] **1.2 Controlled Pilot**: Send **10–20 real reminders/day** from the gateway dashboard (strictly excluding `do_not_contact` members).
- [ ] **1.3 Track Go/No-Go Metrics**:
  - Delivery rate (Target: **≥ 95%**)
  - Member reply rate & missed replies (Target: **0 missed replies**)
  - Phone uptime / disconnects
  - Any telco warning or throttling
- **Go/No-Go Gate**: Proceed to Phase 2 if ≥ 95% delivered, 0 missed replies, and 0 telco warnings. If very few members reply, evaluate one-way paid SMS (e.g., Semaphore) instead.

---

### Phase 2: Thin Epicenter Web & Cloud Functions Integration
- [ ] **2.1 Backend (`functions/src/sms-bridge.ts`)**:
  - `queueSms` (`https.onCall`, `ADMIN`-only): Validates `memberId`, checks `do_not_contact`, calculates GSM-7 segments, writes `sms_queue` (`provider: 'SMS_GATE_ANDROID'`), and dispatches to the encrypted gateway API.
  - `smsGatewayWebhook` (`https.onRequest`): Verifies webhook signature, deduplicates by message ID, updates `sms_queue` (`SENT` / `DELIVERED` / `FAILED`), logs `TEXT_SENT` on `call_campaign_items` transactionally, and stores `INBOUND` replies in `sms_conversations/{normalizedPhone}/messages` (resolving `memberIds: []`, dropping unknown non-member senders, and auto-blocking exact `STOP` opt-outs in code).
  - Bridge heartbeat / last-seen alert when the phone goes quiet during gym hours.
- [ ] **2.2 Web UI (`/customer-care/sms`, `ADMIN`-only initially)**:
  - Strictly compliant with `docs/DESIGN_SYSTEM_TOKENS.md`, Zero-Black-Text dark contrast, and 4-Screen Responsive Layout (Mobile `<640px`, Tablet Portrait `640–768px`, Tablet Landscape `769–1024px`, Desktop `>1024px`).
  - Simple 2-pane layout: **Conversations List** (with member badges + multi-member disambiguation) + **Active Thread** with **8–10 Saved Replies** (rates, hours, location, GCash, freeze policy) + **Bridge Status** pill.
  - Add **"Send via Bridge"** button in `CallingWorkspaceComponent` while keeping the existing native `sms:` link as fallback.

---

### Phase 3: Safe Bulk Campaign Sending
- [ ] **3.1 Bulk Queue Callable & Preview Dialog**:
  - Preview modal showing recipient count, excluded `do_not_contact` count, GSM-7 segment count, **accurate finish time** (based on `30/hr` cap), and per-campaign `expiresAt`.
  - Pause, Resume, and Cancel controls for active bulk batches, plus `UNKNOWN` state review for crashed sends.

---

### Phase 4: Deferred Enhancements *(Only If Pilot Data Justifies)*
- [ ] **Gemini AI Reply Suggestions**: Model name stored in Firestore config (avoiding deprecated models), editable gym knowledge base, and price/number guardrail validation.
- [ ] **`.vcf` Contacts Export**: 1-click download in web app if owner ever wants member names on their personal phone.
- [ ] **Paid SMS Fallback (`SEMAPHORE` / `PHILSMS`)**: Wired to the same `sms_queue` contract for one-way reminders if a SIM is ever blocked.
- [ ] **Role Expansion**: Open `/customer-care/sms` to `MANAGER`, `CUSTOMER_CARE`, or front-desk `STAFF` with conversation assignment (`assignedTo`) and response targets.

---

## 4. Verification Plan

1. **Phase 0**: `npx ng build` + `npx ng build members-portal` + `npm --prefix functions run build` all pass with 0 errors; marking `DO_NOT_CONTACT` in `/customer-care` verified to add `do_not_contact` tag on `members/{memberId}`.
2. **Phase 1**: 2-week pilot log meets Go/No-Go criteria (≥ 95% delivery, 0 missed replies, 0 telco warnings).
3. **Phase 2–3**: End-to-end test with a test member number (outbound send, `SENT`/`DELIVERED` webhook, inbound reply, exact `STOP` auto-opt-out, shared-number display, and 4-screen responsive check).

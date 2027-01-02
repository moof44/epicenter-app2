# 2nd-Opinion Architecture Review Brief — Epicenter Two-Way SMS Bridge

> **Purpose**: Independent senior-architect review of `docs/sms-bridge-implementation-plan.md` before Phase 1 implementation begins.  
> **Created**: 2027-01-02  
> **Full Implementation Plan**: [`docs/sms-bridge-implementation-plan.md`](./sms-bridge-implementation-plan.md)

---

## 1. System Context

- **Stack**: Angular 19+ web app (`gym-app`) + Firebase (Firestore, Firebase Auth with custom role claims `ADMIN`, `MANAGER`, `CUSTOMER_CARE`, `STAFF`, `TRAINER`, and Firebase Cloud Functions on Node 22).
- **Scale**: ~550 total registered members (~40–100 active or recently expired at any given time).
- **Existing Feature**: Call Center & Care module (`/customer-care`) generates weekly call/SMS campaigns (`EXPIRING_SOON`, `RECENTLY_EXPIRED`, `LOW_ATTENDANCE`) via `functions/src/customer-care-scheduler.ts`. Currently, texting uses `window.open('sms:...')` links in `CallingWorkspaceComponent`, requiring manual tapping.
- **Goal**:
  1. Automate outbound SMS (single + bulk) and capture two-way member replies using **the owner's personal Android phone SIM card** (uses unli-text, ₱0/SMS).
  2. Monitor bridge health, view two-way member conversations, and send replies directly from the Epicenter web app (`/customer-care/sms`), while the Android app executes the actual SIM send.
  3. Sync active & recently expired members to the owner's **Google Contacts** (checking if the contact already exists first before adding) so caller ID and native SMS show member names cleanly.
  4. Provide **AI-suggested Taglish replies** (human-in-the-loop) inside the web inbox.
- **Dev Environment**: Windows PC with Java installed, no local Android SDK yet (planning to build APKs via GitHub Actions CI).

---

## 2. Proposed Architecture Summary (4 Phases)

1. **Firestore & Cloud Functions (Backend)**:
   - Single compact document `system/member_phone_index` (~42 KB) auto-maintained by a Firestore trigger on `/members/{memberId}` so the Android app does 1 read on startup instead of 550+ reads and gets instant offline `O(1)` Member-Only filtering.
   - Provider-agnostic `sms_queue` (`QUEUED → CLAIMED → SENDING → SENT → DELIVERED / FAILED`) with Firestore transaction claiming (prevents duplicate sends), `HIGH` priority for live web replies vs `NORMAL` for bulk campaigns, 24h TTL, and automatic logging to `call_campaign_items` as `TEXT_SENT`.
   - `sms_conversations/{normalizedPhone}` + `messages` subcollection for two-way chat threads.
   - Dedicated least-privilege Firebase Auth role `SMS_BRIDGE` for the Android app (secure for future migration to a dedicated front-desk phone).
2. **Custom Native Android App (Kotlin + Jetpack Compose, sideloaded APK)**:
   - Persistent Foreground Service + FCM high-priority wake-up ping to survive Android Doze / OEM battery killers.
   - **Privacy**: Strict Member-Only whitelist on `RECEIVE_SMS` (non-members & bank OTPs dropped in RAM, never sent to Firestore) + local Personal Exclusion List (for friends/family who are also gym members) + Dual-SIM slot filter ready for future dedicated gym SIM.
   - **Native Reply Sync**: `ContentObserver` on `content://sms/sent` (filtered + deduplicated) so replies typed directly on the phone's Messages app also appear in the web inbox.
   - **Telco Anti-Spam**: Randomized 20–40s delay for bulk sends, Quiet Hours (9 PM–7 AM PHT), hourly/daily caps (30/hr, 150/day), GSM-7 segment counter (no emojis), and 3-failure circuit breaker.
   - **Google Contacts Sync**: Syncs Active + Recently Expired (last 60 days) members into a dedicated `Epicenter Members` Google Contacts group (`Company = Epicenter Gym`). Checks if the phone number already exists in personal contacts first (skips if present, never overwrites), with a 1-click "Remove All Synced Epicenter Contacts" undo button.
3. **Angular Web App (`/customer-care/sms`)**:
   - Live Bridge Status banner (Online/Offline, battery %, sent today, queue count), 2-way Conversations Inbox, Outbound Queue Monitor (Retry/Cancel), and "Send via SIM Bridge" / "Bulk Queue" buttons in Calling Workspace (keeping native `sms:` link as fallback).
4. **AI Reply Suggestions (Cloud Function + Gemini `gemini-2.5-flash`)**:
   - On-demand "Suggest AI Reply" button (human-in-the-loop, never auto-sends).
   - Reads an admin-editable Gym Knowledge Base in Firestore (`system/sms_ai_knowledge_base`), live member status/expiration, and last 10 messages; returns 3 GSM-7 Taglish reply options + opt-out detection (`STOP` → flag `DO_NOT_CONTACT`).

---

## 3. Specific Areas Where We Want Your Critique

1. **Build vs. Buy & MVP Scope**: Is building a custom Kotlin app worth it here, or are there parts we're over-engineering for Phase 1? What would you cut or simplify for MVP?
2. **Android 14/15 Gotchas**: Are there subtle Android 14/15 restrictions we missed (e.g., `foregroundServiceType`, Android OS's built-in 30 SMS per 30 minutes `SmsManager` warning prompt, `RECEIVE_SMS` restrictions, sideloading Restricted Settings for permissions, or `content://sms/sent` reliability)?
3. **Google Contacts Sync**: Is our "check-if-exists then add to `Epicenter Members` group" approach the cleanest way, or is there an even better way to handle caller ID / contacts without risking duplicates or sync conflicts?
4. **Long-Term Risks**: What breaks first if we scale from 100 to 500+ active members or move to a dedicated front-desk phone?
5. **Security, AI & Compliance**: Any security, prompt-injection, Firestore Rules, or Philippines Data Privacy Act (DPA) blind spots we should tighten before building?

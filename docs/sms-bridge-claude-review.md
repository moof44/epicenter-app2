# SMS Bridge: Second-Opinion Architecture Review

> **Reviewer**: Claude Opus 5.6, 2027-01-02
> **Reviews**: [`sms-bridge-implementation-plan.md`](./sms-bridge-implementation-plan.md), [`sms-bridge-claude-review-brief.md`](./sms-bridge-claude-review-brief.md)
> **Labels**: **[V]** checked against this codebase or a primary source. **[S]** secondary source. **[J]** my engineering judgment; test it before relying on it.

## 1. Verdict

**Do not start Phase 1 as written.** The goal is sound and much of the thinking is good, but the plan builds a custom Android app mainly to work around one decision: using the owner's personal phone.

**Recommendation: use a dedicated cheap Android phone with its own gym SIM from day one, run an existing open-source SMS gateway app on it, and build only the Epicenter side** (queue, inbox, opt-outs).

| Problem the plan solves with code | With a dedicated phone and SIM |
|---|---|
| Keeping personal texts and OTPs out of Firestore | No personal texts on the device |
| Friends and family exclusion list | Not needed |
| `content://sms/sent` observer for native replies | Staff reply only from the web inbox |
| Google Contacts sync, duplicates, rollback | Not needed; the web inbox shows names |
| Owner's phone asleep, travelling or out of signal | Plugged in at the gym |
| "Migrate to a front-desk phone later" | Already done |

The plan says migrating later takes two minutes. Changing the *device* might. Changing the *number* does not: members will have saved the owner's personal number and will keep texting and calling it. That is the hardest decision here to reverse, so make it first.

## 2. Problems to fix in any version

### 2.1 Blockers

1. **Opt-outs do not work today. [V]** `logCallOutcome` stores `DO_NOT_CONTACT` on the campaign item only. Both list builders look for a `do_not_contact` *tag on the member*, and no code writes that tag. Someone who opts out returns on the next weekly list, and bulk SMS would automate that. Store the opt-out on the member, and check it both when queueing **and** immediately before sending.

2. **The 24-hour expiry conflicts with the daily cap. [V]** At 150 per day, a 400-person bulk send needs three days, but jobs expire after 24 hours, so about 250 people are silently never texted. Set expiry per campaign, and refuse or split a batch that cannot finish in time.

3. **The time estimate shown to staff is wrong. [V]** The plan shows `N x ~30s`, but the 30-per-hour cap dominates. A 106-person list takes about 3.5 hours, not 53 minutes.

4. **"Zero duplicate SMS" is not achievable. [J]** A Firestore transaction stops two phones claiming one job. It cannot cover a crash between handing the text to the SIM and recording `SENT`. Add an `UNKNOWN` state for jobs stuck in `SENDING`, never retry those automatically, and let staff decide.

5. **No security rules are in the repo. [V]** `firebase.json` has no rules entry, so "zero access to POS and payroll" cannot be confirmed. If any live rule allows every signed-in user, `SMS_BRIDGE` inherits that access. Export the live rules, commit them and test them first.

6. **Browsers should not create queue jobs directly. [J]** Anyone who can write to `sms_queue` can send any text to any number from your SIM. Use a callable function that takes a `memberId`, looks up the number on the server, and checks role, opt-out and limits.

### 2.2 Data problems

- **Phone number is not a unique member key. [V]** In a sample of 500 inactive-member records, 16 numbers were shared by 36 records (up to 4 on one number), and 34 records had no valid mobile number. `byPhone: { number: oneMember }` silently picks one person, so the inbox and AI could show the wrong member's status. Store `memberIds: []` and make staff choose when there is more than one.
- **Campaign stats can be overwritten. [V]** `logCallOutcome` reads the stats, changes them and writes the whole object back without a transaction. A trigger logging `TEXT_SENT` while staff log calls will lose updates. Use a transaction or `increment()`.
- **The phone index trigger would fire constantly. [V]** Member documents change on check-ins, streaks, coins and quests. If you keep the index, exit unless name, phone, expiry or opt-out changed, and remove the old key when a number changes.
- **Templates are expensive. [V]** All ten presets need at least 2 SMS segments; the six with emojis need 4 to 5. Removing emojis and em-dashes brings those down to 2 or 3. Count segments *after* filling in the member's name, since `ñ` is safe but some other characters are not.

## 3. Android: what you missed, and what you can stop worrying about

| Topic | Finding | Action |
|---|---|---|
| **`dataSync` service** | **[V]** Limited to 6 hours per 24 hours when targeting Android 15+, and cannot be started at boot. A bridge built this way stops daily. | Never use it here. |
| **`remoteMessaging` service** | **[V]** Documented for moving texts between a user's own devices. No 6-hour limit is listed. | `specialUse` is the more accurate fit. |
| **Developer verification** | **[V]** Google is extending checks on apps from unverified developers worldwide during 2027. Unregistered apps need a one-time "advanced flow" with a 24-hour wait, or ADB. **I found no Philippines date.** | For a custom app, register a developer account. The free *limited distribution* type (up to 50 devices, no government ID) is described as being for students, teachers and hobbyists, so a business may need the full account ($25 fee). |
| **APK signing** | **[J]** GitHub Actions can generate a new debug key on each run, and Android refuses an update signed with a different key. | Keep one permanent signing key in GitHub Secrets, with a backup. |
| **Restricted Settings** | **[S]** Android 15 extends these to SMS permissions for sideloaded apps. | Add "App info > Allow restricted settings" to setup. |
| **RCS chat** | **[S]** RCS messages do not trigger the SMS broadcast, and there appears to be no public API to read them. Replies could go missing without any error. | Turn RCS **off** on the bridge phone. This is a serious gap on a personal phone. |
| **"30 SMS per 30 minutes"** | **[V]** Current Android source uses 30 *segments* per **1 minute**, with a prompt above that. Your pacing stays below it. Manufacturers can change it. | Not a blocker. Test on the real phone. |
| **OTP protection** | **[V]** Android 17 delays some OTP texts to other apps by 3 hours. | Helpful, but not a privacy filter. |
| **Missed texts while the app is dead** | **[J]** The plan has no catch-up, so replies can be lost after a force-stop. | On a dedicated phone, re-read the inbox since the last checkpoint. |
| **FCM wake-up** | **[J]** Android can lower the priority of silent high-priority pushes that never show a notification. | Treat it as a helper, not a guarantee. |

**Telco risk [J]:** random delays do not make bulk texting from a consumer SIM allowed. I found no published threshold or fair-use rule for this. Read your promo's terms, and assume the SIM could be blocked. That is a strong reason not to risk the owner's personal number, which probably also receives bank OTPs.

**Links [S]:** Globe announced blocking of person-to-person texts containing links in 2022, and an NTC memo followed. I could not confirm the current status, so leave links out of templates.

## 4. Build or buy

[SMS Gateway for Android](https://docs.sms-gate.app/) is open source (Apache 2.0). Its docs cover most of your planned Phase 2. **[V]**

| You need | It has |
|---|---|
| Single and bulk send, SIM choice | Yes |
| Priority replies ahead of bulk | Yes; priority 100+ skips delays and limits |
| Random delay, hourly/daily limits | Yes |
| Expiry and scheduled send | `ttl`, `validUntil`, `scheduleAt` |
| Your own message ID | Yes |
| Incoming, sent and delivered events | Webhooks, signed, retried for about 2 days |
| Member-only filter on the phone | **I found none. Not suitable for a personal phone.** |

That last row is why the phone decision comes first: **dedicated phone means use the existing app; personal phone means you must write your own.**

Trade-offs to accept:
- Its public cloud relays your messages, so it becomes a data processor. Turn on its end-to-end encryption, or host the server yourself. I have not reviewed its encryption.
- It is a small project. Keep your own `sms_queue` as the source of truth so it can be replaced.
- I read its documentation; I have not run it. The pilot below is the test.

**Paid SMS as a fallback:** Semaphore lists PHP 0.56 per text before VAT. 400 reminders a month at 2 segments is roughly PHP 500, assuming billing per segment. I found no two-way support in its docs. It suits one-way reminders if the SIM gets blocked, so your provider-neutral queue is a good idea. But the UI will not need "zero changes": replies, sender names and costs all differ.

## 5. Your three focus areas

### 5.1 Google Contacts sync: cut it

- With a dedicated phone it has no purpose.
- It copies member data into a personal Google account, and from there to every device on that account.
- `Status: Active | Exp: ...` in the notes is stale the next day.
- "Check if it exists, then add" leaves cases open: number changes, shared numbers, members who leave, and contacts the owner edits after sync.

If you still want names on the owner's phone:

1. **Simplest:** a "Download contacts (.vcf)" button in the web app, with names like `Juan Cruz (Epicenter)`. Import it into Google Contacts under one label; delete the label's contacts to undo. No Android code or contacts permission.
2. **Best if you build an app:** store them under the app's **own Android account type**, as chat apps do, rather than in the Google account. Android links them to existing contacts by number, they never upload to Google, and removing the account removes them all. This replaces the group, metadata tag and rollback code. **[J]**

Use name and number only. No status, expiry or member ID.

### 5.2 Privacy filtering: narrow it

"Any member's number" is too broad on a personal phone. Anyone who is both a friend and a member is captured until the owner remembers to exclude them.

**Better rule: capture a text only if the gym texted that number through the bridge in the last 30 days.**
- Friends are excluded by default, unless the gym messaged them.
- The phone needs a short list of open conversations, not 550 members' details.
- `system/member_phone_index` and its trigger can be dropped from the MVP.
- Cost: a member who texts first is not captured. The owner still sees it on the phone.

Also:
- Do not request `READ_SMS` on a personal phone. With only `RECEIVE_SMS`, the app *cannot* read old messages, which is stronger than a promise not to. This also rules out the sent-message observer.
- Never log message bodies or dropped numbers, including in crash reports.
- On a dedicated phone, the receiving function should still drop unknown senders before storing anything.

### 5.3 Scaling: what breaks first

1. **The SIM.** At 2 segments each, 150 texts a day is 300 segments from a consumer SIM.
2. **Staff attention.** More replies need an owner, an "assigned to" field and a response target.
3. **Notifications.** `sendNotificationsToRoles` alerts every admin, manager and care user. Per incoming text, that becomes noise; batch it or notify only the assignee.
4. **The single phone.** Show "last seen" and alert when it goes quiet during opening hours.

Firestore is **not** the constraint. Reading 550 members is 550 reads, and the weekly job already does that. The "99.8% read reduction" solves a cost you do not have.

## 6. AI replies, security and compliance

- **The model is already retired. [V]** Google says `gemini-2.5-flash` is deprecated and its requests are routed to `gemini-3.5-flash-lite`, at that model's rates. Put the model name in config and compare current options when you get there.
- **Start with 8 to 10 saved replies** (rates, hours, location, GCash, freeze policy). They cost nothing, cannot invent a price, and show whether AI is worth adding.
- **Prompt injection is low risk** while a person sends every reply and the model has no tools. The real risk is a busy employee approving a wrong price or GCash number. Reject any suggestion containing an amount, phone number or link that is not in the knowledge base.
- **Do not use AI to detect opt-outs.** An exact `STOP` should block further texts immediately in code. Flag softer phrases such as "wag na magtext" for staff.
- **Data Privacy Act [S]:** commentary on NPC Circular 2023-04 says direct marketing may rest on legitimate interest if you document an assessment, and must stop when someone objects. Keep renewal reminders separate from promos, mention SMS in the membership form, and set a retention period (I suggest 12 months). This is not legal advice; confirm with someone qualified.

## 7. What to cut from the MVP

| Cut or defer | Why |
|---|---|
| Custom Kotlin app and APK pipeline | An existing app covers it on a dedicated phone |
| Google Contacts sync | Section 5.1 |
| `member_phone_index` | Section 5.2 |
| Native reply observer, exclusion manager | Personal-phone workarounds |
| Gemini replies and knowledge base editor | Saved replies first |
| Multi-provider setting, device registry | One phone; keep only a `provider` field on each job |
| Three-pane desktop inbox | A list and a thread are enough |

**Keep:** the server-side queue, priority replies, quiet hours, failure circuit breaker, heartbeat, human approval, and the native `sms:` fallback. These are good decisions.

## 8. Revised plan

**Phase 0: prerequisites (no SMS code)**
- [ ] Fix opt-outs so they are saved on the member
- [ ] Commit and test Firestore rules
- [ ] Shorten templates and remove emojis
- [ ] Get a dedicated Android phone and registered gym SIM; turn RCS off

**Phase 1: two-week pilot (no app code)**
- [ ] Install the gateway and send 10 to 20 real reminders a day from its dashboard, only to members who have not opted out
- [ ] Record delivery rate, reply rate, missed replies, phone downtime and any telco warning

**Go/no-go:** continue if at least 95% are delivered, no replies are missed, and there is no telco warning. If few members reply, one-way paid SMS may be all you need.

**Phase 2: thin integration**
- [ ] `queueSms` callable, sender function, signed webhook receiver with duplicate protection
- [ ] `/customer-care/sms`: conversation list, thread, saved replies, bridge status
- [ ] "Send via Bridge" in the Calling Workspace

**Phase 3: bulk sending**
- [ ] Batch preview with real finish time, per-campaign expiry, caps, pause and cancel

**Later, only if the pilot data supports it:** AI suggestions, `.vcf` export, paid fallback.

### If you must use the personal phone
Build the Kotlin app, but only: outbound queue, inbound limited to open conversations, `specialUse` service, heartbeat and a stable signing key. Permissions: `SEND_SMS`, `RECEIVE_SMS`, notifications, and phone state only if choosing a SIM. No contacts, no `READ_SMS`. Accept that RCS replies will be missed unless the owner turns RCS off.

## 9. Decisions needed from the owner

1. **Dedicated phone and SIM, or personal phone?** This decides everything else. I recommend dedicated.
2. **Is the gateway's public cloud acceptable with encryption on,** or must it be self-hosted?
3. **Who answers replies,** and during which hours?

## 10. Sources

- Android: [service types](https://developer.android.com/develop/background-work/services/fgs/service-types), [service timeouts](https://developer.android.com/develop/background-work/services/fgs/timeout), [Android 15 changes](https://developer.android.com/about/versions/15/behavior-changes-15), [Android 17 changes](https://developer.android.com/about/versions/17/behavior-changes-all), [SMS limiter source](https://android.googlesource.com/platform/frameworks/opt/telephony/+/refs/heads/main/src/java/com/android/internal/telephony/SmsUsageMonitor.java)
- Developer verification: [overview](https://developer.android.com/developer-verification), [FAQ](https://developer.android.com/developer-verification/guides/faq)
- Restricted settings: [Google help](https://support.google.com/android/answer/12623953?hl=en), [Android Authority](https://androidauthority.com/android-15-restricted-settings-sideloading-3481098)
- RCS: [Auto Relay FAQ](https://yzhong52.github.io/auto-relay/faq/why-two-message-paths.html), [Google's enterprise archival](https://developer.android.com/work/dpc/rcs-messages-archival)
- Gateway: [sending](https://docs.sms-gate.app/features/sending-messages/), [webhooks](https://docs.sms-gate.app/features/webhooks/), [FAQ](https://docs.sms-gate.app/faq/general/)
- Gemini: [deprecations](https://ai.google.dev/gemini-api/docs/deprecations)
- Philippines: [Semaphore](https://semaphore.co/), [Globe link blocking](https://www.globe.com.ph/help/why-globe-blocks-texts-with-clickable-links), [Globe on the NTC memo](https://www.globe.com.ph/about-us/newsroom/corporate/globe-lauds-ntc-memo-requiring-telcos-to-block-sms-with-clickable-links), [NPC consent guidelines commentary](https://chambers.com/articles/navigating-the-privacy-landscape-a-closer-look-at-consent-guidelines-in-the-philippines-6)

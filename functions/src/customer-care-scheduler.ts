import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import { sendNotificationsToRoles } from './helpers/notifier';

type WeeklyPresetKey = 'EXPIRING_SOON' | 'RECENTLY_EXPIRED' | 'LOW_ATTENDANCE';

interface PresetDefinition {
  objectiveType: WeeklyPresetKey;
  baseTitle: string;
  description: string;
  managerRemarks: string;
  smsTemplateTaglish: string;
  callScriptTaglish: string;
  filtersUsed: Record<string, any>;
}

const WEEKLY_PRESETS: PresetDefinition[] = [
  {
    objectiveType: 'EXPIRING_SOON',
    baseTitle: 'Expiring Gym Membership (1-7 Days)',
    description: 'Remind members whose gym pass expires in the next 1 to 7 days.',
    managerRemarks:
      'Unahin ang mga members na active mag-check-in this month. Suggest 1-month or 3-month renewal options.',
    smsTemplateTaglish:
      'Hi {firstName}! Friendly reminder po from Epicenter Gym: mag-e-expire na po ang gym membership niyo on {expirationDate}. Tuloy-tuloy lang po para sa {goal} goal niyo - daan lang sa front desk anytime this week para makapag-renew. See you sa gym!',
    callScriptTaglish:
      'Hello {firstName}, good day! Si {staffName} po ito from Epicenter Gym. Kumusta po ang workouts natin? Tumawag lang po ako for a quick heads-up na mag-e-expire na po ang membership niyo this {expirationDate}. Para tuloy-tuloy po ang progress niyo sa {goal}, gusto niyo po bang i-assist na namin kayo sa renewal pag-visit niyo this week?',
    filtersUsed: {
      membershipStatus: 'Active',
      expiringWithinDays: 7,
      excludeDoNotContact: true
    }
  },
  {
    objectiveType: 'RECENTLY_EXPIRED',
    baseTitle: 'Recently Expired Membership (1-30 Days)',
    description: 'Encourage members who lapsed in the last 30 days to continue their progress.',
    managerRemarks:
      'Makinig sa dahilan kung bakit hindi pa nakakapag-renew (schedule, budget, routine). Offer assistance at flexibility.',
    smsTemplateTaglish:
      'Hi {firstName}! Na-miss ka na namin sa Epicenter Gym. Nag-expire na po ang membership niyo last {expirationDate}. Sayang po ang nasimulan niyo para sa {goal} - balik na po kayo this week, ready ang team tulungan kayo. Reply lang po if may questions!',
    callScriptTaglish:
      'Hi {firstName}, good day! Si {staffName} po from Epicenter Gym. Nangangamusta lang po kami kasi napansin namin na nag-expire na po yung membership niyo last {expirationDate}. Kumusta po kayo? Busy po ba sa work/school lately? Sayang po kasi yung nasimulan ninyong momentum para sa {goal}—kailan po kayo ulit makakadaan para ma-continue natin ang program niyo?',
    filtersUsed: {
      membershipStatus: 'Inactive',
      expiredDaysMin: 1,
      expiredDaysMax: 30,
      excludeDoNotContact: true
    }
  },
  {
    objectiveType: 'LOW_ATTENDANCE',
    baseTitle: 'Active Member Low Attendance Check-In',
    description: 'Motivate active members who have had 2 or fewer visits recently.',
    managerRemarks:
      'Huwag pilitin mag-renew. Alamin kung bakit nawala ang motivation o may injury/busy schedule.',
    smsTemplateTaglish:
      'Hi {firstName}! Kumusta po? Quick check-in lang from Epicenter Gym. Active pa po ang membership niyo at bihira namin kayong makita lately. Nandito lang po ang team kung kailangan niyo ng tulong sa {goal} routine niyo. Hope to see you sa gym this week!',
    callScriptTaglish:
      'Hello {firstName}! Si {staffName} po ito from Epicenter Gym. Nangangamusta lang po kami! Active pa po kasi ang membership niyo pero napansin namin na last visit niyo pa po ay noong {lastCheckInDate}. Okay lang po ba kayo, or may kailangan po ba kayong adjustment sa workout routine niyo para sa {goal}? Gusto po naming masulit niyo ang membership niyo—kailan po kayo makakapag-workout ulit?',
    filtersUsed: {
      membershipStatus: 'Active',
      checkInsLast30DaysMax: 2,
      excludeDoNotContact: true
    }
  }
];

function parseDateField(raw: any): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
  if (typeof raw?.toDate === 'function') {
    const d = raw.toDate();
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof raw?.seconds === 'number') {
    return new Date(raw.seconds * 1000);
  }
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

function getManilaDateParts(date: Date): { year: number; month: number; day: number; ymd: string; label: string } {
  const manilaStr = date.toLocaleString('en-US', { timeZone: 'Asia/Manila' });
  const manilaDate = new Date(manilaStr);
  const year = manilaDate.getFullYear();
  const month = manilaDate.getMonth();
  const day = manilaDate.getDate();
  const ymd = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const label = `${months[month]} ${day}, ${year}`;
  return { year, month, day, ymd, label };
}

function getDayStartMsInManila(d: Date): number {
  const parts = getManilaDateParts(d);
  return Date.UTC(parts.year, parts.month, parts.day);
}

/**
 * Generates the 3 weekly Customer Care campaigns in a single pass over `members` and 30-day `attendance`.
 * Uses deterministic doc IDs (`auto_YYYY-MM-DD_<PRESET>`) for idempotency.
 */
export async function generateWeeklyCustomerCareCampaigns(db: admin.firestore.Firestore): Promise<{
  dateYmd: string;
  created: { id: string; title: string; count: number }[];
  skipped: string[];
}> {
  const now = new Date();
  const todayParts = getManilaDateParts(now);
  const todayMs = Date.UTC(todayParts.year, todayParts.month, todayParts.day);

  const thirtyDaysAgo = new Date(todayMs - 30 * 86400000);
  const thirtyDaysAgoStr = `${thirtyDaysAgo.getUTCFullYear()}-${String(thirtyDaysAgo.getUTCMonth() + 1).padStart(2, '0')}-${String(thirtyDaysAgo.getUTCDate()).padStart(2, '0')}`;

  const [membersSnap, attSnap] = await Promise.all([
    db.collection('members').get(),
    db.collection('attendance').where('date', '>=', thirtyDaysAgoStr).get()
  ]);

  const attendanceStats = new Map<string, { count: number; lastDate: string | null }>();
  attSnap.forEach((docSnap) => {
    const data = docSnap.data() as any;
    const mId = data.memberId;
    const dStr: string | null = data.date || null;
    if (!mId) return;
    const existing = attendanceStats.get(mId) || { count: 0, lastDate: null };
    existing.count++;
    if (dStr && (!existing.lastDate || dStr > existing.lastDate)) {
      existing.lastDate = dStr;
    }
    attendanceStats.set(mId, existing);
  });

  const matchedByPreset: Record<WeeklyPresetKey, any[]> = {
    EXPIRING_SOON: [],
    RECENTLY_EXPIRED: [],
    LOW_ATTENDANCE: []
  };

  membersSnap.forEach((docSnap) => {
    const m = docSnap.data() as any;
    const memberId = docSnap.id;
    const tags: string[] = Array.isArray(m.tags) ? m.tags : [];
    const isDoNotContact = tags.some(
      (t) => typeof t === 'string' && (t.toLowerCase() === 'do_not_contact' || t.toLowerCase() === 'do not contact')
    );
    if (isDoNotContact) return;

    const expDate = parseDateField(m.membershipExpiration);
    let daysUntilOrSinceExp: number | null = null;
    if (expDate) {
      daysUntilOrSinceExp = Math.round((getDayStartMsInManila(expDate) - todayMs) / 86400000);
    }

    const ptExpDate = parseDateField(m.trainingExpiration);
    let daysUntilOrSincePtExp: number | null = null;
    let hasActivePt = false;
    if (ptExpDate) {
      daysUntilOrSincePtExp = Math.round((getDayStartMsInManila(ptExpDate) - todayMs) / 86400000);
      hasActivePt = daysUntilOrSincePtExp >= 0;
    }

    const att = attendanceStats.get(memberId);
    const checkInsLast30Days = att?.count ?? 0;
    const lastCheckInDate = att?.lastDate ?? null;

    const fullName = (m.name || '').trim();
    const firstName = fullName.split(' ')[0] || 'Member';
    const hasUnexpired = daysUntilOrSinceExp !== null && daysUntilOrSinceExp >= 0;

    const snapshot = {
      id: memberId,
      name: fullName,
      firstName,
      contactNumber: m.contactNumber || '',
      gender: m.gender || 'Other',
      fitnessGoal: m.goal || 'General Fitness',
      membershipStatus: hasUnexpired ? 'Active' : 'Inactive',
      membershipExpiration: expDate ? getManilaDateParts(expDate).ymd : null,
      daysUntilOrSinceExpiration: daysUntilOrSinceExp,
      trainingExpiration: ptExpDate ? getManilaDateParts(ptExpDate).ymd : null,
      daysUntilOrSinceTrainingExpiration: daysUntilOrSincePtExp,
      hasActivePt,
      lastCheckInDate,
      checkInsLast30Days,
      tags,
      remarks: m.remarks || ''
    };

    if (daysUntilOrSinceExp !== null && daysUntilOrSinceExp >= 0 && daysUntilOrSinceExp <= 7) {
      matchedByPreset.EXPIRING_SOON.push(snapshot);
    }
    if (daysUntilOrSinceExp !== null && daysUntilOrSinceExp <= -1 && daysUntilOrSinceExp >= -30) {
      matchedByPreset.RECENTLY_EXPIRED.push(snapshot);
    }
    if (hasUnexpired && checkInsLast30Days <= 2) {
      matchedByPreset.LOW_ATTENDANCE.push(snapshot);
    }
  });

  const created: { id: string; title: string; count: number }[] = [];
  const skipped: string[] = [];
  const nowIso = now.toISOString();

  for (const preset of WEEKLY_PRESETS) {
    const campaignId = `auto_${todayParts.ymd}_${preset.objectiveType}`;
    const campaignRef = db.collection('call_campaigns').doc(campaignId);
    const existing = await campaignRef.get();

    if (existing.exists) {
      skipped.push(`${campaignId} (already exists)`);
      continue;
    }

    const snapshots = matchedByPreset[preset.objectiveType];
    if (snapshots.length === 0) {
      skipped.push(`${campaignId} (0 members matched)`);
      continue;
    }

    const title = `[${todayParts.label}] ${preset.baseTitle}`;
    const fullCampaign = {
      id: campaignId,
      title,
      objectiveType: preset.objectiveType,
      objectiveDescription: preset.description,
      managerRemarks: preset.managerRemarks,
      smsTemplateTaglish: preset.smsTemplateTaglish,
      callScriptTaglish: preset.callScriptTaglish,
      attemptNumber: 1,
      status: 'ACTIVE',
      filtersUsed: preset.filtersUsed,
      createdByUid: 'system-scheduler',
      createdByName: 'Auto Scheduler (Sun 5PM)',
      createdByRole: 'SYSTEM',
      createdAt: nowIso,
      stats: {
        totalMembers: snapshots.length,
        completedCount: 0,
        pendingCount: snapshots.length,
        highPriorityCount: 0,
        statusBreakdown: {
          PENDING: snapshots.length,
          TEXT_SENT: 0,
          ANSWERED_AGREED: 0,
          ANSWERED_INTERESTED: 0,
          ANSWERED_FEEDBACK_GIVEN: 0,
          CALLBACK_REQUESTED: 0,
          NO_ANSWER: 0,
          CANNOT_BE_REACHED: 0,
          REJECTED: 0,
          DO_NOT_CONTACT: 0
        }
      }
    };

    const batches: admin.firestore.WriteBatch[] = [];
    let batch = db.batch();
    let opCount = 0;

    batch.set(campaignRef, fullCampaign);
    opCount++;

    for (const snap of snapshots) {
      if (opCount >= 490) {
        batches.push(batch);
        batch = db.batch();
        opCount = 0;
      }
      const itemId = `${campaignId}__${snap.id}`;
      const itemRef = db.collection('call_campaign_items').doc(itemId);
      batch.set(itemRef, {
        id: itemId,
        campaignId,
        campaignTitle: title,
        objectiveType: preset.objectiveType,
        attemptNumber: 1,
        memberId: snap.id,
        memberSnapshot: snap,
        priority: 2,
        priorityNote: '',
        isContacted: false,
        callStatus: 'PENDING',
        attemptHistory: [],
        createdAt: nowIso
      });
      opCount++;
    }

    batches.push(batch);
    for (const b of batches) {
      await b.commit();
    }

    created.push({ id: campaignId, title, count: snapshots.length });
  }

  if (created.length > 0) {
    const summaryLines = created.map((c) => `• ${c.title}: ${c.count} members`).join('\n');
    await sendNotificationsToRoles(['ADMIN', 'MANAGER', 'CUSTOMER_CARE'], {
      title: `Weekly Call Lists Ready (${todayParts.label})`,
      body: `Generated ${created.length} campaign(s):\n${summaryLines}`,
      type: 'info',
      actionUrl: '/customer-care'
    });
  }

  return { dateYmd: todayParts.ymd, created, skipped };
}

/**
 * Scheduled Cloud Function: Every Sunday at 5:00 PM Asia/Manila (0 17 * * 0).
 */
export const autoGenerateWeeklyCustomerCareCampaigns = functions.pubsub
  .schedule('0 17 * * 0')
  .timeZone('Asia/Manila')
  .onRun(async () => {
    const db = admin.firestore();
    console.log('Running autoGenerateWeeklyCustomerCareCampaigns (Sunday 5:00 PM PHT)...');
    const result = await generateWeeklyCustomerCareCampaigns(db);
    console.log('Weekly Customer Care generation result:', JSON.stringify(result));
    return null;
  });

/**
 * Admin/Manager-only callable for manual testing or on-demand generation.
 */
export const runWeeklyCustomerCareCampaignsNow = functions.https.onCall(async (_data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }
  const roles: string[] = Array.isArray(context.auth.token?.roles) ? context.auth.token.roles : [];
  if (!roles.includes('ADMIN') && !roles.includes('MANAGER')) {
    throw new functions.https.HttpsError('permission-denied', 'Admin or Manager role required.');
  }
  const db = admin.firestore();
  return generateWeeklyCustomerCareCampaigns(db);
});

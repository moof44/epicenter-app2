import * as admin from 'firebase-admin';
import { sendNotificationsToRoles } from './helpers/notifier';

function parseDate(raw: any): Date | null {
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

function toManilaYmd(d: Date | null): string | null {
  if (!d) return null;
  const md = new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
  return `${md.getFullYear()}-${String(md.getMonth() + 1).padStart(2, '0')}-${String(md.getDate()).padStart(2, '0')}`;
}

function formatShortDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[(m || 1) - 1]} ${d}, ${y}`;
}

/**
 * Runs nightly at 9:00 PM Asia/Manila inside onDailySummaryReport.
 * Only executes on days 1-10 of each month, with Firestore run-lock idempotency
 * and privacy-safe aggregate-only notification payloads.
 */
export async function runDailyInBodyComplianceNotification(
  db: admin.firestore.Firestore,
  todayYmd: string
): Promise<void> {
  const dayOfMonth = Number(todayYmd.split('-')[2]);
  if (Number.isNaN(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 10) {
    return;
  }

  // Idempotency lock: prevent duplicate sends on Cloud Scheduler retry
  const lockRef = db.collection('system_jobs').doc('inbody_daily_notif').collection('runs').doc(todayYmd);
  try {
    await lockRef.create({
      date: todayYmd,
      startedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (err: any) {
    if (err?.code === 6 || String(err?.message || '').includes('ALREADY_EXISTS')) {
      console.log(`InBody daily compliance notification already sent for ${todayYmd}. Skipping.`);
      return;
    }
    throw err;
  }

  const monthStartYmd = `${todayYmd.slice(0, 8)}01`;

  // 1. Query today's attendance
  const attSnap = await db.collection('attendance').where('date', '==', todayYmd).get();

  // Deduplicate eligible (non-walk-in) members checked in today using point-in-time snapshot
  const eligibleIds = new Set<string>();
  const legacyCheckIds = new Set<string>();

  attSnap.forEach((docSnap) => {
    const a = docSnap.data() as any;
    if (!a.memberId) return;
    const snapExp = toManilaYmd(parseDate(a.memberExpiration));
    if (snapExp) {
      if (snapExp >= todayYmd) eligibleIds.add(a.memberId);
    } else {
      legacyCheckIds.add(a.memberId);
    }
  });

  // Fallback for legacy attendance records without memberExpiration snapshot
  if (legacyCheckIds.size > 0) {
    await Promise.all(
      [...legacyCheckIds].map(async (memberId) => {
        if (eligibleIds.has(memberId)) return;
        const mDoc = await db.collection('members').doc(memberId).get();
        if (!mDoc.exists) return;
        const curExp = toManilaYmd(parseDate((mDoc.data() as any)?.membershipExpiration));
        if (curExp && curExp >= todayYmd) {
          eligibleIds.add(memberId);
        }
      })
    );
  }

  let scannedCount = 0;
  let exemptCount = 0;
  let missedCount = 0;
  const staffScans: Record<string, number> = {};

  await Promise.all(
    [...eligibleIds].map(async (memberId) => {
      const mSnap = await db
        .collection('members')
        .doc(memberId)
        .collection('measurements')
        .orderBy('date', 'desc')
        .limit(5)
        .get();

      let scannedTodayBy: string | null = null;
      let scannedEarlierInWindow = false;

      mSnap.forEach((d) => {
        const data = d.data() as any;
        const ymd = toManilaYmd(parseDate(data.date));
        if (!ymd) return;
        if (ymd === todayYmd && !scannedTodayBy) {
          scannedTodayBy = data.createdBy?.name || 'Unknown';
        } else if (ymd >= monthStartYmd && ymd < todayYmd) {
          scannedEarlierInWindow = true;
        }
      });

      if (scannedTodayBy) {
        scannedCount++;
        staffScans[scannedTodayBy] = (staffScans[scannedTodayBy] || 0) + 1;
      } else if (scannedEarlierInWindow) {
        exemptCount++;
      } else {
        missedCount++;
      }
    })
  );

  const denominator = scannedCount + missedCount;
  const complianceRate = denominator > 0 ? Math.round((scannedCount / denominator) * 1000) / 10 : null;
  const rateLabel = complianceRate !== null ? `${complianceRate}%` : 'N/A';

  const staffSummary = Object.entries(staffScans)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name}: ${count}`)
    .join(', ');

  const body =
    `Scanned Today: ${scannedCount} | Missed Today: ${missedCount} | Already Scanned: ${exemptCount} | Compliance: ${rateLabel}` +
    (staffSummary ? ` (${staffSummary})` : '') +
    `. Open Reports for details.`;

  await sendNotificationsToRoles(['ADMIN', 'MANAGER'], {
    title: `InBody Scan Compliance (${formatShortDate(todayYmd)})`,
    body,
    type: missedCount > 0 ? 'warning' : 'info',
    actionUrl: '/reports',
    metadata: {
      date: todayYmd,
      scannedCount,
      missedCount,
      exemptCount,
      complianceRate,
      staffScans
    }
  });

  await lockRef.set(
    {
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      scannedCount,
      missedCount,
      exemptCount,
      complianceRate
    },
    { merge: true }
  );

  console.log('InBody daily compliance notification dispatched:', body);
}

import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  collection,
  doc,
  writeBatch,
  runTransaction,
  arrayUnion,
  increment,
  query,
  where,
  orderBy,
  collectionData,
  docData,
  getDocs,
  getDoc,
} from '@angular/fire/firestore';
import { Observable, map } from 'rxjs';
import { AppIndexedDbService } from './dexie/app-indexeddb.service';
import { Member } from '../models/member.model';
import {
  CallCampaign,
  CallCampaignItem,
  CampaignFilterCriteria,
  CallStatus,
  ContactChannel,
  AttemptLog,
  PriorityLevel,
  MemberCallSnapshot,
} from '../models/customer-care.model';

@Injectable({
  providedIn: 'root'
})
export class CustomerCareService {
  private firestore = inject(Firestore);
  private dexieService = inject(AppIndexedDbService);

  private readonly campaignsCollection = collection(this.firestore, 'call_campaigns');
  private readonly itemsCollection = collection(this.firestore, 'call_campaign_items');
  private readonly attendanceCollection = collection(this.firestore, 'attendance');

  private parseDateField(raw: any): Date | null {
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

  // ══════════════════════════════════════════════════════════════
  // 1. DEXIE LOCAL FILTER ENGINE (0 FIRESTORE READS)
  // ══════════════════════════════════════════════════════════════

  /**
   * Filter members locally in Dexie IndexedDB memory for ultra-fast, 0-cost list generation.
   */
  async filterMembersLocally(criteria: CampaignFilterCriteria): Promise<MemberCallSnapshot[]> {
    let allMembers: Member[] = [];
    if (this.dexieService.members) {
      allMembers = await this.dexieService.members.toArray();
    }

    // Fallback to Firestore if IndexedDB cache hasn't been populated yet (e.g. direct navigation to /customer-care/create)
    if (allMembers.length === 0) {
      try {
        const membersSnap = await getDocs(collection(this.firestore, 'members'));
        allMembers = membersSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Member));
        if (this.dexieService.members && allMembers.length > 0) {
          this.dexieService.members.bulkPut(allMembers).catch((e) =>
            console.warn('Could not warm Dexie members cache:', e)
          );
        }
      } catch (e) {
        console.warn('Could not fallback-fetch members from Firestore:', e);
        return [];
      }
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayMs = todayStart.getTime();

    // Load recent call campaign items to exclude recently contacted if required
    const recentlyContactedIds = new Set<string>();
    if (criteria.excludeContactedWithinDays && criteria.excludeContactedWithinDays > 0) {
      try {
        const thresholdDate = new Date(todayMs - criteria.excludeContactedWithinDays * 86400000).toISOString();
        const q = query(
          this.itemsCollection,
          where('isContacted', '==', true),
          where('calledAt', '>=', thresholdDate)
        );
        const snap = await getDocs(q);
        snap.forEach((d) => {
          const item = d.data() as CallCampaignItem;
          if (item.memberId) recentlyContactedIds.add(item.memberId);
        });
      } catch (e) {
        console.warn('Could not query recent contacts for exclusion:', e);
      }
    }

    // Load last 30 days of attendance when filtering by checkInsLast30DaysMax or to enrich snapshots
    const attendanceStatsByMember = new Map<string, { count: number; lastDate: string | null }>();
    try {
      const thirtyDaysAgo = new Date(todayMs - 30 * 86400000);
      const yyyy = thirtyDaysAgo.getFullYear();
      const mm = String(thirtyDaysAgo.getMonth() + 1).padStart(2, '0');
      const dd = String(thirtyDaysAgo.getDate()).padStart(2, '0');
      const thirtyDaysAgoStr = `${yyyy}-${mm}-${dd}`;

      const attQuery = query(this.attendanceCollection, where('date', '>=', thirtyDaysAgoStr));
      const attSnap = await getDocs(attQuery);
      attSnap.forEach((docSnap) => {
        const data = docSnap.data() as any;
        const mId = data.memberId;
        const dStr: string | null = data.date || null;
        if (!mId) return;
        const existing = attendanceStatsByMember.get(mId) || { count: 0, lastDate: null };
        existing.count++;
        if (dStr && (!existing.lastDate || dStr > existing.lastDate)) {
          existing.lastDate = dStr;
        }
        attendanceStatsByMember.set(mId, existing);
      });
    } catch (e) {
      console.warn('Could not query recent attendance for 30-day check-in calculation:', e);
    }

    const results: MemberCallSnapshot[] = [];

    for (const m of allMembers) {
      const memberId = m.id || '';
      if (!memberId) continue;

      // 1. Safety Exclusions
      const tags = m.tags || [];
      const isDoNotContact = tags.some((t) => t.toLowerCase() === 'do_not_contact' || t.toLowerCase() === 'do not contact');
      if (criteria.excludeDoNotContact && isDoNotContact) {
        continue;
      }

      if (recentlyContactedIds.has(memberId)) {
        continue;
      }

      // 2. Gender Filter
      if (criteria.gender && criteria.gender !== 'ALL') {
        if (m.gender !== criteria.gender) continue;
      }

      // 3. Goal Keyword Filter
      if (criteria.goalKeyword && criteria.goalKeyword.trim()) {
        const kw = criteria.goalKeyword.toLowerCase().trim();
        const goal = (m.goal || '').toLowerCase();
        if (!goal.includes(kw)) continue;
      }

      // 4. Gym Subscription Expiration calculations (Strictly use membershipExpiration, NOT 1-year registration expiration)
      const expDate = this.parseDateField(m.membershipExpiration);
      let daysUntilOrSinceExp: number | null = null;

      if (expDate) {
        const expDayStart = new Date(expDate.getFullYear(), expDate.getMonth(), expDate.getDate()).getTime();
        const diffMs = expDayStart - todayMs;
        daysUntilOrSinceExp = Math.round(diffMs / 86400000);
      }

      const hasUnexpiredGymSubscription = daysUntilOrSinceExp !== null && daysUntilOrSinceExp >= 0;
      const isQueryingExpiredRange = criteria.expiredDaysMin != null || criteria.expiredDaysMax != null;

      // 5. Membership / Subscription Status Filter
      if (criteria.membershipStatuses && criteria.membershipStatuses.length > 0 && !isQueryingExpiredRange) {
        const wantsActive = criteria.membershipStatuses.includes('Active');
        const wantsInactive = criteria.membershipStatuses.includes('Inactive') || criteria.membershipStatuses.includes('Expired');

        if (wantsActive && !wantsInactive) {
          // Must have an active, non-expired membershipExpiration (>= today)
          if (!hasUnexpiredGymSubscription) continue;
        } else if (wantsInactive && !wantsActive) {
          // Must be expired / without an active subscription
          if (hasUnexpiredGymSubscription) continue;
        }
      }

      // 6. Expiring within Days (e.g. 0 to 7 days in future)
      if (criteria.expiringWithinDays != null) {
        if (daysUntilOrSinceExp === null) continue;
        if (daysUntilOrSinceExp < 0 || daysUntilOrSinceExp > criteria.expiringWithinDays) {
          continue;
        }
      }

      // 7. Expired Days Range (e.g. 1 to 30 days ago, or > 30 days ago)
      if (isQueryingExpiredRange) {
        if (daysUntilOrSinceExp === null) continue;
        if (daysUntilOrSinceExp >= 0) continue; // Still active / not expired yet
        const daysExpired = Math.abs(daysUntilOrSinceExp);

        if (criteria.expiredDaysMin != null && daysExpired < criteria.expiredDaysMin) continue;
        if (criteria.expiredDaysMax != null && daysExpired > criteria.expiredDaysMax) continue;
      }

      // 8. Personal Training (PT) Status Filter
      const ptExpDate = this.parseDateField(m.trainingExpiration);
      let daysUntilOrSincePtExp: number | null = null;
      let hasActivePt = false;

      if (ptExpDate) {
        const ptDayStart = new Date(ptExpDate.getFullYear(), ptExpDate.getMonth(), ptExpDate.getDate()).getTime();
        const diffPtMs = ptDayStart - todayMs;
        daysUntilOrSincePtExp = Math.round(diffPtMs / 86400000);
        hasActivePt = daysUntilOrSincePtExp >= 0;
      }

      if (criteria.trainingStatus && criteria.trainingStatus !== 'ANY') {
        if (criteria.trainingStatus === 'ACTIVE_PT' && !hasActivePt) continue;
        if (criteria.trainingStatus === 'NO_PT' && hasActivePt) continue;
        if (criteria.trainingStatus === 'EXPIRED_PT' && (hasActivePt || daysUntilOrSincePtExp === null)) continue;
        if (criteria.trainingStatus === 'EXPIRING_PT') {
          if (!hasActivePt || daysUntilOrSincePtExp === null) continue;
          const limit = criteria.trainingExpiringWithinDays ?? 7;
          if (daysUntilOrSincePtExp > limit) continue;
        }
      }

      // 9. Attendance / Visits in Last 30 Days Filter
      const attStats = attendanceStatsByMember.get(memberId);
      const checkInsLast30Days = attStats?.count ?? 0;
      const lastCheckInDate = attStats?.lastDate ?? null;

      if (criteria.checkInsLast30DaysMax != null) {
        if (checkInsLast30Days > criteria.checkInsLast30DaysMax) {
          continue;
        }
      }
      if (criteria.checkInsLast30DaysMin != null) {
        if (checkInsLast30Days < criteria.checkInsLast30DaysMin) {
          continue;
        }
      }

      // Extract First Name cleanly
      const fullName = (m.name || '').trim();
      const firstName = fullName.split(' ')[0] || 'Member';

      const formatYmd = (d: Date | null): string | null => {
        if (!d) return null;
        const y = d.getFullYear();
        const mo = String(d.getMonth() + 1).padStart(2, '0');
        const da = String(d.getDate()).padStart(2, '0');
        return `${y}-${mo}-${da}`;
      };

      // Build member snapshot
      const snapshot: MemberCallSnapshot = {
        id: memberId,
        name: fullName,
        firstName,
        contactNumber: m.contactNumber || '',
        gender: m.gender,
        fitnessGoal: m.goal || 'General Fitness',
        membershipStatus: hasUnexpiredGymSubscription ? 'Active' : 'Inactive',
        membershipExpiration: formatYmd(expDate),
        daysUntilOrSinceExpiration: daysUntilOrSinceExp,
        trainingExpiration: formatYmd(ptExpDate),
        daysUntilOrSinceTrainingExpiration: daysUntilOrSincePtExp,
        hasActivePt,
        lastCheckInDate,
        checkInsLast30Days,
        tags: m.tags || [],
        remarks: m.remarks || ''
      };

      results.push(snapshot);
    }

    return results;
  }

  // ══════════════════════════════════════════════════════════════
  // 2. FIRESTORE CAMPAIGNS & ITEMS MANAGEMENT
  // ══════════════════════════════════════════════════════════════

  getCampaignsLive(): Observable<CallCampaign[]> {
    const q = query(this.campaignsCollection, orderBy('createdAt', 'desc'));
    return collectionData(q, { idField: 'id' }) as Observable<CallCampaign[]>;
  }

  getCampaignLive(campaignId: string): Observable<CallCampaign | null> {
    const d = doc(this.firestore, `call_campaigns/${campaignId}`);
    return docData(d, { idField: 'id' }) as Observable<CallCampaign | null>;
  }

  getCampaignItemsLive(campaignId: string): Observable<CallCampaignItem[]> {
    const q = query(
      this.itemsCollection,
      where('campaignId', '==', campaignId)
    );
    return (collectionData(q, { idField: 'id' }) as Observable<CallCampaignItem[]>).pipe(
      map((items) => {
        // Sort in memory: Priority (1=HIGH, 2=NORMAL, 3=LOW), then Uncontacted first, then Name
        return items.sort((a, b) => {
          if (a.isContacted !== b.isContacted) {
            return a.isContacted ? 1 : -1;
          }
          if (a.priority !== b.priority) {
            return a.priority - b.priority;
          }
          return (a.memberSnapshot?.name || '').localeCompare(b.memberSnapshot?.name || '');
        });
      })
    );
  }

  /**
   * Atomic creation of Call Campaign header + all member campaign items in Firestore batches.
   */
  async createCampaignWithItems(
    campaignData: Omit<CallCampaign, 'id' | 'createdAt' | 'stats'>,
    items: { snapshot: MemberCallSnapshot; priority: PriorityLevel; priorityNote?: string }[]
  ): Promise<string> {
    const campaignDocRef = doc(this.campaignsCollection);
    const campaignId = campaignDocRef.id;
    const nowIso = new Date().toISOString();

    const emptyBreakdown: Record<CallStatus, number> = {
      PENDING: items.length,
      TEXT_SENT: 0,
      ANSWERED_AGREED: 0,
      ANSWERED_INTERESTED: 0,
      ANSWERED_FEEDBACK_GIVEN: 0,
      CALLBACK_REQUESTED: 0,
      NO_ANSWER: 0,
      CANNOT_BE_REACHED: 0,
      REJECTED: 0,
      DO_NOT_CONTACT: 0
    };

    const highPriorityCount = items.filter((i) => i.priority === 1).length;

    const fullCampaign: CallCampaign = {
      ...campaignData,
      id: campaignId,
      createdAt: nowIso,
      stats: {
        totalMembers: items.length,
        completedCount: 0,
        pendingCount: items.length,
        highPriorityCount,
        statusBreakdown: emptyBreakdown
      }
    };

    // Firestore batch limit is 500 writes per batch
    const batches: any[] = [];
    let currentBatch = writeBatch(this.firestore);
    let opCount = 0;

    currentBatch.set(campaignDocRef, fullCampaign);
    opCount++;

    for (const item of items) {
      if (opCount >= 490) {
        batches.push(currentBatch);
        currentBatch = writeBatch(this.firestore);
        opCount = 0;
      }

      const itemId = `${campaignId}__${item.snapshot.id}`;
      const itemDocRef = doc(this.firestore, `call_campaign_items/${itemId}`);

      const campaignItem: CallCampaignItem = {
        id: itemId,
        campaignId,
        campaignTitle: fullCampaign.title,
        objectiveType: fullCampaign.objectiveType,
        attemptNumber: fullCampaign.attemptNumber || 1,
        memberId: item.snapshot.id,
        memberSnapshot: item.snapshot,
        priority: item.priority,
        priorityNote: item.priorityNote || '',
        isContacted: false,
        callStatus: 'PENDING',
        attemptHistory: [],
        createdAt: nowIso
      };

      currentBatch.set(itemDocRef, campaignItem);
      opCount++;
    }

    batches.push(currentBatch);

    for (const b of batches) {
      await b.commit();
    }

    return campaignId;
  }

  /**
   * Log an outreach outcome (Call or SMS) for a member.
   * Uses a Firestore transaction so concurrent updates never clobber campaign stats,
   * and persists 'do_not_contact' onto members/{memberId}.tags when status === 'DO_NOT_CONTACT'.
   */
  async logCallOutcome(
    itemId: string,
    campaignId: string,
    outcome: {
      channel: ContactChannel;
      status: CallStatus;
      story: string;
      staffUid: string;
      staffName: string;
      followUpDate?: string | null;
    }
  ): Promise<void> {
    const itemDocRef = doc(this.firestore, `call_campaign_items/${itemId}`);
    const campaignDocRef = doc(this.firestore, `call_campaigns/${campaignId}`);
    const nowIso = new Date().toISOString();

    let optedOutMemberId: string | null = null;

    await runTransaction(this.firestore, async (tx) => {
      const itemSnap = await tx.get(itemDocRef);
      if (!itemSnap.exists()) {
        throw new Error(`Item ${itemId} not found`);
      }

      const currentItem = itemSnap.data() as CallCampaignItem;
      const previousStatus = currentItem.callStatus || 'PENDING';
      const campSnap = await tx.get(campaignDocRef);

      let memberDocRef: ReturnType<typeof doc> | null = null;
      let memberExists = false;
      if (outcome.status === 'DO_NOT_CONTACT' && currentItem.memberId) {
        memberDocRef = doc(this.firestore, `members/${currentItem.memberId}`);
        const memberSnap = await tx.get(memberDocRef);
        memberExists = memberSnap.exists();
        if (memberExists) {
          optedOutMemberId = currentItem.memberId;
        }
      }

      const newLog: AttemptLog = {
        attempt: (currentItem.attemptHistory?.length || 0) + 1,
        channel: outcome.channel,
        status: outcome.status,
        story: outcome.story,
        calledByUid: outcome.staffUid,
        calledByName: outcome.staffName,
        calledAt: nowIso
      };

      const updatedAttempts = [...(currentItem.attemptHistory || []), newLog];

      const itemUpdate: Record<string, any> = {
        isContacted: true,
        channelUsed: outcome.channel,
        callStatus: outcome.status,
        staffStory: outcome.story,
        followUpDate: outcome.followUpDate || null,
        calledByUid: outcome.staffUid,
        calledByName: outcome.staffName,
        calledAt: nowIso,
        attemptHistory: updatedAttempts,
        updatedAt: nowIso
      };

      if (outcome.status === 'DO_NOT_CONTACT') {
        const existingSnapTags = currentItem.memberSnapshot?.tags || [];
        const hasDnc = existingSnapTags.some(
          (t) => t.toLowerCase() === 'do_not_contact' || t.toLowerCase() === 'do not contact'
        );
        if (!hasDnc) {
          itemUpdate['memberSnapshot.tags'] = [...existingSnapTags, 'do_not_contact'];
        }
      }

      tx.update(itemDocRef, itemUpdate);

      // Update campaign summary stats atomically within the transaction
      if (campSnap.exists()) {
        const camp = campSnap.data() as CallCampaign;
        const rawStats = camp.stats || {
          totalMembers: 0,
          completedCount: 0,
          pendingCount: 0,
          highPriorityCount: 0,
          statusBreakdown: {} as Record<CallStatus, number>
        };
        const breakdown: Record<CallStatus, number> = { ...(rawStats.statusBreakdown || ({} as Record<CallStatus, number>)) };

        if (previousStatus !== outcome.status) {
          if ((breakdown[previousStatus] || 0) > 0) {
            breakdown[previousStatus] = (breakdown[previousStatus] || 0) - 1;
          }
          breakdown[outcome.status] = (breakdown[outcome.status] || 0) + 1;
        }

        const completed = Object.entries(breakdown)
          .filter(([k]) => k !== 'PENDING')
          .reduce((sum, [, count]) => sum + (Number(count) || 0), 0);

        tx.update(campaignDocRef, {
          'stats.statusBreakdown': breakdown,
          'stats.completedCount': completed,
          'stats.pendingCount': Math.max(0, (rawStats.totalMembers || 0) - completed),
          updatedAt: nowIso
        });
      }

      // Persist DO_NOT_CONTACT tag directly on the member record so future campaigns exclude them
      if (memberDocRef && memberExists) {
        tx.update(memberDocRef, {
          tags: arrayUnion('do_not_contact'),
          smsOptOutAt: nowIso,
          smsOptOutBy: outcome.staffName
        });
      }
    });

    // Keep local Dexie members cache immediately in sync for filterMembersLocally()
    if (optedOutMemberId && this.dexieService.members) {
      try {
        const localMember = await this.dexieService.members.get(optedOutMemberId);
        if (localMember) {
          const tags = Array.isArray(localMember.tags) ? [...localMember.tags] : [];
          if (!tags.some((t) => t.toLowerCase() === 'do_not_contact')) {
            tags.push('do_not_contact');
            await this.dexieService.members.update(optedOutMemberId, { tags });
          }
        }
      } catch (e) {
        console.warn('Could not update Dexie cache with do_not_contact tag:', e);
      }
    }
  }

  /**
   * Update Campaign briefing & scripts (Admin/Manager).
   */
  async updateCampaignBriefingAndScripts(
    campaignId: string,
    updates: {
      managerRemarks?: string;
      smsTemplateTaglish?: string;
      callScriptTaglish?: string;
    }
  ): Promise<void> {
    const campaignDocRef = doc(this.firestore, `call_campaigns/${campaignId}`);
    await writeBatch(this.firestore)
      .update(campaignDocRef, {
        ...updates,
        updatedAt: new Date().toISOString()
      })
      .commit();
  }

  /**
   * Update Member Priority on a campaign item (Admin/Manager).
   */
  async updateItemPriority(
    itemId: string,
    campaignId: string,
    priority: PriorityLevel,
    priorityNote?: string
  ): Promise<void> {
    const itemDocRef = doc(this.firestore, `call_campaign_items/${itemId}`);
    const campaignDocRef = doc(this.firestore, `call_campaigns/${campaignId}`);

    await runTransaction(this.firestore, async (tx) => {
      const itemSnap = await tx.get(itemDocRef);
      if (!itemSnap.exists()) return;
      const item = itemSnap.data() as CallCampaignItem;
      const oldPriority = item.priority;

      tx.update(itemDocRef, {
        priority,
        priorityNote: priorityNote || '',
        updatedAt: new Date().toISOString()
      });

      if (oldPriority !== priority) {
        const delta = (priority === 1 ? 1 : 0) - (oldPriority === 1 ? 1 : 0);
        if (delta !== 0) {
          tx.update(campaignDocRef, {
            'stats.highPriorityCount': increment(delta)
          });
        }
      }
    });
  }

  /**
   * Permanently delete a Call Campaign and all its associated CallCampaignItem records (Admin/Manager).
   */
  async deleteCampaign(campaignId: string): Promise<void> {
    const q = query(this.itemsCollection, where('campaignId', '==', campaignId));
    const snap = await getDocs(q);

    const batches: any[] = [];
    let currentBatch = writeBatch(this.firestore);
    let opCount = 0;

    snap.forEach((docSnap) => {
      if (opCount >= 490) {
        batches.push(currentBatch);
        currentBatch = writeBatch(this.firestore);
        opCount = 0;
      }
      currentBatch.delete(docSnap.ref);
      opCount++;
    });

    if (opCount >= 490) {
      batches.push(currentBatch);
      currentBatch = writeBatch(this.firestore);
    }

    const campaignDocRef = doc(this.firestore, `call_campaigns/${campaignId}`);
    currentBatch.delete(campaignDocRef);
    batches.push(currentBatch);

    for (const b of batches) {
      await b.commit();
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 3. TEMPLATE INTERPOLATION HELPER
  // ══════════════════════════════════════════════════════════════

  private formatReadableYmd(ymd: string | null | undefined, fallback: string): string {
    if (!ymd) return fallback;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
    if (!match) return ymd;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthIdx = Number(match[2]) - 1;
    const day = Number(match[3]);
    if (monthIdx < 0 || monthIdx > 11) return ymd;
    return `${months[monthIdx]} ${day}, ${match[1]}`;
  }

  interpolateScript(
    template: string,
    member: MemberCallSnapshot,
    staffName = 'Staff'
  ): string {
    if (!template) return '';

    return template
      .replace(/{firstName}/g, member.firstName || 'Member')
      .replace(/{name}/g, member.name || 'Member')
      .replace(/{goal}/g, member.fitnessGoal || 'fitness')
      .replace(/{expirationDate}/g, this.formatReadableYmd(member.membershipExpiration, 'soon'))
      .replace(/{trainingExpirationDate}/g, this.formatReadableYmd(member.trainingExpiration, 'soon'))
      .replace(/{lastCheckInDate}/g, this.formatReadableYmd(member.lastCheckInDate, 'recently'))
      .replace(/{staffName}/g, staffName);
  }
}

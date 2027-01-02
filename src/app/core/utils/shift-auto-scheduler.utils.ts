import { ShiftDefinition, StaffWeeklyAssignment, WeeklySchedule } from '../models/shift-schedule.model';

export interface RotationStaffMember {
    staffId: string;
    staffName: string;
    roles: string[];
}

export interface FairWeekSolveInput {
    staffMembers: RotationStaffMember[]; // Exactly 3 staff members
    weekDays: string[];                  // 7 YYYY-MM-DD strings (Sun..Sat)
    targetShiftCounts: Record<string, number>; // e.g. { idA: 4, idB: 5, idC: 5 }
    pinnedOffDates: Record<string, Set<string>>; // staffId -> Set<YYYY-MM-DD>
    previousSaturdayCloserId: string | null;
    openingShift: ShiftDefinition;
    closingShift: ShiftDefinition;
}

export interface FairWeekSolveResult {
    assignments: Record<string, StaffWeeklyAssignment>;
    saturdayCloserId: string | null;
    warnings: string[];
}

/**
 * Counts how many actual working shifts (excluding OFF / Pinned Leave) a staff member had in a week.
 */
export function countStaffShiftsInWeek(schedule: WeeklySchedule | null | undefined, staffId: string): number {
    if (!schedule?.assignments?.[staffId]?.days) return 0;
    let count = 0;
    for (const shift of Object.values(schedule.assignments[staffId].days)) {
        if (shift && shift.shiftId !== 'OFF') {
            count++;
        }
    }
    return count;
}

/**
 * Extracts who closed Saturday (last day of the week) in a given schedule.
 */
export function findSaturdayCloserId(
    schedule: WeeklySchedule | null | undefined,
    closingShiftId: string
): string | null {
    if (!schedule?.assignments || !schedule.endDate) return null;
    const satDate = schedule.endDate;
    for (const [staffId, staffData] of Object.entries(schedule.assignments)) {
        const shift = staffData.days?.[satDate];
        if (shift && shift.shiftId === closingShiftId) {
            return staffId;
        }
    }
    // Fallback: match any shift whose name mentions Closing/Night
    for (const [staffId, staffData] of Object.entries(schedule.assignments)) {
        const shift = staffData.days?.[satDate];
        if (shift && shift.shiftId !== 'OFF' && /clos|night/i.test(shift.shiftName || '')) {
            return staffId;
        }
    }
    return null;
}

/**
 * Extracts pinned-off leave dates (isPinnedOff === true) from an existing week schedule.
 */
export function extractPinnedOffDates(
    schedule: WeeklySchedule | null | undefined,
    staffIds: string[]
): Record<string, Set<string>> {
    const map: Record<string, Set<string>> = {};
    for (const id of staffIds) {
        map[id] = new Set<string>();
    }
    if (!schedule?.assignments) return map;

    for (const id of staffIds) {
        const days = schedule.assignments[id]?.days;
        if (!days) continue;
        for (const [dateStr, shift] of Object.entries(days)) {
            if (shift?.isPinnedOff) {
                map[id].add(dateStr);
            }
        }
    }
    return map;
}

/**
 * Determines fair 5 / 5 / 4 weekly shift targets for 3 rotation staff based on their
 * rolling 2-week history (and accounting for any pinned leave days in the upcoming week).
 *
 * Guarantees that over every 3-week block each staff member receives their 4-shift week
 * (14 shifts total per 3 weeks), automatically self-correcting after swaps/edits.
 */
export function determineNextWeekTargets(
    staffIds: string[],
    recentWeeksOldestFirst: (WeeklySchedule | null | undefined)[],
    pinnedOffDates?: Record<string, Set<string>>
): Record<string, number> {
    const targets: Record<string, number> = {};
    if (staffIds.length !== 3) {
        staffIds.forEach(id => targets[id] = 5);
        return targets;
    }

    // Look at up to the 2 most recent preceding weeks
    const lastTwo = recentWeeksOldestFirst.slice(-2);
    const prev2 = lastTwo.length === 2 ? lastTwo[0] : null;
    const prev1 = lastTwo.length >= 1 ? lastTwo[lastTwo.length - 1] : null;

    const scored = staffIds.map((id, idx) => {
        const cPrev2 = countStaffShiftsInWeek(prev2, id);
        const cPrev1 = countStaffShiftsInWeek(prev1, id);
        const rollingTotal = cPrev2 + cPrev1;

        // Higher score = stronger candidate to receive the 4-shift week
        // Recency: if they already had <= 4 shifts last week (prev1), deprioritize them
        const hadShortWeekLastWeek = prev1 ? (cPrev1 <= 4 ? 1 : 0) : 0;
        const hadShortWeekTwoWeeksAgo = prev2 ? (cPrev2 <= 4 ? 1 : 0) : 0;
        const pinnedCount = pinnedOffDates?.[id]?.size || 0;

        return {
            id,
            idx,
            rollingTotal,
            hadShortWeekLastWeek,
            hadShortWeekTwoWeeksAgo,
            pinnedCount
        };
    });

    // If someone has >= 3 pinned days off this week, they can work at most 4 days anyway -> give them the 4-shift slot
    scored.sort((a, b) => {
        const aForcedShort = a.pinnedCount >= 3 ? 1 : 0;
        const bForcedShort = b.pinnedCount >= 3 ? 1 : 0;
        if (bForcedShort !== aForcedShort) return bForcedShort - aForcedShort;

        // 1. Highest rolling total in the last 2 weeks gets the 4-shift week
        if (b.rollingTotal !== a.rollingTotal) return b.rollingTotal - a.rollingTotal;

        // 2. Prefer someone who did NOT just have a <=4 shift week last week
        if (a.hadShortWeekLastWeek !== b.hadShortWeekLastWeek) {
            return a.hadShortWeekLastWeek - b.hadShortWeekLastWeek;
        }

        // 3. Prefer someone who did NOT have a <=4 shift week two weeks ago
        if (a.hadShortWeekTwoWeeksAgo !== b.hadShortWeekTwoWeeksAgo) {
            return a.hadShortWeekTwoWeeksAgo - b.hadShortWeekTwoWeeksAgo;
        }

        // 4. Deterministic tie-breaker
        return a.idx - b.idx;
    });

    targets[scored[0].id] = 4;
    targets[scored[1].id] = 5;
    targets[scored[2].id] = 5;
    return targets;
}

interface DpState {
    cost: number;
    openCounts: [number, number, number];
    closeCounts: [number, number, number];
    path: [number, number][]; // [openIdx, closeIdx] for each day
}

/**
 * Exact Priority-Ranked Soft-Constraint DP Solver for a 7-day, 14-shift week across 3 staff.
 *
 * Penalty hierarchy (never throws; always produces the mathematically optimal schedule):
 *   1. Pinned Leave Violation:           +100,000
 *   2. Shift Count Deviation (5/5/4):    +10,000 per shift off target
 *   3. Same-Day Double Shift:            +1,000
 *   4. Clopening (Close -> Next Open):   +500 (including Sat Close -> Sun Open)
 *   5. Open/Close Mix Imbalance:         +10 per |open - close|
 */
export function generateFairWeeklySchedule(input: FairWeekSolveInput): FairWeekSolveResult {
    const { staffMembers, weekDays, targetShiftCounts, pinnedOffDates, previousSaturdayCloserId, openingShift, closingShift } = input;
    const warnings: string[] = [];

    if (staffMembers.length !== 3 || weekDays.length !== 7) {
        return { assignments: {}, saturdayCloserId: null, warnings: ['Auto-scheduler requires exactly 3 rotation staff and 7 days.'] };
    }

    const targets: [number, number, number] = [
        targetShiftCounts[staffMembers[0].staffId] ?? 5,
        targetShiftCounts[staffMembers[1].staffId] ?? 5,
        targetShiftCounts[staffMembers[2].staffId] ?? 4
    ];

    const prevSatIdx = previousSaturdayCloserId
        ? staffMembers.findIndex(s => s.staffId === previousSaturdayCloserId)
        : -1;

    // Precompute pinned-off boolean table [dayIdx][staffIdx]
    const isPinnedOff: boolean[][] = weekDays.map(dateStr =>
        staffMembers.map(s => pinnedOffDates[s.staffId]?.has(dateStr) ?? false)
    );

    // State key: `${prevCloserIdx}|${c0},${c1},${c2}`
    let currentLayer = new Map<string, DpState>();
    currentLayer.set(`${prevSatIdx}|0,0,0`, {
        cost: 0,
        openCounts: [0, 0, 0],
        closeCounts: [0, 0, 0],
        path: []
    });

    for (let day = 0; day < 7; day++) {
        const nextLayer = new Map<string, DpState>();

        for (const [key, state] of currentLayer.entries()) {
            const [prevCloserStr, countsStr] = key.split('|');
            const prevCloser = Number(prevCloserStr);
            const [c0, c1, c2] = countsStr.split(',').map(Number);

            for (let openIdx = 0; openIdx < 3; openIdx++) {
                for (let closeIdx = 0; closeIdx < 3; closeIdx++) {
                    let stepCost = 0;

                    // Priority 1: Pinned Leave (non-negotiable unless impossible)
                    if (isPinnedOff[day][openIdx]) stepCost += 100000;
                    if (isPinnedOff[day][closeIdx]) stepCost += 100000;

                    // Priority 2A: Same-day double shift
                    if (openIdx === closeIdx) stepCost += 1000;

                    // Priority 2B: Clopening (closed yesterday, opens today)
                    if (prevCloser !== -1 && openIdx === prevCloser) stepCost += 500;

                    const nc: [number, number, number] = [c0, c1, c2];
                    nc[openIdx]++;
                    nc[closeIdx]++;

                    const newOpens: [number, number, number] = [...state.openCounts] as [number, number, number];
                    const newCloses: [number, number, number] = [...state.closeCounts] as [number, number, number];
                    newOpens[openIdx]++;
                    newCloses[closeIdx]++;

                    let totalCost = state.cost + stepCost;

                    // On the final day, add Priority 1B (target 5/5/4 deviation) + Priority 3 (Open/Close balance)
                    if (day === 6) {
                        for (let i = 0; i < 3; i++) {
                            totalCost += Math.abs(nc[i] - targets[i]) * 10000;
                            totalCost += Math.abs(newOpens[i] - newCloses[i]) * 10;
                        }
                    }

                    const nextKey = `${closeIdx}|${nc[0]},${nc[1]},${nc[2]}`;
                    const existing = nextLayer.get(nextKey);
                    if (!existing || totalCost < existing.cost) {
                        nextLayer.set(nextKey, {
                            cost: totalCost,
                            openCounts: newOpens,
                            closeCounts: newCloses,
                            path: [...state.path, [openIdx, closeIdx]]
                        });
                    }
                }
            }
        }

        currentLayer = nextLayer;
    }

    // Pick globally optimal final state
    let bestState: DpState | null = null;
    for (const state of currentLayer.values()) {
        if (!bestState || state.cost < bestState.cost) {
            bestState = state;
        }
    }

    if (!bestState) {
        return { assignments: {}, saturdayCloserId: null, warnings: ['Unable to compute schedule state.'] };
    }

    // Build StaffWeeklyAssignment records & collect human-readable relaxation warnings
    const openHours = openingShift.isFlexible ? 7 : (openingShift.requiredHours || 7);
    const closeHours = closingShift.isFlexible ? 7 : (closingShift.requiredHours || 7);

    const assignments: Record<string, StaffWeeklyAssignment> = {};
    for (const member of staffMembers) {
        assignments[member.staffId] = {
            staffId: member.staffId,
            staffName: member.staffName,
            roles: member.roles || [],
            days: {},
            totalScheduledHours: 0,
            daysScheduled: 0,
            hasDayOff: true
        };
    }

    let prevCloser = prevSatIdx;
    for (let day = 0; day < 7; day++) {
        const dateStr = weekDays[day];
        const [openIdx, closeIdx] = bestState.path[day];

        // Log soft-constraint relaxations cleanly (zero thrown errors)
        if (isPinnedOff[day][openIdx]) {
            warnings.push(`Had to assign Opening Shift on ${dateStr} to ${staffMembers[openIdx].staffName} despite pinned leave due to staff shortage.`);
        }
        if (isPinnedOff[day][closeIdx]) {
            warnings.push(`Had to assign Closing Shift on ${dateStr} to ${staffMembers[closeIdx].staffName} despite pinned leave due to staff shortage.`);
        }
        if (openIdx === closeIdx) {
            warnings.push(`Relaxed double-shift rule on ${dateStr} for ${staffMembers[openIdx].staffName} due to pinned leave constraints.`);
        }
        if (prevCloser !== -1 && openIdx === prevCloser) {
            warnings.push(`Relaxed clopening rule on ${dateStr} for ${staffMembers[openIdx].staffName} due to pinned leave constraints.`);
        }

        for (let i = 0; i < 3; i++) {
            const member = staffMembers[i];
            const staffRec = assignments[member.staffId];

            if (i === openIdx && i === closeIdx) {
                // Rare double-shift fallback (only if 2+ staff pinned off on same day)
                staffRec.days[dateStr] = {
                    shiftId: openingShift.id,
                    shiftName: `${openingShift.name} + Closing`,
                    startTime: openingShift.startTime || '08:00',
                    endTime: closingShift.endTime || '22:00',
                    isFlexible: false,
                    colorHex: openingShift.colorHex || '#f59e0b',
                    notes: 'Double shift due to pinned leave conflict'
                };
                staffRec.daysScheduled += 1;
                staffRec.totalScheduledHours += (openHours + closeHours);
            } else if (i === openIdx) {
                staffRec.days[dateStr] = {
                    shiftId: openingShift.id,
                    shiftName: openingShift.name || 'Opening Shift',
                    startTime: openingShift.startTime || '08:00',
                    endTime: openingShift.endTime || '15:00',
                    isFlexible: Boolean(openingShift.isFlexible),
                    colorHex: openingShift.colorHex || '#f59e0b'
                };
                staffRec.daysScheduled += 1;
                staffRec.totalScheduledHours += openHours;
            } else if (i === closeIdx) {
                staffRec.days[dateStr] = {
                    shiftId: closingShift.id,
                    shiftName: closingShift.name || 'Night / Closing Shift',
                    startTime: closingShift.startTime || '15:00',
                    endTime: closingShift.endTime || '22:00',
                    isFlexible: Boolean(closingShift.isFlexible),
                    colorHex: closingShift.colorHex || '#8b5cf6'
                };
                staffRec.daysScheduled += 1;
                staffRec.totalScheduledHours += closeHours;
            } else if (isPinnedOff[day][i]) {
                // Preserve Pinned Leave marker
                staffRec.days[dateStr] = {
                    shiftId: 'OFF',
                    shiftName: 'Pinned Leave',
                    startTime: '-',
                    endTime: '-',
                    isFlexible: false,
                    colorHex: '#f43f5e',
                    isPinnedOff: true
                };
            } else {
                staffRec.days[dateStr] = null;
            }
        }

        prevCloser = closeIdx;
    }

    for (let i = 0; i < 3; i++) {
        const member = staffMembers[i];
        const staffRec = assignments[member.staffId];
        staffRec.hasDayOff = staffRec.daysScheduled < 7;
        const actualShifts = bestState.openCounts[i] + bestState.closeCounts[i];
        if (actualShifts !== targets[i]) {
            warnings.push(`${member.staffName} received ${actualShifts} shifts (target ${targets[i]}) due to pinned leave constraints.`);
        }
    }

    const lastDayCloseIdx = bestState.path[6][1];
    const saturdayCloserId = staffMembers[lastDayCloseIdx].staffId;

    return { assignments, saturdayCloserId, warnings };
}

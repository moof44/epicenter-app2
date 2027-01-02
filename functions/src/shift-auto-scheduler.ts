/**
 * 3-Week Fair Shift Auto-Scheduler (Cloud Functions mirror of shift-auto-scheduler.utils.ts)
 * Priority-ranked exact DP solver — guaranteed zero errors even when pinned leaves conflict.
 */

export interface RotationStaffMember {
    staffId: string;
    staffName: string;
    roles: string[];
}

export interface ShiftDefLike {
    id: string;
    name: string;
    startTime: string;
    endTime: string;
    requiredHours: number;
    isFlexible?: boolean;
    colorHex?: string;
}

export interface FairWeekSolveInput {
    staffMembers: RotationStaffMember[];
    weekDays: string[];
    targetShiftCounts: Record<string, number>;
    pinnedOffDates: Record<string, Set<string>>;
    previousSaturdayCloserId: string | null;
    openingShift: ShiftDefLike;
    closingShift: ShiftDefLike;
}

export interface FairWeekSolveResult {
    assignments: Record<string, any>;
    saturdayCloserId: string | null;
    warnings: string[];
}

export function countStaffShiftsInWeek(schedule: any, staffId: string): number {
    if (!schedule?.assignments?.[staffId]?.days) return 0;
    let count = 0;
    for (const shift of Object.values<any>(schedule.assignments[staffId].days)) {
        if (shift && shift.shiftId !== 'OFF') {
            count++;
        }
    }
    return count;
}

export function findSaturdayCloserId(schedule: any, closingShiftId: string): string | null {
    if (!schedule?.assignments || !schedule.endDate) return null;
    const satDate = schedule.endDate;
    for (const [staffId, staffData] of Object.entries<any>(schedule.assignments)) {
        const shift = staffData.days?.[satDate];
        if (shift && shift.shiftId === closingShiftId) {
            return staffId;
        }
    }
    for (const [staffId, staffData] of Object.entries<any>(schedule.assignments)) {
        const shift = staffData.days?.[satDate];
        if (shift && shift.shiftId !== 'OFF' && /clos|night/i.test(shift.shiftName || '')) {
            return staffId;
        }
    }
    return null;
}

export function extractPinnedOffDates(schedule: any, staffIds: string[]): Record<string, Set<string>> {
    const map: Record<string, Set<string>> = {};
    for (const id of staffIds) {
        map[id] = new Set<string>();
    }
    if (!schedule?.assignments) return map;

    for (const id of staffIds) {
        const days = schedule.assignments[id]?.days;
        if (!days) continue;
        for (const [dateStr, shift] of Object.entries<any>(days)) {
            if (shift?.isPinnedOff) {
                map[id].add(dateStr);
            }
        }
    }
    return map;
}

export function determineNextWeekTargets(
    staffIds: string[],
    recentWeeksOldestFirst: any[],
    pinnedOffDates?: Record<string, Set<string>>
): Record<string, number> {
    const targets: Record<string, number> = {};
    if (staffIds.length !== 3) {
        staffIds.forEach(id => targets[id] = 5);
        return targets;
    }

    const lastTwo = recentWeeksOldestFirst.slice(-2);
    const prev2 = lastTwo.length === 2 ? lastTwo[0] : null;
    const prev1 = lastTwo.length >= 1 ? lastTwo[lastTwo.length - 1] : null;

    const scored = staffIds.map((id, idx) => {
        const cPrev2 = countStaffShiftsInWeek(prev2, id);
        const cPrev1 = countStaffShiftsInWeek(prev1, id);
        const rollingTotal = cPrev2 + cPrev1;
        const hadShortWeekLastWeek = prev1 ? (cPrev1 <= 4 ? 1 : 0) : 0;
        const hadShortWeekTwoWeeksAgo = prev2 ? (cPrev2 <= 4 ? 1 : 0) : 0;
        const pinnedCount = pinnedOffDates?.[id]?.size || 0;

        return { id, idx, rollingTotal, hadShortWeekLastWeek, hadShortWeekTwoWeeksAgo, pinnedCount };
    });

    scored.sort((a, b) => {
        const aForcedShort = a.pinnedCount >= 3 ? 1 : 0;
        const bForcedShort = b.pinnedCount >= 3 ? 1 : 0;
        if (bForcedShort !== aForcedShort) return bForcedShort - aForcedShort;
        if (b.rollingTotal !== a.rollingTotal) return b.rollingTotal - a.rollingTotal;
        if (a.hadShortWeekLastWeek !== b.hadShortWeekLastWeek) return a.hadShortWeekLastWeek - b.hadShortWeekLastWeek;
        if (a.hadShortWeekTwoWeeksAgo !== b.hadShortWeekTwoWeeksAgo) return a.hadShortWeekTwoWeeksAgo - b.hadShortWeekTwoWeeksAgo;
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
    path: Array<[number, number]>;
}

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

    const isPinnedOff: boolean[][] = weekDays.map(dateStr =>
        staffMembers.map(s => pinnedOffDates[s.staffId]?.has(dateStr) ?? false)
    );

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
                    if (isPinnedOff[day][openIdx]) stepCost += 100000;
                    if (isPinnedOff[day][closeIdx]) stepCost += 100000;
                    if (openIdx === closeIdx) stepCost += 1000;
                    if (prevCloser !== -1 && openIdx === prevCloser) stepCost += 500;

                    const nc: [number, number, number] = [c0, c1, c2];
                    nc[openIdx]++;
                    nc[closeIdx]++;

                    const newOpens: [number, number, number] = [...state.openCounts] as [number, number, number];
                    const newCloses: [number, number, number] = [...state.closeCounts] as [number, number, number];
                    newOpens[openIdx]++;
                    newCloses[closeIdx]++;

                    let totalCost = state.cost + stepCost;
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

    let bestState: DpState | null = null;
    for (const state of currentLayer.values()) {
        if (!bestState || state.cost < bestState.cost) {
            bestState = state;
        }
    }

    if (!bestState) {
        return { assignments: {}, saturdayCloserId: null, warnings: ['Unable to compute schedule state.'] };
    }

    const openHours = openingShift.isFlexible ? 7 : (openingShift.requiredHours || 7);
    const closeHours = closingShift.isFlexible ? 7 : (closingShift.requiredHours || 7);

    const assignments: Record<string, any> = {};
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

        if (isPinnedOff[day][openIdx]) {
            warnings.push(`Assigned Opening Shift on ${dateStr} to ${staffMembers[openIdx].staffName} despite pinned leave due to staff shortage.`);
        }
        if (isPinnedOff[day][closeIdx]) {
            warnings.push(`Assigned Closing Shift on ${dateStr} to ${staffMembers[closeIdx].staffName} despite pinned leave due to staff shortage.`);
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

    return {
        assignments,
        saturdayCloserId: staffMembers[bestState.path[6][1]].staffId,
        warnings
    };
}

import { Component, inject, OnInit, signal, computed, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { MatDividerModule } from '@angular/material/divider';
import { ShiftScheduleService, formatShiftSchedule, formatTime12Hour } from '../../../../core/services/shift-schedule.service';
import { AuthService } from '../../../../core/services/auth.service';
import { UserService } from '../../../../core/services/user.service';
import {
  WeeklySchedule,
  ShiftDefinition,
  StaffWeeklyAssignment,
  DayShiftAssignment,
  ShiftSwapRequest,
  ShiftAutoScheduleConfig
} from '../../../../core/models/shift-schedule.model';
import { User } from '../../../../core/models/user.model';
import { ShiftDefinitionModalComponent } from '../../components/shift-definition-modal/shift-definition-modal';
import { ShiftSwapModalComponent } from '../../components/shift-swap-modal/shift-swap-modal';
import { AutoScheduleConfigModalComponent } from '../../components/auto-schedule-config-modal/auto-schedule-config-modal';
import { countStaffShiftsInWeek } from '../../../../core/utils/shift-auto-scheduler.utils';
import { Subscription } from 'rxjs';
import { fadeIn } from '../../../../core/animations/animations';

@Component({
  selector: 'app-shift-schedules',
  standalone: true,
  imports: [
    CommonModule, FormsModule, MatCardModule, MatButtonModule, MatIconModule,
    MatSelectModule, MatFormFieldModule, MatChipsModule, MatDialogModule,
    MatSnackBarModule, MatProgressSpinnerModule, MatTooltipModule, MatMenuModule, MatDividerModule
  ],
  templateUrl: './shift-schedules.html',
  styleUrl: './shift-schedules.css',
  animations: [fadeIn]
})
export class ShiftSchedulesComponent implements OnInit, OnDestroy {
  private scheduleService = inject(ShiftScheduleService);
  private authService = inject(AuthService);
  private userService = inject(UserService);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);

  formatShiftSchedule = formatShiftSchedule;
  formatTime12Hour = formatTime12Hour;

  currentUser = this.authService.userProfile;
  currentDate = signal<Date>(new Date());
  
  weekInfo = computed(() => {
    return this.scheduleService.getWeekRange(this.currentDate());
  });

  staffList = signal<User[]>([]);
  shiftDefinitions = signal<ShiftDefinition[]>([]);
  currentSchedule = signal<WeeklySchedule | null>(null);
  pendingSwaps = signal<ShiftSwapRequest[]>([]);
  isLoading = signal<boolean>(true);
  isCopying = signal<boolean>(false);
  isGenerating = signal<boolean>(false);
  autoScheduleConfig = signal<ShiftAutoScheduleConfig | null>(null);
  threeWeekFairness = signal<{
    weekLabels: string[];
    staffStats: { staffId: string; staffName: string; perWeek: number[]; total: number }[];
    isBalanced: boolean;
  } | null>(null);

  // Mobile active day index (0..6)
  activeMobileDayIndex = signal<number>(0);

  private scheduleSub?: Subscription;
  private swapSub?: Subscription;
  private configSub?: Subscription;

  get isManagerOrAdmin(): boolean {
    return this.authService.hasAnyRole(['ADMIN', 'MANAGER']);
  }

  // Today in Manila
  todayStr = computed(() => this.scheduleService.getTodayManilaDateStr());

  // My upcoming shifts for the active week
  myWeeklyShifts = computed(() => {
    const user = this.currentUser();
    const sched = this.currentSchedule();
    const days = this.weekInfo().days;
    if (!user?.uid || !sched?.assignments?.[user.uid]) return [];

    const staffAssignment = sched.assignments[user.uid];
    return days.map(d => {
      const shift = staffAssignment.days?.[d.dateStr] || null;
      return {
        ...d,
        isToday: d.dateStr === this.todayStr(),
        shift
      };
    });
  });

  ngOnInit(): void {
    // Set mobile active day to today if in current week
    this.syncMobileActiveDay();
    this.loadDefinitions();
    this.loadStaffUsers();
    this.loadAutoScheduleConfig();
    this.loadScheduleForWeek();
    this.loadPendingSwaps();
  }

  ngOnDestroy(): void {
    this.scheduleSub?.unsubscribe();
    this.swapSub?.unsubscribe();
    this.configSub?.unsubscribe();
  }

  private syncMobileActiveDay(): void {
    const today = this.scheduleService.getTodayManilaDateStr();
    const days = this.weekInfo().days;
    const index = days.findIndex(d => d.dateStr === today);
    this.activeMobileDayIndex.set(index >= 0 ? index : 0);
  }

  loadDefinitions(): void {
    this.scheduleService.getShiftDefinitions().subscribe(defs => {
      this.shiftDefinitions.set(defs);
    });
  }

  loadStaffUsers(): void {
    this.userService.getStaffUsers().subscribe(users => {
      this.staffList.set((users || []).filter(u => u.isActive !== false));
      this.refreshThreeWeekFairness();
    });
  }

  loadAutoScheduleConfig(): void {
    this.configSub?.unsubscribe();
    this.configSub = this.scheduleService.getAutoScheduleConfig().subscribe({
      next: (cfg) => {
        this.autoScheduleConfig.set(cfg || null);
        this.refreshThreeWeekFairness();
      },
      error: (err) => console.warn('Error loading auto-schedule config:', err)
    });
  }

  loadScheduleForWeek(): void {
    this.isLoading.set(true);
    this.scheduleSub?.unsubscribe();

    const weekId = this.weekInfo().weekId;
    this.scheduleSub = this.scheduleService.getWeeklySchedule(weekId).subscribe({
      next: (sched) => {
        this.currentSchedule.set(sched);
        this.isLoading.set(false);
        this.refreshThreeWeekFairness();
      },
      error: (err) => {
        console.error('Error loading schedule:', err);
        this.isLoading.set(false);
      }
    });
  }

  async refreshThreeWeekFairness(): Promise<void> {
    const cfg = this.autoScheduleConfig();
    const staff = this.staffList();
    let poolIds: string[] = [];

    if (cfg?.rotationStaffIds?.length === 3) {
      poolIds = cfg.rotationStaffIds;
    } else if (staff.length > 0) {
      poolIds = staff
        .filter(u => !u.roles?.includes('ADMIN') && !u.roles?.includes('MANAGER'))
        .slice(0, 3)
        .map(u => u.uid);
    }

    if (poolIds.length !== 3) {
      this.threeWeekFairness.set(null);
      return;
    }

    const baseSunday = new Date(this.weekInfo().startDate + 'T00:00:00');
    const weekRanges = [0, 1, 2].map(offset => {
      const d = new Date(baseSunday);
      d.setDate(baseSunday.getDate() + offset * 7);
      return this.scheduleService.getWeekRange(d);
    });

    try {
      const schedules = await Promise.all(
        weekRanges.map((wr, idx) =>
          idx === 0 && this.currentSchedule()?.id === wr.weekId
            ? Promise.resolve(this.currentSchedule())
            : this.scheduleService.getWeeklyScheduleOnce(wr.weekId)
        )
      );

      const staffStats = poolIds.map(id => {
        const user = staff.find(u => u.uid === id);
        const perWeek = schedules.map(s => countStaffShiftsInWeek(s, id));
        const total = perWeek.reduce((a, b) => a + b, 0);
        return {
          staffId: id,
          staffName: user?.displayName || 'Staff',
          perWeek,
          total
        };
      });

      const totals = staffStats.map(s => s.total);
      const isBalanced = totals.every(t => t === 14) || (Math.max(...totals) - Math.min(...totals) <= 1 && Math.max(...totals) > 0);
      const weekLabels = weekRanges.map(wr => wr.days[0].formattedDate);

      this.threeWeekFairness.set({ weekLabels, staffStats, isBalanced });
    } catch (err) {
      console.warn('Unable to compute 3-week fairness monitor:', err);
    }
  }

  loadPendingSwaps(): void {
    if (this.isManagerOrAdmin) {
      this.swapSub = this.scheduleService.getPendingSwapRequests().subscribe(reqs => {
        this.pendingSwaps.set(reqs || []);
      });
    }
  }

  // Week Navigation
  prevWeek(): void {
    const d = new Date(this.currentDate());
    d.setDate(d.getDate() - 7);
    this.currentDate.set(d);
    this.syncMobileActiveDay();
    this.loadScheduleForWeek();
  }

  nextWeek(): void {
    const d = new Date(this.currentDate());
    d.setDate(d.getDate() + 7);
    this.currentDate.set(d);
    this.syncMobileActiveDay();
    this.loadScheduleForWeek();
  }

  todayWeek(): void {
    this.currentDate.set(new Date());
    this.syncMobileActiveDay();
    this.loadScheduleForWeek();
  }

  isPast(dateStr: string): boolean {
    return this.scheduleService.isPastDate(dateStr);
  }

  // Assignment helpers
  getStaffAssignment(staffId: string): StaffWeeklyAssignment | undefined {
    return this.currentSchedule()?.assignments?.[staffId];
  }

  getDayShift(staffId: string, dateStr: string): DayShiftAssignment | null {
    return this.currentSchedule()?.assignments?.[staffId]?.days?.[dateStr] || null;
  }

  async assignShift(staff: User, dateStr: string, shift: ShiftDefinition | null): Promise<void> {
    if (!this.isManagerOrAdmin) {
      this.snackBar.open('Only Managers and Admins can assign shifts.', 'Close', { duration: 3000 });
      return;
    }

    if (this.isPast(dateStr)) {
      this.snackBar.open('Past schedules are locked and cannot be modified.', 'Close', { duration: 3000 });
      return;
    }

    const weekInfo = this.weekInfo();
    const dayAssignment: DayShiftAssignment | null = shift ? {
      shiftId: shift.id,
      shiftName: shift.name || 'Shift',
      startTime: shift.startTime || '08:00',
      endTime: shift.endTime || '15:00',
      isFlexible: Boolean(shift.isFlexible),
      colorHex: shift.colorHex || '#0284c7'
    } : null;

    try {
      await this.scheduleService.updateDayAssignment(
        weekInfo.weekId,
        weekInfo.startDate,
        weekInfo.endDate,
        staff.uid,
        staff.displayName,
        staff.roles || [],
        dateStr,
        dayAssignment
      );
      this.refreshThreeWeekFairness();
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to update shift', 'Close', { duration: 4000 });
    }
  }

  async pinDayOff(staff: User, dateStr: string): Promise<void> {
    if (!this.isManagerOrAdmin) {
      this.snackBar.open('Only Managers and Admins can pin leave days.', 'Close', { duration: 3000 });
      return;
    }

    if (this.isPast(dateStr)) {
      this.snackBar.open('Past schedules are locked and cannot be modified.', 'Close', { duration: 3000 });
      return;
    }

    const weekInfo = this.weekInfo();
    const pinnedOff: DayShiftAssignment = {
      shiftId: 'OFF',
      shiftName: 'Pinned Leave',
      startTime: '-',
      endTime: '-',
      isFlexible: false,
      colorHex: '#f43f5e',
      isPinnedOff: true
    };

    try {
      await this.scheduleService.updateDayAssignment(
        weekInfo.weekId,
        weekInfo.startDate,
        weekInfo.endDate,
        staff.uid,
        staff.displayName,
        staff.roles || [],
        dateStr,
        pinnedOff
      );
      this.snackBar.open(`Pinned non-negotiable leave for ${staff.displayName} on ${dateStr}.`, 'Close', { duration: 3000 });
      this.refreshThreeWeekFairness();
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to pin leave day', 'Close', { duration: 4000 });
    }
  }

  openAutoScheduleConfig(): void {
    const dialogRef = this.dialog.open(AutoScheduleConfigModalComponent, {
      width: '620px',
      maxWidth: '95vw',
      data: {
        config: this.autoScheduleConfig(),
        staffList: this.staffList(),
        shiftDefinitions: this.shiftDefinitions()
      }
    });

    dialogRef.afterClosed().subscribe(saved => {
      if (saved) {
        this.autoScheduleConfig.set(saved);
        this.refreshThreeWeekFairness();
      }
    });
  }

  async generateThreeWeeks(): Promise<void> {
    if (!this.isManagerOrAdmin || this.isGenerating()) return;

    const cfg = this.autoScheduleConfig();
    if (!cfg || cfg.rotationStaffIds?.length !== 3) {
      this.snackBar.open('Please select the 3 rotation staff members in Auto-Schedule Settings first.', 'Close', { duration: 4000 });
      this.openAutoScheduleConfig();
      return;
    }

    const allStaff = this.staffList();
    const rotationStaff = cfg.rotationStaffIds
      .map(id => allStaff.find(u => u.uid === id))
      .filter((u): u is User => !!u)
      .map(u => ({ staffId: u.uid, staffName: u.displayName, roles: u.roles || [] }));

    if (rotationStaff.length !== 3) {
      this.snackBar.open('One or more rotation staff are inactive or missing. Please update Auto-Schedule Settings.', 'Close', { duration: 4000 });
      this.openAutoScheduleConfig();
      return;
    }

    const defs = this.shiftDefinitions();
    const openingShift = defs.find(d => d.id === cfg.openingShiftId) || defs[0];
    const closingShift = defs.find(d => d.id === cfg.closingShiftId) || defs.find(d => d.id === 'night') || defs[1];

    if (!openingShift || !closingShift) {
      this.snackBar.open('Opening or Closing shift definition not found.', 'Close', { duration: 3500 });
      return;
    }

    // Never overwrite past days: if viewed week contains past dates, start from next Sunday
    const currentWeek = this.weekInfo();
    const hasPastDays = currentWeek.days.some(d => this.isPast(d.dateStr));
    const startSunday = new Date(currentWeek.startDate + 'T00:00:00');
    if (hasPastDays) {
      startSunday.setDate(startSunday.getDate() + 7);
    }

    const firstWeek = this.scheduleService.getWeekRange(startSunday);
    const endSunday = new Date(startSunday);
    endSunday.setDate(startSunday.getDate() + 14);
    const thirdWeek = this.scheduleService.getWeekRange(endSunday);

    const confirmed = confirm(
      `Generate fair 3-week schedule (${firstWeek.startDate} to ${thirdWeek.endDate}) for ${rotationStaff.map(s => s.staffName).join(', ')}?\n\n` +
      `• Enforces 5/5/4 equal 3-week rotation (14 shifts each)\n` +
      `• Blocks double shifts & clopenings (Close → Next Open)\n` +
      `• Preserves all Pinned Leave days`
    );
    if (!confirmed) return;

    this.isGenerating.set(true);
    try {
      const result = await this.scheduleService.generateThreeWeekSchedule(
        startSunday,
        rotationStaff,
        openingShift,
        closingShift,
        3
      );

      await this.refreshThreeWeekFairness();

      if (result.warnings.length > 0) {
        this.snackBar.open(
          `3-week schedule generated with ${result.warnings.length} rule relaxation notice(s) due to pinned leave conflicts.`,
          'Close',
          { duration: 6000 }
        );
      } else {
        this.snackBar.open('Fair 3-week schedule generated successfully!', 'Close', { duration: 4000 });
      }
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to generate 3-week schedule', 'Close', { duration: 4000 });
    } finally {
      this.isGenerating.set(false);
    }
  }

  async copyFromPreviousWeek(): Promise<void> {
    if (!this.isManagerOrAdmin) return;

    const currentWeekInfo = this.weekInfo();
    // Compute previous week ID
    const prevDate = new Date(currentWeekInfo.startDate);
    prevDate.setDate(prevDate.getDate() - 7);
    const prevWeekInfo = this.scheduleService.getWeekRange(prevDate);

    if (!confirm('Copy shift assignments from previous week (' + prevWeekInfo.startDate + ' to ' + prevWeekInfo.endDate + ') into this week?')) {
      return;
    }

    this.isCopying.set(true);
    try {
      await this.scheduleService.copyPreviousWeek(
        currentWeekInfo.weekId,
        currentWeekInfo.startDate,
        currentWeekInfo.endDate,
        prevWeekInfo.weekId
      );
      this.snackBar.open('Successfully duplicated previous week schedule!', 'Close', { duration: 3000 });
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to copy schedule', 'Close', { duration: 4000 });
    } finally {
      this.isCopying.set(false);
    }
  }

  // Daily Headcount computation
  getDayHeadcount(dateStr: string): { total: number; opening: number; morning: number; night: number; flex: number } {
    const sched = this.currentSchedule();
    if (!sched?.assignments) return { total: 0, opening: 0, morning: 0, night: 0, flex: 0 };

    let total = 0, opening = 0, morning = 0, night = 0, flex = 0;
    for (const staff of Object.values(sched.assignments)) {
      const shift = staff.days?.[dateStr];
      if (shift && shift.shiftId !== 'OFF') {
        total++;
        if (shift.shiftId === 'opening') opening++;
        else if (shift.shiftId === 'morning') morning++;
        else if (shift.shiftId === 'night') night++;
        else flex++;
      }
    }
    return { total, opening, morning, night, flex };
  }

  // Modals
  getTotalWeeklyRosterHours(): number {
    const sched = this.currentSchedule();
    if (!sched?.assignments) return 0;
    return Object.values(sched.assignments).reduce((acc, a) => acc + (a.totalScheduledHours || 0), 0);
  }

  openShiftDefinitions(): void {
    this.dialog.open(ShiftDefinitionModalComponent, {
      width: '640px',
      maxWidth: '95vw'
    });
  }

  openShiftSwaps(): void {
    const sched = this.currentSchedule() || {
      id: this.weekInfo().weekId,
      startDate: this.weekInfo().startDate,
      endDate: this.weekInfo().endDate,
      status: 'PUBLISHED',
      assignments: {},
      createdBy: '',
      createdByName: '',
      createdAt: new Date(),
      updatedAt: new Date()
    };

    this.dialog.open(ShiftSwapModalComponent, {
      width: '680px',
      maxWidth: '95vw',
      data: {
        schedule: sched,
        weekDays: this.weekInfo().days
      }
    });
  }

  printSchedule(): void {
    window.print();
  }
}

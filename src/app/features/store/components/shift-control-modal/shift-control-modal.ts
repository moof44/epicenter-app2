import { Component, inject, OnInit, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatDividerModule } from '@angular/material/divider';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatTooltipModule } from '@angular/material/tooltip';
import { CashRegisterService } from '../../../../core/services/cash-register.service';
import { ShiftSession, ShiftSummary, DenominationBreakdown, HandoverDenominationAudit } from '../../../../core/models/cash-register.model';
import { AuthService } from '../../../../core/services/auth.service';
import { NotificationService } from '../../../../core/services/notification.service';
import { compareDenominations } from '../../../../core/utils/cash-register.utils';
import { safeToDate } from '../../../../core/utils/date.utils';

export interface DenominationItem {
  denomination: number;
  label: string;
  type: 'BILL' | 'COIN';
  count: number;
}

@Component({
  selector: 'app-shift-control-modal',
  imports: [
    CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatIconModule,
    MatInputModule, MatFormFieldModule, MatDividerModule, MatSnackBarModule,
    MatCheckboxModule, MatTooltipModule
  ],
  templateUrl: './shift-control-modal.html',
  styleUrl: './shift-control-modal.css'
})
export class ShiftControlModal implements OnInit, OnDestroy {
  private cashRegisterService = inject(CashRegisterService);
  private notificationService = inject(NotificationService);
  private dialogRef = inject(MatDialogRef<ShiftControlModal>);
  private snackBar = inject(MatSnackBar);
  readonly authService = inject(AuthService);
  currentUser = this.authService.userProfile;
  isAdmin = this.authService.isAdmin;

  private shiftSub: Subscription | null = null;
  currentShift: ShiftSession | null = null;
  lastClosedShift: ShiftSession | null = null;
  isShiftOpen = false;
  isLoading = false;
  isLoadingLastShift = true;

  // Opening form
  openingBalance = 0;
  suggestedBalance = 0;
  openingRemarks = '';
  isOpeningManualOverride = false;
  openingMismatchPrompted = false;
  handoverAudit: HandoverDenominationAudit | null = null;

  openingBillDenominations: DenominationItem[] = [
    { denomination: 1000, label: '₱1,000', type: 'BILL', count: 0 },
    { denomination: 500, label: '₱500', type: 'BILL', count: 0 },
    { denomination: 200, label: '₱200', type: 'BILL', count: 0 },
    { denomination: 100, label: '₱100', type: 'BILL', count: 0 },
    { denomination: 50, label: '₱50', type: 'BILL', count: 0 },
    { denomination: 20, label: '₱20 (Bill / Coin)', type: 'BILL', count: 0 }
  ];

  openingCoinDenominations: DenominationItem[] = [
    { denomination: 10, label: '₱10 Coin', type: 'COIN', count: 0 },
    { denomination: 5, label: '₱5 Coin', type: 'COIN', count: 0 },
    { denomination: 1, label: '₱1 Coin', type: 'COIN', count: 0 },
    { denomination: 0.25, label: '25¢ Coin', type: 'COIN', count: 0 }
  ];

  // Closing form & Multi-step wizard
  closingStep: 'SUMMARY' | 'COUNT' = 'SUMMARY';
  actualClosingBalance = 0;
  closingRemarks = '';
  closingMismatchPrompted = false;
  shiftSummary: ShiftSummary | null = null;
  isManualOverride = false;

  billDenominations: DenominationItem[] = [
    { denomination: 1000, label: '₱1,000', type: 'BILL', count: 0 },
    { denomination: 500, label: '₱500', type: 'BILL', count: 0 },
    { denomination: 200, label: '₱200', type: 'BILL', count: 0 },
    { denomination: 100, label: '₱100', type: 'BILL', count: 0 },
    { denomination: 50, label: '₱50', type: 'BILL', count: 0 },
    { denomination: 20, label: '₱20 (Bill / Coin)', type: 'BILL', count: 0 }
  ];

  coinDenominations: DenominationItem[] = [
    { denomination: 10, label: '₱10 Coin', type: 'COIN', count: 0 },
    { denomination: 5, label: '₱5 Coin', type: 'COIN', count: 0 },
    { denomination: 1, label: '₱1 Coin', type: 'COIN', count: 0 },
    { denomination: 0.25, label: '25¢ Coin', type: 'COIN', count: 0 }
  ];

  ngOnInit(): void {
    this.shiftSub = this.cashRegisterService.currentShift$.subscribe(shift => {
      this.currentShift = shift;
      this.isShiftOpen = shift?.status === 'OPEN';

      if (this.isShiftOpen && shift) {
        this.shiftSummary = this.cashRegisterService.getShiftSummary();

        // Admin-only: if manual override is enabled and count is 0, default to expected
        if (this.isAdmin() && this.isManualOverride && this.actualClosingBalance === 0 && shift.expectedClosingBalance > 0) {
          this.actualClosingBalance = shift.expectedClosingBalance;
        }
      }
    });

    this.loadSuggestedBalance();
  }

  ngOnDestroy(): void {
    this.shiftSub?.unsubscribe();
    this.shiftSub = null;
  }

  private async loadSuggestedBalance(): Promise<void> {
    this.isLoadingLastShift = true;
    try {
      const lastShift = await this.cashRegisterService.getLastClosedShift();
      this.lastClosedShift = lastShift;
      if (lastShift?.actualClosingBalance !== null && lastShift?.actualClosingBalance !== undefined) {
        this.suggestedBalance = lastShift.actualClosingBalance;
      } else if (lastShift?.expectedClosingBalance) {
        this.suggestedBalance = lastShift.expectedClosingBalance;
      }
    } catch (err) {
      console.warn('Failed to load previous closed shift for handover reference:', err);
    } finally {
      // Never pre-fill openingBalance — force physical denomination count starting from ₱0.00
      this.openingBalance = 0;
      this.recalculateHandoverAudit();
      this.isLoadingLastShift = false;
    }
  }

  switchUser(): void {
    this.dialogRef.close(false);
    this.authService.logout().subscribe();
  }

  goToCashCount(): void {
    this.closingStep = 'COUNT';
  }

  backToSummary(): void {
    this.closingStep = 'SUMMARY';
  }

  // ════════════════ OPENING COUNT & HANDOVER LOGIC ════════════════

  private sanitizeCount(val: any): number {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.floor(num);
  }

  private hasNegativeDenomination(items: DenominationItem[]): boolean {
    return items.some(item => Number(item.count) < 0);
  }

  hasOpeningCashMismatch(): boolean {
    if (!this.lastClosedShift) return false;
    const actual = Number(this.openingBalance) || 0;
    return Math.abs(actual - this.suggestedBalance) > 0.009;
  }

  onOpeningDenominationChange(): void {
    if (!this.isOpeningManualOverride) {
      this.openingBalance = this.getCalculatedOpeningTotal();
    }
    this.recalculateHandoverAudit();
    if (this.openingMismatchPrompted && !this.hasOpeningCashMismatch()) {
      this.openingMismatchPrompted = false;
    }
  }

  onOpeningManualInput(): void {
    this.recalculateHandoverAudit();
    if (this.openingMismatchPrompted && !this.hasOpeningCashMismatch()) {
      this.openingMismatchPrompted = false;
    }
  }

  getCalculatedOpeningTotal(): number {
    let total = 0;
    for (const b of this.openingBillDenominations) {
      total += this.sanitizeCount(b.count) * b.denomination;
    }
    for (const c of this.openingCoinDenominations) {
      total += this.sanitizeCount(c.count) * c.denomination;
    }
    return Math.round(total * 100) / 100;
  }

  getOpeningPieces(): number {
    let total = 0;
    for (const b of this.openingBillDenominations) {
      total += this.sanitizeCount(b.count);
    }
    for (const c of this.openingCoinDenominations) {
      total += this.sanitizeCount(c.count);
    }
    return total;
  }

  toggleOpeningManualOverride(): void {
    if (!this.isOpeningManualOverride) {
      this.openingBalance = this.getCalculatedOpeningTotal();
    }
    this.recalculateHandoverAudit();
  }

  clearOpeningDenominations(): void {
    this.openingBillDenominations.forEach(b => b.count = 0);
    this.openingCoinDenominations.forEach(c => c.count = 0);
    if (!this.isOpeningManualOverride) {
      this.openingBalance = 0;
    }
    this.openingMismatchPrompted = false;
    this.recalculateHandoverAudit();
  }

  getPrevCount(denomination: number): number {
    if (!this.lastClosedShift?.closingDenominations) return 0;
    return Number(this.lastClosedShift.closingDenominations[String(denomination)] || 0);
  }

  getOpeningDiff(item: DenominationItem): number {
    const prev = this.getPrevCount(item.denomination);
    return (item.count || 0) - prev;
  }

  recalculateHandoverAudit(): void {
    const prevClosingCash = (this.lastClosedShift?.actualClosingBalance !== null && this.lastClosedShift?.actualClosingBalance !== undefined)
      ? this.lastClosedShift.actualClosingBalance
      : (this.lastClosedShift?.expectedClosingBalance || 0);

    const openBreakdown: DenominationBreakdown = {};
    if (!this.isOpeningManualOverride) {
      for (const b of this.openingBillDenominations) {
        const cnt = this.sanitizeCount(b.count);
        if (cnt > 0) openBreakdown[String(b.denomination)] = cnt;
      }
      for (const c of this.openingCoinDenominations) {
        const cnt = this.sanitizeCount(c.count);
        if (cnt > 0) openBreakdown[String(c.denomination)] = cnt;
      }
    }

    this.handoverAudit = compareDenominations(
      this.lastClosedShift?.closingDenominations,
      openBreakdown,
      prevClosingCash,
      Number(this.openingBalance) || 0,
      this.lastClosedShift?.id,
      this.lastClosedShift?.closedBy || this.lastClosedShift?.openedBy,
      this.openingRemarks.trim()
    );
  }

  async openShift(): Promise<void> {
    if (this.isLoading || this.isLoadingLastShift) return;

    if (!this.isAdmin()) {
      this.isOpeningManualOverride = false;
    }

    if (!this.isOpeningManualOverride && (this.hasNegativeDenomination(this.openingBillDenominations) || this.hasNegativeDenomination(this.openingCoinDenominations))) {
      this.snackBar.open('Denomination counts cannot be negative', 'Close', { duration: 3000 });
      return;
    }

    if (this.openingBalance === null || this.openingBalance === undefined || !Number.isFinite(Number(this.openingBalance)) || Number(this.openingBalance) < 0) {
      this.snackBar.open('Please enter a valid non-negative opening balance', 'Close', { duration: 3000 });
      return;
    }

    const safeOpeningBalance = Math.round(Number(this.openingBalance) * 100) / 100;
    this.openingBalance = safeOpeningBalance;

    this.recalculateHandoverAudit();

    const isMismatch = this.hasOpeningCashMismatch();

    // Option A: Blind Recount Prompt on first mismatch, then require remarks on second submit
    if (isMismatch) {
      if (!this.openingMismatchPrompted) {
        this.openingMismatchPrompted = true;
        const msg = this.isAdmin()
          ? 'Handover cash variance detected. Please recount or enter remarks to proceed.'
          : 'Cash count does not match the previous shift handover. Please recount your bills and coins.';
        this.snackBar.open(msg, 'Close', { duration: 5000 });
        return;
      }

      if (!this.openingRemarks.trim()) {
        this.snackBar.open('Please enter a brief reason/remark for the cash mismatch before proceeding.', 'Close', { duration: 4000 });
        return;
      }
    }

    this.isLoading = true;
    try {
      const user = this.authService.userProfile();
      const userName = user?.displayName || user?.email || 'Unknown Staff';

      let denominations: DenominationBreakdown | null = null;
      if (!this.isOpeningManualOverride) {
        denominations = {};
        for (const b of this.openingBillDenominations) {
          const cnt = this.sanitizeCount(b.count);
          if (cnt > 0) denominations[String(b.denomination)] = cnt;
        }
        for (const c of this.openingCoinDenominations) {
          const cnt = this.sanitizeCount(c.count);
          if (cnt > 0) denominations[String(c.denomination)] = cnt;
        }
      }

      const trimmedRemarks = this.openingRemarks.trim();
      const shiftId = await this.cashRegisterService.openShift(
        safeOpeningBalance,
        userName,
        this.isOpeningManualOverride,
        denominations,
        trimmedRemarks,
        this.handoverAudit
      );

      if (isMismatch && this.handoverAudit) {
        const variance = this.handoverAudit.cashVariance;
        const varianceLabel = `${variance > 0 ? '+' : ''}₱${variance.toFixed(2)}`;
        await this.notificationService.notifyAdmins(
          '⚠️ Shift Opened with Cash Handover Discrepancy',
          `${userName} opened shift with ₱${safeOpeningBalance.toFixed(2)} (Expected: ₱${this.suggestedBalance.toFixed(2)}, Variance: ${varianceLabel}). Remark: "${trimmedRemarks}"`,
          '/store/reports',
          { shiftId: shiftId || null, staffName: userName, expected: this.suggestedBalance, actual: safeOpeningBalance, variance, remarks: trimmedRemarks }
        );
      }

      const successMsg = isMismatch
        ? 'Shift opened with a recorded cash discrepancy. Management has been notified.'
        : 'Shift opened successfully';
      this.snackBar.open(successMsg, 'Close', { duration: 4000 });
      this.dialogRef.close(true);
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to open shift', 'Close', { duration: 3000 });
    } finally {
      this.isLoading = false;
    }
  }

  // ════════════════ CLOSING COUNT LOGIC ════════════════

  hasClosingCashMismatch(): boolean {
    if (!this.shiftSummary) return false;
    return Math.abs(this.getDiscrepancy()) > 0.009;
  }

  onDenominationChange(): void {
    if (!this.isManualOverride) {
      this.actualClosingBalance = this.getCalculatedDenominationTotal();
    }
    if (this.closingMismatchPrompted && !this.hasClosingCashMismatch()) {
      this.closingMismatchPrompted = false;
    }
  }

  onClosingManualInput(): void {
    if (this.closingMismatchPrompted && !this.hasClosingCashMismatch()) {
      this.closingMismatchPrompted = false;
    }
  }

  getCalculatedDenominationTotal(): number {
    let total = 0;
    for (const b of this.billDenominations) {
      total += this.sanitizeCount(b.count) * b.denomination;
    }
    for (const c of this.coinDenominations) {
      total += this.sanitizeCount(c.count) * c.denomination;
    }
    return Math.round(total * 100) / 100;
  }

  getTotalPieces(): number {
    let total = 0;
    for (const b of this.billDenominations) {
      total += this.sanitizeCount(b.count);
    }
    for (const c of this.coinDenominations) {
      total += this.sanitizeCount(c.count);
    }
    return total;
  }

  toggleManualOverride(): void {
    if (!this.isManualOverride) {
      this.actualClosingBalance = this.getCalculatedDenominationTotal();
    }
  }

  clearDenominations(): void {
    this.billDenominations.forEach(b => b.count = 0);
    this.coinDenominations.forEach(c => c.count = 0);
    if (!this.isManualOverride) {
      this.actualClosingBalance = 0;
    }
    this.closingMismatchPrompted = false;
  }

  async closeShift(): Promise<void> {
    if (this.isLoading) return;

    if (!this.isAdmin()) {
      this.isManualOverride = false;
    }

    if (!this.isManualOverride && (this.hasNegativeDenomination(this.billDenominations) || this.hasNegativeDenomination(this.coinDenominations))) {
      this.snackBar.open('Denomination counts cannot be negative', 'Close', { duration: 3000 });
      return;
    }

    if (this.actualClosingBalance === null || this.actualClosingBalance === undefined || !Number.isFinite(Number(this.actualClosingBalance)) || Number(this.actualClosingBalance) < 0) {
      this.snackBar.open('Please enter a valid non-negative closing balance', 'Close', { duration: 3000 });
      return;
    }

    const safeClosingBalance = Math.round(Number(this.actualClosingBalance) * 100) / 100;
    this.actualClosingBalance = safeClosingBalance;

    const expected = this.shiftSummary?.expectedClosingBalance || 0;
    const discrepancy = this.getDiscrepancy();
    const isMismatch = this.hasClosingCashMismatch();

    // Option A: Blind Recount Prompt on first mismatch, then require remarks on second submit
    if (isMismatch) {
      if (!this.closingMismatchPrompted) {
        this.closingMismatchPrompted = true;
        const msg = this.isAdmin()
          ? 'Cash discrepancy detected. Please recount or enter remarks to proceed.'
          : 'Cash count does not match the expected drawer balance. Please recount your bills and coins.';
        this.snackBar.open(msg, 'Close', { duration: 5000 });
        return;
      }

      if (!this.closingRemarks.trim()) {
        this.snackBar.open('Please enter a brief reason/remark for the cash discrepancy before closing.', 'Close', { duration: 4000 });
        return;
      }
    }

    // Capture shiftId BEFORE closeShift() clears currentShift$ to null
    const closingShiftId = this.currentShift?.id || null;

    this.isLoading = true;
    try {
      const user = this.authService.userProfile();
      const userName = user?.displayName || user?.email || 'Unknown Staff';

      let denominations: DenominationBreakdown | null = null;
      if (!this.isManualOverride) {
        denominations = {};
        for (const b of this.billDenominations) {
          const cnt = this.sanitizeCount(b.count);
          if (cnt > 0) denominations[b.denomination.toString()] = cnt;
        }
        for (const c of this.coinDenominations) {
          const cnt = this.sanitizeCount(c.count);
          if (cnt > 0) denominations[c.denomination.toString()] = cnt;
        }
      }

      const trimmedRemarks = this.closingRemarks.trim();
      await this.cashRegisterService.closeShift(
        safeClosingBalance,
        userName,
        this.isManualOverride,
        denominations,
        trimmedRemarks
      );

      // Notify Admins/Managers on cash discrepancy
      if (isMismatch) {
        const varianceLabel = `${discrepancy > 0 ? '+' : ''}₱${discrepancy.toFixed(2)}`;
        await this.notificationService.notifyAdmins(
          '⚠️ Shift Closed with Cash Discrepancy',
          `${userName} closed shift with ₱${safeClosingBalance.toFixed(2)} (Expected: ₱${expected.toFixed(2)}, Discrepancy: ${varianceLabel}). Remark: "${trimmedRemarks}"`,
          '/store/reports',
          { shiftId: closingShiftId, staffName: userName, expected, actual: safeClosingBalance, discrepancy, remarks: trimmedRemarks }
        );
      }

      // If manual override was used (Admin), notify Admins/Managers for audit visibility
      if (this.isManualOverride) {
        await this.notificationService.notifyAdmins(
          '⚠️ Shift Closed with Manual Cash Override',
          userName + ' closed shift with a manual total of ₱' + safeClosingBalance.toFixed(2) + ' without itemized denomination breakdown.',
          '/store/reports',
          { shiftId: closingShiftId, staffName: userName, amount: safeClosingBalance }
        );
      }

      const successMsg = isMismatch
        ? 'Shift closed with a recorded cash discrepancy. Management has been notified.'
        : 'Shift closed successfully';
      this.snackBar.open(successMsg, 'Close', { duration: 4000 });
      this.dialogRef.close(true);
    } catch (err: any) {
      console.error('Error closing shift:', err);
      this.snackBar.open(err.message || 'Failed to close shift', 'Close', { duration: 3000 });
    } finally {
      this.isLoading = false;
    }
  }

  async recalculate(): Promise<void> {
    if (!this.currentShift?.id) return;

    this.isLoading = true;
    try {
      const result = await this.cashRegisterService.recalculateShiftTotals(this.currentShift.id);
      this.shiftSummary = this.cashRegisterService.getShiftSummary();
      this.closingMismatchPrompted = false;
      this.snackBar.open('Recalculated. Adjustment: ₱' + result.salesDiff.toFixed(2), 'Close', { duration: 4000 });
    } catch (error: any) {
      this.snackBar.open('Recalculation failed: ' + error.message, 'Close', { duration: 3000 });
    } finally {
      this.isLoading = false;
    }
  }

  getDiscrepancy(): number {
    if (!this.shiftSummary) return 0;
    const actual = Number(this.actualClosingBalance) || 0;
    return Math.round((actual - this.shiftSummary.expectedClosingBalance) * 100) / 100;
  }

  formatDate(val: any): Date | null {
    if (!val) return null;
    return safeToDate(val);
  }

  cancel(): void {
    this.dialogRef.close(false);
  }
}

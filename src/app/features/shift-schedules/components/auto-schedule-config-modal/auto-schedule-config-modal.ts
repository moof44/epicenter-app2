import { Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { ShiftAutoScheduleConfig, ShiftDefinition } from '../../../../core/models/shift-schedule.model';
import { ShiftScheduleService } from '../../../../core/services/shift-schedule.service';
import { User } from '../../../../core/models/user.model';

export interface AutoScheduleConfigDialogData {
  config: ShiftAutoScheduleConfig | null;
  staffList: User[];
  shiftDefinitions: ShiftDefinition[];
}

@Component({
  selector: 'app-auto-schedule-config-modal',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatCheckboxModule,
    MatSlideToggleModule,
    MatSelectModule,
    MatFormFieldModule,
    MatSnackBarModule
  ],
  templateUrl: './auto-schedule-config-modal.html',
  styleUrl: './auto-schedule-config-modal.css'
})
export class AutoScheduleConfigModalComponent implements OnInit {
  private scheduleService = inject(ShiftScheduleService);
  private dialogRef = inject(MatDialogRef<AutoScheduleConfigModalComponent>);
  private snackBar = inject(MatSnackBar);
  readonly data = inject<AutoScheduleConfigDialogData>(MAT_DIALOG_DATA);

  enabled = true;
  selectedStaffIds = new Set<string>();
  openingShiftId = 'opening';
  closingShiftId = 'night';
  isSaving = false;

  ngOnInit(): void {
    const cfg = this.data.config;
    if (cfg) {
      this.enabled = cfg.enabled;
      this.openingShiftId = cfg.openingShiftId || 'opening';
      this.closingShiftId = cfg.closingShiftId || 'night';
      (cfg.rotationStaffIds || []).forEach(id => this.selectedStaffIds.add(id));
    } else {
      // Smart default: pre-select non-admin STAFF users (up to 3)
      const defaultStaff = (this.data.staffList || [])
        .filter(u => !u.roles?.includes('ADMIN') && !u.roles?.includes('MANAGER'))
        .slice(0, 3);
      defaultStaff.forEach(u => this.selectedStaffIds.add(u.uid));
    }
  }

  isStaffSelected(uid: string): boolean {
    return this.selectedStaffIds.has(uid);
  }

  toggleStaff(uid: string, checked: boolean): void {
    if (checked) {
      if (this.selectedStaffIds.size >= 3) {
        this.snackBar.open('Rotation pool supports exactly 3 staff members. Uncheck someone first.', 'Close', { duration: 3000 });
        return;
      }
      this.selectedStaffIds.add(uid);
    } else {
      this.selectedStaffIds.delete(uid);
    }
  }

  get canSave(): boolean {
    return this.selectedStaffIds.size === 3 && !!this.openingShiftId && !!this.closingShiftId && this.openingShiftId !== this.closingShiftId;
  }

  async save(): Promise<void> {
    if (!this.canSave) {
      this.snackBar.open('Please select exactly 3 staff members and distinct Opening/Closing shifts.', 'Close', { duration: 3500 });
      return;
    }

    this.isSaving = true;
    try {
      const payload: ShiftAutoScheduleConfig = {
        enabled: this.enabled,
        rotationStaffIds: Array.from(this.selectedStaffIds),
        openingShiftId: this.openingShiftId,
        closingShiftId: this.closingShiftId,
        lookaheadWeeks: 3
      };
      await this.scheduleService.saveAutoScheduleConfig(payload);
      this.snackBar.open('Auto-schedule rotation settings saved!', 'Close', { duration: 3000 });
      this.dialogRef.close(payload);
    } catch (err: any) {
      this.snackBar.open(err.message || 'Failed to save settings', 'Close', { duration: 3500 });
    } finally {
      this.isSaving = false;
    }
  }

  close(): void {
    this.dialogRef.close(null);
  }
}

import { Component, ChangeDetectionStrategy, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { CustomerCareService } from '../../../../core/services/customer-care.service';
import { AuthService } from '../../../../core/services/auth.service';
import { CallCampaign } from '../../../../core/models/customer-care.model';
import { ConfirmationDialog } from '../../../../shared/components/confirmation-dialog/confirmation-dialog.component';
import { firstValueFrom, map } from 'rxjs';

@Component({
  selector: 'app-campaign-hub',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    MatIconModule,
    MatButtonModule,
    MatChipsModule,
    MatTooltipModule,
    MatDialogModule,
    MatSnackBarModule
  ],
  templateUrl: './campaign-hub.component.html',
  styleUrl: './campaign-hub.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CampaignHubComponent {
  private customerCareService = inject(CustomerCareService);
  private dialog = inject(MatDialog);
  private snackBar = inject(MatSnackBar);
  readonly authService = inject(AuthService);

  activeTab = signal<'ACTIVE' | 'ARCHIVED'>('ACTIVE');
  deletingCampaignId = signal<string | null>(null);

  campaigns$ = this.customerCareService.getCampaignsLive();

  activeCampaigns$ = this.campaigns$.pipe(
    map((list) => list.filter((c) => c.status !== 'ARCHIVED'))
  );

  archivedCampaigns$ = this.campaigns$.pipe(
    map((list) => list.filter((c) => c.status === 'ARCHIVED'))
  );

  // High-level KPI aggregations
  totalCampaigns$ = this.campaigns$.pipe(map((list) => list.length));
  
  totalPending$ = this.activeCampaigns$.pipe(
    map((list) => list.reduce((sum, c) => sum + (c.stats?.pendingCount || 0), 0))
  );

  totalCompleted$ = this.campaigns$.pipe(
    map((list) => list.reduce((sum, c) => sum + (c.stats?.completedCount || 0), 0))
  );

  highPriorityPending$ = this.activeCampaigns$.pipe(
    map((list) => list.reduce((sum, c) => sum + (c.stats?.highPriorityCount || 0), 0))
  );

  get isManagerOrAdmin(): boolean {
    return this.authService.hasAnyRole(['ADMIN', 'MANAGER']);
  }

  getProgressPercentage(campaign: CallCampaign): number {
    const total = campaign.stats?.totalMembers || 0;
    if (total === 0) return 0;
    const completed = campaign.stats?.completedCount || 0;
    return Math.min(100, Math.round((completed / total) * 100));
  }

  async confirmDeleteCampaign(campaign: CallCampaign, event?: Event): Promise<void> {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }
    if (!this.isManagerOrAdmin || this.deletingCampaignId()) return;

    const total = campaign.stats?.totalMembers || 0;
    const dialogRef = this.dialog.open(ConfirmationDialog, {
      width: '420px',
      data: {
        title: 'Delete Call List',
        message: `Are you sure you want to permanently delete "${campaign.title}" and all ${total} member call records in this list? This action cannot be undone.`,
        confirmText: 'Delete Call List',
        cancelText: 'Cancel'
      }
    });

    const confirmed = await firstValueFrom(dialogRef.afterClosed());
    if (!confirmed) return;

    this.deletingCampaignId.set(campaign.id);
    try {
      await this.customerCareService.deleteCampaign(campaign.id);
      this.snackBar.open(`Deleted call list "${campaign.title}".`, 'OK', { duration: 3500 });
    } catch (err: any) {
      this.snackBar.open('Failed to delete call list: ' + (err?.message || 'Unknown error'), 'Close', {
        duration: 5000
      });
    } finally {
      this.deletingCampaignId.set(null);
    }
  }
}

import { Component, ChangeDetectionStrategy, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { InBodyComplianceReport } from '../../../../core/services/reports.service';

@Component({
  selector: 'app-inbody-compliance',
  standalone: true,
  imports: [CommonModule, RouterModule, MatIconModule, MatButtonModule, MatTooltipModule],
  templateUrl: './inbody-compliance.html',
  styleUrl: './inbody-compliance.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InBodyComplianceComponent {
  report = input<InBodyComplianceReport | null>(null);
  isLoading = input<boolean>(false);
  refresh = output<void>();

  activeTab = signal<'MISSED' | 'SCANNED' | 'EXEMPT' | 'PENDING'>('MISSED');
  isExpanded = signal<boolean>(true);

  toggleExpand(): void {
    this.isExpanded.update((v) => !v);
  }

  onRefresh(): void {
    this.refresh.emit();
  }
}

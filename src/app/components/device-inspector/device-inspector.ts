import { TitleCasePipe } from '@angular/common';
import { Component, computed, inject, output } from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardSubtitle,
  MatCardTitle,
} from '@angular/material/card';
import { MatChip, MatChipAvatar, MatChipSet } from '@angular/material/chips';
import { MatDivider } from '@angular/material/divider';
import {
  MatAccordion,
  MatExpansionPanel,
  MatExpansionPanelDescription,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from '@angular/material/expansion';
import { MatIcon } from '@angular/material/icon';
import {
  MatList,
  MatListItem,
  MatListItemIcon,
  MatListItemLine,
  MatListItemMeta,
  MatListItemTitle,
  MatNavList,
} from '@angular/material/list';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatTooltip } from '@angular/material/tooltip';
import {
  BplDevice,
  ROLE_LABELS,
  ROLE_SHORT_LABELS,
} from '../../models/bpl-topology.model';
import { BplTopologyStore } from '../../services/bpl-topology.store';

@Component({
  selector: 'app-device-inspector',
  imports: [
    TitleCasePipe,
    MatAccordion,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatExpansionPanelDescription,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardSubtitle,
    MatCardContent,
    MatChipSet,
    MatChip,
    MatChipAvatar,
    MatList,
    MatNavList,
    MatListItem,
    MatListItemIcon,
    MatListItemTitle,
    MatListItemLine,
    MatListItemMeta,
    MatButton,
    MatIconButton,
    MatIcon,
    MatProgressBar,
    MatDivider,
    MatTooltip,
  ],
  templateUrl: './device-inspector.html',
  styleUrl: './device-inspector.css',
})
export class DeviceInspector {
  protected readonly store = inject(BplTopologyStore);
  readonly locateDevice = output<string>();
  readonly closeInspector = output<void>();

  protected readonly roleLabels = ROLE_LABELS;
  protected readonly roleShortLabels = ROLE_SHORT_LABELS;

  protected readonly selected = this.store.selectedDevice;
  protected readonly upstreamLink = this.store.selectedUpstreamLink;
  protected readonly children = this.store.selectedChildren;
  protected readonly upstreamPath = this.store.upstreamPath;

  protected readonly descendantCount = computed(() => {
    const dev = this.selected();
    if (!dev) return 0;
    return this.store.descendantCounts().get(dev.id) ?? 0;
  });

  protected readonly isCollapsed = computed(() => {
    const dev = this.selected();
    return dev ? this.store.collapsedIds().has(dev.id) : false;
  });

  protected readonly isManuallyFaulted = computed(() => {
    const dev = this.selected();
    return dev ? this.store.faultedIds().has(dev.id) : false;
  });

  protected readonly phyBarPercent = computed(() => {
    const link = this.upstreamLink();
    if (!link) return 0;
    return Math.min(100, Math.round((link.phyRateDownMbps / 240) * 100));
  });

  protected childPhyRate(childId: string): number {
    return this.store.linkByTargetMap().get(childId)?.phyRateDownMbps ?? 0;
  }

  protected domainDescendantCount(master: BplDevice): number {
    return (this.store.descendantCounts().get(master.id) ?? 0) + 1;
  }

  protected statusIcon(status: BplDevice['status']): string {
    switch (status) {
      case 'online':
        return 'check_circle';
      case 'degraded':
        return 'warning';
      case 'offline':
        return 'error';
    }
  }

  protected onSelectAndLocate(deviceId: string): void {
    this.store.selectDevice(deviceId);
    this.locateDevice.emit(deviceId);
  }
}

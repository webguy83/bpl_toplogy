import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, output } from '@angular/core';
import { Tree, TreeItem, TreeItemGroup } from '@angular/aria/tree';
import { MatIcon } from '@angular/material/icon';
import {
  MatListItem,
  MatListItemIcon,
  MatListItemLine,
  MatListItemMeta,
  MatListItemTitle,
  MatNavList,
} from '@angular/material/list';
import { MatTab, MatTabGroup } from '@angular/material/tabs';
import { BplDevice, BplDeviceRole, ROLE_SHORT_LABELS } from '../../models/bpl-topology.model';
import { BplTopologyStore } from '../../services/bpl-topology.store';

export interface BplTreeNode {
  readonly device: BplDevice;
  readonly children: readonly BplTreeNode[];
  readonly descendantCount: number;
}

@Component({
  selector: 'app-bpl-hierarchy-explorer',
  imports: [
    NgTemplateOutlet,
    Tree,
    TreeItem,
    TreeItemGroup,
    MatTabGroup,
    MatTab,
    MatNavList,
    MatListItem,
    MatListItemIcon,
    MatListItemTitle,
    MatListItemLine,
    MatListItemMeta,
    MatIcon,
  ],
  templateUrl: './bpl-hierarchy-explorer.html',
  styleUrl: './bpl-hierarchy-explorer.css',
})
export class BplHierarchyExplorer {
  protected readonly store = inject(BplTopologyStore);
  readonly locateDevice = output<string>();

  protected readonly selectedValue = computed<string[]>(() => {
    const id = this.store.selectedDeviceId();
    return id ? [id] : [];
  });

  protected readonly treeRoots = computed<readonly BplTreeNode[]>(() => {
    const devMap = this.store.deviceMap();
    const childrenMap = this.store.childrenMap();
    const descendants = this.store.descendantCounts();
    const domain = this.store.filters().domainMasterId;

    const buildNode = (device: BplDevice): BplTreeNode => {
      const childIds = childrenMap.get(device.id) ?? [];
      const children = childIds
        .map((cid) => devMap.get(cid))
        .filter((d): d is BplDevice => Boolean(d))
        .map((child) => buildNode(child));

      return {
        device,
        children,
        descendantCount: descendants.get(device.id) ?? 0,
      };
    };

    return this.store
      .proxyMasters()
      .filter((pm) => domain === 'all' || pm.id === domain)
      .map((pm) => buildNode(pm));
  });

  protected readonly directoryDevices = computed<readonly BplDevice[]>(() => {
    const matched = this.store.matchedDeviceIds();
    return this.store
      .devices()
      .filter((d) => matched.has(d.id))
      .slice(0, 80);
  });

  protected onSelectionChange(values: string[]): void {
    const nextId = values[0];
    if (nextId && nextId !== this.store.selectedDeviceId()) {
      this.locateDevice.emit(nextId);
    }
  }

  protected onItemClick(deviceId: string): void {
    this.locateDevice.emit(deviceId);
  }

  protected roleLabel(role: BplDeviceRole): string {
    return ROLE_SHORT_LABELS[role];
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
}

import { DOCUMENT } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatChip, MatChipSet } from '@angular/material/chips';
import { MatDivider } from '@angular/material/divider';
import { MatFormField, MatLabel, MatPrefix, MatSuffix } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatOption, MatSelect } from '@angular/material/select';
import { MatSidenav, MatSidenavContainer, MatSidenavContent } from '@angular/material/sidenav';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatToolbar } from '@angular/material/toolbar';
import { MatTooltip } from '@angular/material/tooltip';
import { BplHierarchyExplorer } from './components/bpl-hierarchy-explorer/bpl-hierarchy-explorer';
import { DeviceInspector } from './components/device-inspector/device-inspector';
import { FocusRequest, TopologyCanvas } from './components/topology-canvas/topology-canvas';
import {
  BplDeviceRole,
  BplDeviceStatus,
  EdgeLabelMode,
  ElectricalPhase,
  TopologyLayout,
  TopologyScale,
} from './models/bpl-topology.model';
import { BplTopologyStore } from './services/bpl-topology.store';

@Component({
  selector: 'app-root',
  imports: [
    MatToolbar,
    MatSidenavContainer,
    MatSidenav,
    MatSidenavContent,
    MatButton,
    MatIconButton,
    MatIcon,
    MatChipSet,
    MatChip,
    MatFormField,
    MatLabel,
    MatPrefix,
    MatSuffix,
    MatInput,
    MatSelect,
    MatOption,
    MatButtonToggleGroup,
    MatButtonToggle,
    MatSlideToggle,
    MatDivider,
    MatTooltip,
    TopologyCanvas,
    DeviceInspector,
    BplHierarchyExplorer,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly store = inject(BplTopologyStore);
  private readonly document = inject(DOCUMENT);

  protected readonly leftDrawerOpen = signal(true);
  protected readonly rightDrawerOpen = signal(true);
  protected readonly focusRequest = signal<FocusRequest | null>(null);
  private focusNonce = 0;

  protected readonly scaleOptions: readonly { value: TopologyScale; label: string }[] = [
    { value: 128, label: '128 devices (3 Proxy/Masters)' },
    { value: 350, label: '350 devices (5 Proxy/Masters)' },
    { value: 700, label: '700 devices (10 Proxy/Masters)' },
  ];

  protected readonly layoutOptions: readonly { value: TopologyLayout; label: string }[] = [
    { value: 'dagre-tb', label: 'Tree' },
    { value: 'dagre-lr', label: 'Feeder' },
    { value: 'concentric', label: 'Hops' },
    { value: 'cose', label: 'Force' },
  ];

  protected readonly edgeLabelOptions: readonly { value: EdgeLabelMode; label: string }[] = [
    { value: 'phy', label: 'PHY' },
    { value: 'snr', label: 'SNR' },
    { value: 'phase', label: 'Phase' },
    { value: 'none', label: 'Off' },
  ];

  protected readonly hasActiveFilters = computed(() => {
    const f = this.store.filters();
    return (
      f.search.trim().length > 0 ||
      f.domainMasterId !== 'all' ||
      f.role !== 'all' ||
      f.status !== 'all' ||
      f.phase !== 'all'
    );
  });

  constructor() {
    effect(() => {
      const isLight = this.store.themeMode() === 'light';
      this.document.documentElement.classList.toggle('light-theme', isLight);
    });
  }

  protected onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.store.updateFilter('search', value);
  }

  protected clearSearch(): void {
    this.store.updateFilter('search', '');
  }

  protected onDomainChange(value: string): void {
    this.store.updateFilter('domainMasterId', value);
  }

  protected onRoleChange(value: BplDeviceRole | 'all'): void {
    this.store.updateFilter('role', value);
  }

  protected onStatusChange(value: BplDeviceStatus | 'all'): void {
    this.store.updateFilter('status', value);
  }

  protected onPhaseChange(value: ElectricalPhase | 'all'): void {
    this.store.updateFilter('phase', value);
  }

  protected onLocateDevice(deviceId: string): void {
    this.store.selectDevice(deviceId);
    this.rightDrawerOpen.set(true);
    this.focusRequest.set({ deviceId, nonce: ++this.focusNonce });
  }
}

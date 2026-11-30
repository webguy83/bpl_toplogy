import { Service, computed, signal } from '@angular/core';
import { generateCorinexBplTopology } from '../data/bpl-topology.generator';
import {
  BplDevice,
  BplDeviceRole,
  BplDeviceStatus,
  BplLink,
  BplNetworkStats,
  EdgeLabelMode,
  ElectricalPhase,
  TopologyFilterState,
  TopologyLayout,
  TopologyScale,
  computeLinkQuality,
} from '../models/bpl-topology.model';

@Service()
export class BplTopologyStore {
  private readonly scaleSignal = signal<TopologyScale>(700);
  readonly scale = this.scaleSignal.asReadonly();

  private initialData = generateCorinexBplTopology(700);

  private readonly rawDevices = signal<readonly BplDevice[]>(this.initialData.devices);
  private readonly rawLinks = signal<readonly BplLink[]>(this.initialData.links);

  /** Device IDs whose faults have been manually injected via the NOC simulator. */
  private readonly faultedIdsSignal = signal<ReadonlySet<string>>(new Set());
  readonly faultedIds = this.faultedIdsSignal.asReadonly();

  /** Parent device IDs whose downstream subtrees are currently collapsed. */
  private readonly collapsedIdsSignal = signal<ReadonlySet<string>>(new Set());
  readonly collapsedIds = this.collapsedIdsSignal.asReadonly();

  /** Active selected device ID for the Inspector Drawer and path highlighting. */
  private readonly selectedDeviceIdSignal = signal<string | null>('PM-SUB01');
  readonly selectedDeviceId = this.selectedDeviceIdSignal.asReadonly();

  /** Active graph layout algorithm. */
  private readonly layoutSignal = signal<TopologyLayout>('dagre-tb');
  readonly layout = this.layoutSignal.asReadonly();

  /** Edge label metric mode. */
  private readonly edgeLabelModeSignal = signal<EdgeLabelMode>('phy');
  readonly edgeLabelMode = this.edgeLabelModeSignal.asReadonly();

  /** Whether simulated real-time telemetry drift is active. */
  private readonly liveTelemetrySignal = signal<boolean>(false);
  readonly liveTelemetry = this.liveTelemetrySignal.asReadonly();

  /** Active Material 3 theme color scheme ('dark' NOC default or 'light'). */
  private readonly themeModeSignal = signal<'dark' | 'light'>('dark');
  readonly themeMode = this.themeModeSignal.asReadonly();

  /** Active filter criteria. */
  private readonly filtersSignal = signal<TopologyFilterState>({
    search: '',
    domainMasterId: 'all',
    role: 'all',
    status: 'all',
    phase: 'all',
  });
  readonly filters = this.filtersSignal.asReadonly();

  private telemetryTimer: ReturnType<typeof setInterval> | null = null;

  /** Map of device ID -> direct child device IDs. */
  readonly childrenMap = computed<ReadonlyMap<string, readonly string[]>>(() => {
    const map = new Map<string, string[]>();
    for (const d of this.rawDevices()) {
      if (d.parentId) {
        const list = map.get(d.parentId);
        if (list) {
          list.push(d.id);
        } else {
          map.set(d.parentId, [d.id]);
        }
      }
    }
    return map;
  });

  /**
   * Effective devices with cascading downstream outage propagation:
   * if a Proxy/Master or Proxy Repeater is offline/faulted, all of its
   * downstream children automatically become unreachable (offline).
   */
  readonly devices = computed<readonly BplDevice[]>(() => {
    const baseList = this.rawDevices();
    const faulted = this.faultedIds();

    const byId = new Map<string, BplDevice>();
    for (const d of baseList) {
      byId.set(d.id, d);
    }

    const effectiveStatusCache = new Map<string, BplDeviceStatus>();
    const resolveStatus = (device: BplDevice): BplDeviceStatus => {
      const cached = effectiveStatusCache.get(device.id);
      if (cached) return cached;

      let status: BplDeviceStatus = faulted.has(device.id) ? 'offline' : device.status;

      if (device.parentId) {
        const parent = byId.get(device.parentId);
        if (parent) {
          const parentStatus = resolveStatus(parent);
          if (parentStatus === 'offline') {
            status = 'offline';
          } else if (parentStatus === 'degraded' && status === 'online') {
            status = 'degraded';
          }
        }
      }

      effectiveStatusCache.set(device.id, status);
      return status;
    };

    return baseList.map((device) => {
      const effectiveStatus = resolveStatus(device);
      if (effectiveStatus === device.status) {
        return device;
      }
      return {
        ...device,
        status: effectiveStatus,
        voltageV: effectiveStatus === 'offline' ? 0 : device.voltageV,
        loadAmps: effectiveStatus === 'offline' ? 0 : device.loadAmps,
        lastSeenSec: effectiveStatus === 'offline' ? Math.max(device.lastSeenSec, 120) : device.lastSeenSec,
      };
    });
  });

  readonly deviceMap = computed<ReadonlyMap<string, BplDevice>>(() => {
    const map = new Map<string, BplDevice>();
    for (const d of this.devices()) {
      map.set(d.id, d);
    }
    return map;
  });

  /** Effective links synchronized with cascading device statuses. */
  readonly links = computed<readonly BplLink[]>(() => {
    const devMap = this.deviceMap();
    return this.rawLinks().map((link) => {
      const source = devMap.get(link.sourceId);
      const target = devMap.get(link.targetId);
      const isDown = !source || !target || source.status === 'offline' || target.status === 'offline';
      const isDegraded =
        !isDown && (source.status === 'degraded' || target.status === 'degraded');

      const phyDown = isDown
        ? 0
        : isDegraded
          ? Math.min(link.phyRateDownMbps || 44, 52)
          : link.phyRateDownMbps;
      const phyUp = isDown ? 0 : Math.min(link.phyRateUpMbps || 36, Math.round(phyDown * 0.85));
      const snrDb = isDown ? 0 : isDegraded ? Math.min(link.snrDb || 13.5, 14.8) : link.snrDb;
      const packetLossPct = isDown ? 100 : isDegraded ? Math.max(link.packetLossPct, 2.4) : link.packetLossPct;

      return {
        ...link,
        phyRateDownMbps: phyDown,
        phyRateUpMbps: phyUp,
        snrDb,
        packetLossPct,
        quality: computeLinkQuality(phyDown, snrDb, target?.status ?? 'offline'),
      };
    });
  });

  readonly linkByTargetMap = computed<ReadonlyMap<string, BplLink>>(() => {
    const map = new Map<string, BplLink>();
    for (const l of this.links()) {
      map.set(l.targetId, l);
    }
    return map;
  });

  /** List of Proxy/Master root devices. */
  readonly proxyMasters = computed<readonly BplDevice[]>(() =>
    this.devices().filter((d) => d.role === 'proxy-master'),
  );

  /** Set of device IDs directly matching current filters. */
  readonly matchedDeviceIds = computed<ReadonlySet<string>>(() => {
    const f = this.filters();
    const q = f.search.trim().toLowerCase();
    const matched = new Set<string>();

    for (const d of this.devices()) {
      if (f.domainMasterId !== 'all' && d.domainMasterId !== f.domainMasterId) continue;
      if (f.role !== 'all' && d.role !== f.role) continue;
      if (f.status !== 'all' && d.status !== f.status) continue;
      if (f.phase !== 'all' && d.phase !== f.phase) continue;
      if (q) {
        const hay = `${d.id} ${d.name} ${d.macAddress} ${d.ipAddress} ${d.feeder} ${d.substation} ${d.model}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      matched.add(d.id);
    }
    return matched;
  });

  /**
   * Devices currently visible on the topology canvas:
   * - Respects domain filter strictly
   * - Preserves ancestors of matching nodes so tree paths from Proxy/Master stay connected
   * - Hides descendants of collapsed parent nodes
   */
  readonly visibleDevices = computed<readonly BplDevice[]>(() => {
    const all = this.devices();
    const devMap = this.deviceMap();
    const f = this.filters();
    const collapsed = this.collapsedIds();
    const matched = this.matchedDeviceIds();

    const hasSubFilter =
      f.search.trim().length > 0 ||
      f.role !== 'all' ||
      f.status !== 'all' ||
      f.phase !== 'all';

    // Determine which nodes are kept by filter (+ ancestors up to Proxy/Master)
    const allowedIds = new Set<string>();
    if (!hasSubFilter) {
      for (const d of all) {
        if (f.domainMasterId === 'all' || d.domainMasterId === f.domainMasterId) {
          allowedIds.add(d.id);
        }
      }
    } else {
      for (const id of matched) {
        let cursor: BplDevice | undefined = devMap.get(id);
        while (cursor) {
          allowedIds.add(cursor.id);
          cursor = cursor.parentId ? devMap.get(cursor.parentId) : undefined;
        }
      }
    }

    // Filter out descendants whose ancestor is collapsed
    const isHiddenByCollapse = (device: BplDevice): boolean => {
      let parentId = device.parentId;
      while (parentId) {
        if (collapsed.has(parentId)) {
          return true;
        }
        parentId = devMap.get(parentId)?.parentId ?? null;
      }
      return false;
    };

    return all.filter((d) => allowedIds.has(d.id) && !isHiddenByCollapse(d));
  });

  readonly visibleLinks = computed<readonly BplLink[]>(() => {
    const visibleIdSet = new Set(this.visibleDevices().map((d) => d.id));
    return this.links().filter((l) => visibleIdSet.has(l.sourceId) && visibleIdSet.has(l.targetId));
  });

  /** Currently selected device object. */
  readonly selectedDevice = computed<BplDevice | null>(() => {
    const id = this.selectedDeviceId();
    return id ? (this.deviceMap().get(id) ?? null) : null;
  });

  /** Upstream link connecting the selected device to its parent. */
  readonly selectedUpstreamLink = computed<BplLink | null>(() => {
    const id = this.selectedDeviceId();
    return id ? (this.linkByTargetMap().get(id) ?? null) : null;
  });

  /** Direct child devices of the selected device. */
  readonly selectedChildren = computed<readonly BplDevice[]>(() => {
    const id = this.selectedDeviceId();
    if (!id) return [];
    const childIds = this.childrenMap().get(id) ?? [];
    const devMap = this.deviceMap();
    return childIds.map((cid) => devMap.get(cid)).filter((d): d is BplDevice => Boolean(d));
  });

  /** Total descendant count for every device (used for collapsed badges & inspector). */
  readonly descendantCounts = computed<ReadonlyMap<string, number>>(() => {
    const children = this.childrenMap();
    const counts = new Map<string, number>();

    const countOf = (id: string): number => {
      const existing = counts.get(id);
      if (existing !== undefined) return existing;
      const direct = children.get(id) ?? [];
      let total = direct.length;
      for (const cid of direct) {
        total += countOf(cid);
      }
      counts.set(id, total);
      return total;
    };

    for (const d of this.devices()) {
      countOf(d.id);
    }
    return counts;
  });

  /** Full path from the root Proxy/Master down to the selected device. */
  readonly upstreamPath = computed<readonly BplDevice[]>(() => {
    const selected = this.selectedDevice();
    if (!selected) return [];
    const devMap = this.deviceMap();
    const chain: BplDevice[] = [];
    let cursor: BplDevice | undefined = selected;
    while (cursor) {
      chain.unshift(cursor);
      cursor = cursor.parentId ? devMap.get(cursor.parentId) : undefined;
    }
    return chain;
  });

  /** Network-wide KPIs computed across the active domain filter. */
  readonly stats = computed<BplNetworkStats>(() => {
    const domain = this.filters().domainMasterId;
    const scopedDevices =
      domain === 'all'
        ? this.devices()
        : this.devices().filter((d) => d.domainMasterId === domain);
    const scopedLinks =
      domain === 'all'
        ? this.links()
        : this.links().filter((l) => l.domainMasterId === domain);

    let onlineCount = 0;
    let degradedCount = 0;
    let offlineCount = 0;
    let maxHops = 0;
    let masterCount = 0;
    let repeaterCount = 0;
    let ginCount = 0;
    let edgeCount = 0;

    for (const d of scopedDevices) {
      if (d.status === 'online') onlineCount++;
      else if (d.status === 'degraded') degradedCount++;
      else offlineCount++;

      if (d.hopCount > maxHops) maxHops = d.hopCount;

      if (d.role === 'proxy-master') masterCount++;
      else if (d.role === 'proxy-repeater') repeaterCount++;
      else if (d.role === 'gin') ginCount++;
      else edgeCount++;
    }

    const activeLinks = scopedLinks.filter((l) => l.quality !== 'down');
    const avgPhyMbps =
      activeLinks.length > 0
        ? Math.round(
            activeLinks.reduce((acc, l) => acc + l.phyRateDownMbps, 0) / activeLinks.length,
          )
        : 0;
    const avgSnrDb =
      activeLinks.length > 0
        ? Math.round(
            (activeLinks.reduce((acc, l) => acc + l.snrDb, 0) / activeLinks.length) * 10,
          ) / 10
        : 0;

    return {
      totalDevices: scopedDevices.length,
      visibleDevices: this.visibleDevices().length,
      onlineCount,
      degradedCount,
      offlineCount,
      avgPhyMbps,
      avgSnrDb,
      maxHops,
      masterCount,
      repeaterCount,
      ginCount,
      edgeCount,
    };
  });

  /** Actions */

  setScale(scale: TopologyScale): void {
    if (scale === this.scaleSignal()) return;
    this.scaleSignal.set(scale);
    this.initialData = generateCorinexBplTopology(scale);
    this.rawDevices.set(this.initialData.devices);
    this.rawLinks.set(this.initialData.links);
    this.faultedIdsSignal.set(new Set());
    this.collapsedIdsSignal.set(new Set());
    this.resetFilters();
    this.selectedDeviceIdSignal.set('PM-SUB01');
  }

  selectDevice(deviceId: string | null): void {
    this.selectedDeviceIdSignal.set(deviceId);
  }

  setLayout(layout: TopologyLayout): void {
    this.layoutSignal.set(layout);
  }

  setEdgeLabelMode(mode: EdgeLabelMode): void {
    this.edgeLabelModeSignal.set(mode);
  }

  updateFilter<K extends keyof TopologyFilterState>(key: K, value: TopologyFilterState[K]): void {
    this.filtersSignal.update((prev) => ({ ...prev, [key]: value }));
  }

  resetFilters(): void {
    this.filtersSignal.set({
      search: '',
      domainMasterId: 'all',
      role: 'all',
      status: 'all',
      phase: 'all',
    });
  }

  toggleCollapse(deviceId: string): void {
    const hasChildren = (this.childrenMap().get(deviceId)?.length ?? 0) > 0;
    if (!hasChildren) return;

    this.collapsedIdsSignal.update((prev) => {
      const next = new Set(prev);
      if (next.has(deviceId)) {
        next.delete(deviceId);
      } else {
        next.add(deviceId);
      }
      return next;
    });
  }

  expandAll(): void {
    this.collapsedIdsSignal.set(new Set());
  }

  /** Collapse all Tier-2 Repeaters so the user sees the core Proxy/Master + Repeater backbone. */
  collapseToBackbone(): void {
    const toCollapse = new Set<string>();
    for (const d of this.rawDevices()) {
      if (d.role === 'proxy-repeater' && d.hopCount >= 2) {
        toCollapse.add(d.id);
      }
    }
    this.collapsedIdsSignal.set(toCollapse);
  }

  /** Toggle a simulated outage fault on any device to see cascading BPL tree impact. */
  toggleDeviceFault(deviceId: string): void {
    const dev = this.rawDevices().find((d) => d.id === deviceId);
    if (!dev) return;

    // If the device is naturally offline in base data, allow healing it directly.
    if (dev.baseStatus === 'offline') {
      this.rawDevices.update((list) =>
        list.map((d) =>
          d.id === deviceId
            ? {
                ...d,
                status: d.status === 'offline' ? 'online' : 'offline',
                voltageV: d.status === 'offline' ? 231.2 : 0,
                loadAmps: d.status === 'offline' ? 11.4 : 0,
              }
            : d,
        ),
      );
      return;
    }

    this.faultedIdsSignal.update((prev) => {
      const next = new Set(prev);
      if (next.has(deviceId)) {
        next.delete(deviceId);
      } else {
        next.add(deviceId);
      }
      return next;
    });
  }

  clearAllFaults(): void {
    this.faultedIdsSignal.set(new Set());
    this.rawDevices.set(this.initialData.devices);
    this.rawLinks.set(this.initialData.links);
  }

  toggleLiveTelemetry(): void {
    const nextState = !this.liveTelemetrySignal();
    this.liveTelemetrySignal.set(nextState);

    if (nextState) {
      this.telemetryTimer = setInterval(() => this.pulseTelemetry(), 2600);
    } else if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  toggleThemeMode(): void {
    this.themeModeSignal.update((m) => (m === 'dark' ? 'light' : 'dark'));
  }

  /** Applies subtle realistic G.hn PHY rate, SNR, and line voltage fluctuations. */
  private pulseTelemetry(): void {
    this.rawLinks.update((links) =>
      links.map((link) => {
        if (link.quality === 'down') return link;
        const phyDelta = Math.round((Math.random() - 0.5) * 14);
        const snrDelta = Math.round((Math.random() - 0.5) * 18) / 10;
        const nextPhyDown = Math.max(18, Math.min(250, link.phyRateDownMbps + phyDelta));
        const nextPhyUp = Math.max(12, Math.round(nextPhyDown * 0.82));
        const nextSnr = Math.max(8.5, Math.min(35.5, Math.round((link.snrDb + snrDelta) * 10) / 10));
        return {
          ...link,
          phyRateDownMbps: nextPhyDown,
          phyRateUpMbps: nextPhyUp,
          snrDb: nextSnr,
        };
      }),
    );

    this.rawDevices.update((devices) =>
      devices.map((d) => {
        if (d.status === 'offline') return d;
        const vDelta = Math.round((Math.random() - 0.5) * 14) / 10;
        const baseV = d.phase === '3-Phase' ? 400 : 230;
        const nextV = Math.max(baseV - 14, Math.min(baseV + 14, Math.round((d.voltageV + vDelta) * 10) / 10));
        return {
          ...d,
          voltageV: nextV,
          lastSeenSec: Math.floor(Math.random() * 6) + 1,
        };
      }),
    );
  }
}

export type BplDeviceRole =
  | 'proxy-master'
  | 'proxy-repeater'
  | 'gin'
  | 'cpe'
  | 'smart-meter';

export type BplDeviceStatus = 'online' | 'degraded' | 'offline';

export type ElectricalPhase = '3-Phase' | 'L1' | 'L2' | 'L3';

export type LinkQuality = 'excellent' | 'good' | 'degraded' | 'down';

export type TopologyLayout = 'dagre-tb' | 'dagre-lr' | 'concentric' | 'cose';

export type TopologyScale = 128 | 350 | 700;

export type EdgeLabelMode = 'none' | 'phy' | 'snr' | 'phase';

export interface BplDevice {
  readonly id: string;
  readonly name: string;
  readonly role: BplDeviceRole;
  readonly model: string;
  readonly status: BplDeviceStatus;
  readonly baseStatus: BplDeviceStatus;
  readonly parentId: string | null;
  readonly domainMasterId: string;
  readonly hopCount: number;
  readonly substation: string;
  readonly feeder: string;
  readonly phase: ElectricalPhase;
  readonly macAddress: string;
  readonly ipAddress: string;
  readonly firmware: string;
  readonly uptimeHours: number;
  readonly voltageV: number;
  readonly loadAmps: number;
  readonly thdPercent: number;
  readonly temperatureC: number;
  readonly lastSeenSec: number;
}

export interface BplLink {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly domainMasterId: string;
  readonly phyRateDownMbps: number;
  readonly phyRateUpMbps: number;
  readonly snrDb: number;
  readonly attenuationDb: number;
  readonly packetLossPct: number;
  readonly phase: ElectricalPhase;
  readonly distanceMeters: number;
  readonly quality: LinkQuality;
}

export interface BplTopologyDataset {
  readonly devices: readonly BplDevice[];
  readonly links: readonly BplLink[];
}

export interface BplNetworkStats {
  readonly totalDevices: number;
  readonly visibleDevices: number;
  readonly onlineCount: number;
  readonly degradedCount: number;
  readonly offlineCount: number;
  readonly avgPhyMbps: number;
  readonly avgSnrDb: number;
  readonly maxHops: number;
  readonly masterCount: number;
  readonly repeaterCount: number;
  readonly ginCount: number;
  readonly edgeCount: number;
}

export interface TopologyFilterState {
  readonly search: string;
  readonly domainMasterId: string; // 'all' or specific Proxy/Master ID
  readonly role: BplDeviceRole | 'all';
  readonly status: BplDeviceStatus | 'all';
  readonly phase: ElectricalPhase | 'all';
}

export interface HoverTooltipData {
  readonly kind: 'device' | 'link';
  readonly x: number;
  readonly y: number;
  readonly device?: BplDevice;
  readonly link?: BplLink;
  readonly childCount?: number;
  readonly isCollapsed?: boolean;
}

export const ROLE_LABELS: Record<BplDeviceRole, string> = {
  'proxy-master': 'Proxy / Master (Headend)',
  'proxy-repeater': 'Proxy Repeater',
  gin: 'Grid Intelligence Node',
  cpe: 'BPL CPE Gateway',
  'smart-meter': '1T Smart Meter',
};

export const ROLE_SHORT_LABELS: Record<BplDeviceRole, string> = {
  'proxy-master': 'Proxy/Master',
  'proxy-repeater': 'Repeater',
  gin: 'GIN',
  cpe: 'CPE',
  'smart-meter': '1T Meter',
};

export function computeLinkQuality(
  phyRateDownMbps: number,
  snrDb: number,
  targetStatus: BplDeviceStatus,
): LinkQuality {
  if (targetStatus === 'offline' || phyRateDownMbps <= 0) {
    return 'down';
  }
  if (targetStatus === 'degraded' || phyRateDownMbps < 60 || snrDb < 16) {
    return 'degraded';
  }
  if (phyRateDownMbps >= 130 && snrDb >= 24) {
    return 'excellent';
  }
  return 'good';
}

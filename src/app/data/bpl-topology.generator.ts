import {
  BplDevice,
  BplDeviceRole,
  BplDeviceStatus,
  BplLink,
  BplTopologyDataset,
  ElectricalPhase,
  TopologyScale,
  computeLinkQuality,
} from '../models/bpl-topology.model';

/**
 * Deterministic Mulberry32 PRNG so each BPL topology scale (128 / 350 / 700)
 * is reproducible across reloads with realistic power-line telemetry variance.
 */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SubstationBlueprint {
  readonly code: string;
  readonly masterId: string;
  readonly substation: string;
  readonly location: string;
  readonly ipSubnet: number;
  readonly tier1Repeaters: number;
  readonly directGins: number;
  readonly tier2RepeatersPerT1: readonly number[];
  readonly edgeChildrenPerT2: readonly number[];
  readonly edgeChildrenPerT1Direct: readonly number[];
}

const COMPACT_SUBSTATIONS: readonly SubstationBlueprint[] = [
  {
    code: 'N',
    masterId: 'PM-SUB01',
    substation: 'Substation North 11kV/400V',
    location: 'North District Transformer Bay 1',
    ipSubnet: 10,
    tier1Repeaters: 5,
    directGins: 2,
    tier2RepeatersPerT1: [2, 2, 1, 1, 1],
    edgeChildrenPerT2: [4, 3, 4, 3, 3, 3, 3],
    edgeChildrenPerT1Direct: [2, 2, 2, 1, 1],
  },
  {
    code: 'E',
    masterId: 'PM-SUB02',
    substation: 'Substation East 11kV/400V',
    location: 'East Industrial Park Feeder Hub',
    ipSubnet: 20,
    tier1Repeaters: 4,
    directGins: 2,
    tier2RepeatersPerT1: [2, 2, 1, 1],
    edgeChildrenPerT2: [4, 4, 4, 3, 4, 3],
    edgeChildrenPerT1Direct: [2, 2, 2, 1],
  },
  {
    code: 'W',
    masterId: 'PM-SUB03',
    substation: 'Substation West 11kV/400V',
    location: 'West Residential LV Distribution',
    ipSubnet: 30,
    tier1Repeaters: 4,
    directGins: 1,
    tier2RepeatersPerT1: [2, 1, 2, 1],
    edgeChildrenPerT2: [4, 4, 3, 4, 3, 4],
    edgeChildrenPerT1Direct: [2, 1, 2, 1],
  },
];

const LARGE_DISTRICTS: readonly { code: string; name: string; location: string }[] = [
  { code: 'N', name: 'Substation North 11kV/400V', location: 'North District Transformer Bay 1' },
  { code: 'E', name: 'Substation East 11kV/400V', location: 'East Industrial Park Feeder Hub' },
  { code: 'W', name: 'Substation West 11kV/400V', location: 'West Residential LV Distribution' },
  { code: 'S', name: 'Substation South 11kV/400V', location: 'South Harbor Switching Station' },
  { code: 'C', name: 'Substation Central 11kV/400V', location: 'Central Metro Vault #4' },
  { code: 'H', name: 'Substation Highland 11kV/400V', location: 'Highland Ridge Distribution Bay' },
  { code: 'R', name: 'Substation Riverside 11kV/400V', location: 'Riverside Solar Microgrid Tie' },
  { code: 'M', name: 'Substation Meadow 11kV/400V', location: 'Meadowbrook Residential Hub' },
  { code: 'K', name: 'Substation Creek 11kV/400V', location: 'Clear Creek Commercial Feeder' },
  { code: 'P', name: 'Substation Park 11kV/400V', location: 'Tech Park Primary Transformer' },
];

/**
 * Each large substation blueprint yields exactly 70 BPL devices:
 * 1 Proxy/Master + 2 direct GINs + 5 Tier-1 Repeaters + 10 T1 direct children
 * + 10 Tier-2 Repeaters + 42 T2 edge children = 70 devices.
 * 5 substations = 350 devices; 10 substations = 700 devices.
 */
function buildLargeSubstationBlueprints(count: number): readonly SubstationBlueprint[] {
  return LARGE_DISTRICTS.slice(0, count).map((district, index) => ({
    code: district.code,
    masterId: `PM-SUB${String(index + 1).padStart(2, '0')}`,
    substation: district.name,
    location: district.location,
    ipSubnet: 10 + index * 10,
    tier1Repeaters: 5,
    directGins: 2,
    tier2RepeatersPerT1: [2, 2, 2, 2, 2],
    edgeChildrenPerT2: [5, 4, 4, 4, 4, 4, 4, 4, 5, 4],
    edgeChildrenPerT1Direct: [2, 2, 2, 2, 2],
  }));
}

const PHASES: readonly ElectricalPhase[] = ['L1', 'L2', 'L3'];

const STREET_NAMES: readonly string[] = [
  'Oak Ridge',
  'Cedar Ave',
  'Birch Lane',
  'Maple Grove',
  'Elm Court',
  'Pine Crest',
  'Willow Way',
  'Spruce Blvd',
  'Alder Terrace',
  'Sycamore St',
  'Juniper Rd',
  'Poplar Drive',
  'Chestnut Pl',
  'Harbor View',
  'Summit Way',
  'Foundry Rd',
  'Millworks Ave',
  'Parkside Cir',
  'Linden Walk',
  'Aspen Ct',
  'Hawthorn Rd',
  'Redwood Ave',
];

const MODEL_BY_ROLE: Record<BplDeviceRole, string> = {
  'proxy-master': 'Corinex BPL Headend LTE-G.hn',
  'proxy-repeater': 'Corinex HP-Repeater G.hn',
  gin: 'Corinex GIN-3P Grid Sensor',
  cpe: 'Corinex CPE-200 BPL Gateway',
  'smart-meter': 'Corinex 1T G.hn Meter Module',
};

const FIRMWARES = ['v4.18.2-Ghn', 'v4.18.2-Ghn', 'v4.18.1-Ghn', 'v4.17.9-Ghn'];

export function generateCorinexBplTopology(scale: TopologyScale = 700): BplTopologyDataset {
  const rand = createRng(20261128 + scale);
  const substations =
    scale === 128
      ? COMPACT_SUBSTATIONS
      : scale === 350
        ? buildLargeSubstationBlueprints(5)
        : buildLargeSubstationBlueprints(10);

  const devices: BplDevice[] = [];
  const links: BplLink[] = [];

  let macCounter = 0x1001;
  let globalMeterSeq = 1;
  let globalCpeSeq = 1;
  let globalGinSeq = 1;

  const nextMac = (): string => {
    const val = macCounter++;
    const b4 = ((val >> 16) & 0xff).toString(16).padStart(2, '0');
    const b5 = ((val >> 8) & 0xff).toString(16).padStart(2, '0');
    const b6 = (val & 0xff).toString(16).padStart(2, '0');
    return `00:13:95:${b4}:${b5}:${b6}`.toUpperCase();
  };

  const pickRange = (min: number, max: number, decimals = 1): number => {
    const factor = 10 ** decimals;
    return Math.round((min + rand() * (max - min)) * factor) / factor;
  };

  const makeDevice = (params: {
    id: string;
    name: string;
    role: BplDeviceRole;
    parentId: string | null;
    domainMasterId: string;
    hopCount: number;
    substation: string;
    feeder: string;
    phase: ElectricalPhase;
    ipSubnet: number;
    ipHost: number;
    forceStatus?: BplDeviceStatus;
  }): BplDevice => {
    let status: BplDeviceStatus = params.forceStatus ?? 'online';
    if (!params.forceStatus) {
      const roll = rand();
      if (params.hopCount >= 3 && roll < 0.035) {
        status = 'offline';
      } else if (params.hopCount >= 2 && roll < 0.12) {
        status = 'degraded';
      } else if (params.hopCount === 1 && roll < 0.04) {
        status = 'degraded';
      }
    }

    const isThreePhase = params.phase === '3-Phase';
    const baseVoltage = isThreePhase ? 400 : 230;
    const voltageDrift = status === 'degraded' ? pickRange(-11, 11, 1) : pickRange(-4.2, 4.5, 1);

    return {
      id: params.id,
      name: params.name,
      role: params.role,
      model: MODEL_BY_ROLE[params.role],
      status,
      baseStatus: status,
      parentId: params.parentId,
      domainMasterId: params.domainMasterId,
      hopCount: params.hopCount,
      substation: params.substation,
      feeder: params.feeder,
      phase: params.phase,
      macAddress: nextMac(),
      ipAddress: `10.42.${params.ipSubnet}.${params.ipHost}`,
      firmware: FIRMWARES[Math.floor(rand() * FIRMWARES.length)],
      uptimeHours: status === 'offline' ? 0 : Math.floor(pickRange(48, 3420, 0)),
      voltageV: status === 'offline' ? 0 : Math.round((baseVoltage + voltageDrift) * 10) / 10,
      loadAmps:
        status === 'offline'
          ? 0
          : params.role === 'proxy-master'
            ? pickRange(140, 320, 1)
            : params.role === 'proxy-repeater'
              ? pickRange(45, 115, 1)
              : params.role === 'gin'
                ? pickRange(28, 85, 1)
                : pickRange(4.2, 24.8, 1),
      thdPercent:
        status === 'offline'
          ? 0
          : status === 'degraded'
            ? pickRange(3.8, 6.4, 2)
            : pickRange(1.1, 3.1, 2),
      temperatureC: status === 'offline' ? 21 : pickRange(31, 56, 1),
      lastSeenSec:
        status === 'offline' ? Math.floor(pickRange(420, 7200, 0)) : Math.floor(pickRange(1, 14, 0)),
    };
  };

  const makeLink = (parent: BplDevice, child: BplDevice): BplLink => {
    const isDown = child.status === 'offline' || parent.status === 'offline';
    const isDegraded = !isDown && (child.status === 'degraded' || parent.status === 'degraded');

    const hopPenalty = Math.max(0, child.hopCount - 1) * 28;
    const rawPhyDown = isDown
      ? 0
      : isDegraded
        ? pickRange(22, 56, 0)
        : Math.max(68, pickRange(155, 240, 0) - hopPenalty);
    const rawPhyUp = isDown ? 0 : Math.max(12, Math.round(rawPhyDown * pickRange(0.72, 0.92, 2)));

    const snrDb = isDown
      ? 0
      : isDegraded
        ? pickRange(9.4, 15.6, 1)
        : Math.max(16.2, pickRange(25.0, 33.8, 1) - (child.hopCount - 1) * 3.1);

    const attenuationDb = isDown
      ? 72
      : isDegraded
        ? pickRange(52, 66, 1)
        : pickRange(18, 34, 1) + (child.hopCount - 1) * 8.5;

    const distanceMeters = Math.round(
      child.role === 'proxy-repeater'
        ? pickRange(140, 360, 0)
        : child.role === 'gin'
          ? pickRange(60, 190, 0)
          : pickRange(35, 165, 0),
    );

    const packetLossPct = isDown
      ? 100
      : isDegraded
        ? pickRange(1.8, 6.5, 2)
        : pickRange(0.0, 0.35, 2);

    const quality = computeLinkQuality(rawPhyDown, snrDb, child.status);

    return {
      id: `LNK-${parent.id}-${child.id}`,
      sourceId: parent.id,
      targetId: child.id,
      domainMasterId: child.domainMasterId,
      phyRateDownMbps: Math.round(rawPhyDown),
      phyRateUpMbps: Math.round(rawPhyUp),
      snrDb: Math.round(snrDb * 10) / 10,
      attenuationDb: Math.round(attenuationDb * 10) / 10,
      packetLossPct,
      phase: child.phase,
      distanceMeters,
      quality,
    };
  };

  for (const sub of substations) {
    let hostIp = 1;
    const master = makeDevice({
      id: sub.masterId,
      name: sub.location,
      role: 'proxy-master',
      parentId: null,
      domainMasterId: sub.masterId,
      hopCount: 0,
      substation: sub.substation,
      feeder: `BUS-${sub.code}0`,
      phase: '3-Phase',
      ipSubnet: sub.ipSubnet,
      ipHost: hostIp++,
      forceStatus: 'online',
    });
    devices.push(master);

    for (let g = 1; g <= sub.directGins; g++) {
      const ginId = `GIN-${sub.code}${String(globalGinSeq++).padStart(2, '0')}`;
      const gin = makeDevice({
        id: ginId,
        name: `${sub.code}-Busbar Monitor #${g}`,
        role: 'gin',
        parentId: master.id,
        domainMasterId: sub.masterId,
        hopCount: 1,
        substation: sub.substation,
        feeder: `BUS-${sub.code}${g}`,
        phase: '3-Phase',
        ipSubnet: sub.ipSubnet,
        ipHost: hostIp++,
        forceStatus: 'online',
      });
      devices.push(gin);
      links.push(makeLink(master, gin));
    }

    let t2GlobalIndex = 0;
    for (let r1 = 0; r1 < sub.tier1Repeaters; r1++) {
      const feederName = `FDR-${sub.code}${r1 + 1}`;
      const r1Id = `PR-${sub.code}${r1 + 1}`;
      const street = STREET_NAMES[(r1 * 3 + sub.ipSubnet) % STREET_NAMES.length];
      const r1Device = makeDevice({
        id: r1Id,
        name: `${street} Feeder Proxy`,
        role: 'proxy-repeater',
        parentId: master.id,
        domainMasterId: sub.masterId,
        hopCount: 1,
        substation: sub.substation,
        feeder: feederName,
        phase: '3-Phase',
        ipSubnet: sub.ipSubnet,
        ipHost: hostIp++,
        forceStatus: r1 === 3 && sub.code === 'E' ? 'degraded' : 'online',
      });
      devices.push(r1Device);
      links.push(makeLink(master, r1Device));

      const directCount = sub.edgeChildrenPerT1Direct[r1] ?? 1;
      for (let d = 0; d < directCount; d++) {
        const isGin = d === 0 && r1 % 2 === 0;
        const isCpe = !isGin && d % 2 === 1;
        const role: BplDeviceRole = isGin ? 'gin' : isCpe ? 'cpe' : 'smart-meter';
        const childId = isGin
          ? `GIN-${sub.code}${String(globalGinSeq++).padStart(2, '0')}`
          : isCpe
            ? `CPE-${String(globalCpeSeq++).padStart(3, '0')}`
            : `MTR-${String(globalMeterSeq++).padStart(3, '0')}`;
        const child = makeDevice({
          id: childId,
          name: isGin
            ? `${street} Lateral GIN`
            : isCpe
              ? `${street} Commercial CPE`
              : `${street} Meter #${100 + d * 12}`,
          role,
          parentId: r1Device.id,
          domainMasterId: sub.masterId,
          hopCount: 2,
          substation: sub.substation,
          feeder: feederName,
          phase: isGin ? '3-Phase' : PHASES[(r1 + d) % 3],
          ipSubnet: sub.ipSubnet,
          ipHost: hostIp++,
        });
        devices.push(child);
        links.push(makeLink(r1Device, child));
      }

      const t2Count = sub.tier2RepeatersPerT1[r1] ?? 1;
      for (let r2 = 0; r2 < t2Count; r2++) {
        const r2Id = `PR-${sub.code}${r1 + 1}-${String.fromCharCode(65 + r2)}`;
        const branchStreet = STREET_NAMES[(t2GlobalIndex * 2 + sub.ipSubnet + 5) % STREET_NAMES.length];
        const r2Device = makeDevice({
          id: r2Id,
          name: `${branchStreet} Pole Repeater`,
          role: 'proxy-repeater',
          parentId: r1Device.id,
          domainMasterId: sub.masterId,
          hopCount: 2,
          substation: sub.substation,
          feeder: feederName,
          phase: '3-Phase',
          ipSubnet: sub.ipSubnet,
          ipHost: hostIp++,
        });
        devices.push(r2Device);
        links.push(makeLink(r1Device, r2Device));

        const leafCount = sub.edgeChildrenPerT2[t2GlobalIndex] ?? 3;
        let lastHop3Cpe: BplDevice | null = null;
        for (let lf = 0; lf < leafCount; lf++) {
          const isGin = lf === 0 && t2GlobalIndex % 3 === 1;
          const isCpe = !isGin && lf === 1;
          const role: BplDeviceRole = isGin ? 'gin' : isCpe ? 'cpe' : 'smart-meter';
          const leafId = isGin
            ? `GIN-${sub.code}${String(globalGinSeq++).padStart(2, '0')}`
            : isCpe
              ? `CPE-${String(globalCpeSeq++).padStart(3, '0')}`
              : `MTR-${String(globalMeterSeq++).padStart(3, '0')}`;

          const daisyChain = lf === leafCount - 1 && lastHop3Cpe !== null && t2GlobalIndex % 2 === 0;
          const parentNode = daisyChain ? lastHop3Cpe! : r2Device;
          const hop = daisyChain ? 4 : 3;

          const leaf = makeDevice({
            id: leafId,
            name: isGin
              ? `${branchStreet} Feeder Sensor`
              : isCpe
                ? `${branchStreet} Gateway #${lf + 1}`
                : `${branchStreet} Premise #${20 + lf * 7}`,
            role,
            parentId: parentNode.id,
            domainMasterId: sub.masterId,
            hopCount: hop,
            substation: sub.substation,
            feeder: feederName,
            phase: isGin ? '3-Phase' : PHASES[(t2GlobalIndex + lf) % 3],
            ipSubnet: sub.ipSubnet,
            ipHost: hostIp++,
          });
          devices.push(leaf);
          links.push(makeLink(parentNode, leaf));

          if (isCpe && leaf.status !== 'offline') {
            lastHop3Cpe = leaf;
          }
        }
        t2GlobalIndex++;
      }
    }
  }

  return { devices, links };
}

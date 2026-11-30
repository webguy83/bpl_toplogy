import { TestBed } from '@angular/core/testing';
import { BplTopologyStore } from './bpl-topology.store';

describe('BplTopologyStore', () => {
  let store: BplTopologyStore;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    store = TestBed.inject(BplTopologyStore);
  });

  it('should generate 700 BPL devices by default starting from 10 Proxy/Master roots', () => {
    const devices = store.devices();
    expect(devices.length).toBe(700);
    expect(store.links().length).toBe(690);

    const masters = store.proxyMasters();
    expect(masters.length).toBe(10);
    for (const master of masters) {
      expect(master.parentId).toBeNull();
      expect(master.hopCount).toBe(0);
    }

    const deviceMap = store.deviceMap();
    for (const dev of devices) {
      if (dev.role !== 'proxy-master') {
        expect(dev.parentId).not.toBeNull();
        expect(deviceMap.has(dev.parentId!)).toBe(true);
        expect(dev.hopCount).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('should support switching cleanly between 128, 350, and 700 device scales', () => {
    store.setScale(128);
    expect(store.devices().length).toBe(128);
    expect(store.proxyMasters().length).toBe(3);

    store.setScale(350);
    expect(store.devices().length).toBe(350);
    expect(store.proxyMasters().length).toBe(5);

    store.setScale(700);
    expect(store.devices().length).toBe(700);
    expect(store.proxyMasters().length).toBe(10);
  });

  it('should propagate cascading offline outages from a Proxy Repeater to its children', () => {
    const targetRepeater = store.devices().find((d) => d.id === 'PR-N1');
    expect(targetRepeater).toBeDefined();

    const directChildren = store.childrenMap().get('PR-N1') ?? [];
    expect(directChildren.length).toBeGreaterThan(0);

    store.toggleDeviceFault('PR-N1');

    const updatedRepeater = store.deviceMap().get('PR-N1');
    expect(updatedRepeater?.status).toBe('offline');

    for (const childId of directChildren) {
      const child = store.deviceMap().get(childId);
      expect(child?.status).toBe('offline');
      const link = store.linkByTargetMap().get(childId);
      expect(link?.quality).toBe('down');
      expect(link?.phyRateDownMbps).toBe(0);
    }

    store.clearAllFaults();
    expect(store.deviceMap().get('PR-N1')?.status).toBe('online');
  });

  it('should fold and unfold subtrees when collapsing a Proxy/Master or Repeater', () => {
    expect(store.visibleDevices().length).toBe(700);

    store.collapseToBackbone();
    expect(store.visibleDevices().length).toBeLessThan(700);

    store.expandAll();
    expect(store.visibleDevices().length).toBe(700);
  });

  it('should preserve ancestor path to Proxy/Master when filtering by leaf device ID', () => {
    const leaf = store.devices().find((d) => d.hopCount >= 3);
    expect(leaf).toBeDefined();

    store.updateFilter('search', leaf!.id);
    const visibleIds = new Set(store.visibleDevices().map((d) => d.id));
    expect(visibleIds.has(leaf!.id)).toBe(true);
    expect(visibleIds.has(leaf!.domainMasterId)).toBe(true);
  });
});

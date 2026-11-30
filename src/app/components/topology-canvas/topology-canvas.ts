import { TitleCasePipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Toolbar, ToolbarWidget } from '@angular/aria/toolbar';
import { MatButton, MatIconButton } from '@angular/material/button';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardSubtitle,
  MatCardTitle,
} from '@angular/material/card';
import {
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from '@angular/material/expansion';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import cytoscape, {
  Core,
  EdgeSingular,
  ElementDefinition,
  NodeSingular,
  StylesheetStyle,
} from 'cytoscape';
import cytoscapeDagre from 'cytoscape-dagre';
import {
  BplDevice,
  BplDeviceRole,
  BplLink,
  EdgeLabelMode,
  HoverTooltipData,
  ROLE_SHORT_LABELS,
  TopologyLayout,
} from '../../models/bpl-topology.model';
import { BplTopologyStore } from '../../services/bpl-topology.store';

cytoscape.use(cytoscapeDagre);

function svgDataUri(svgPath: string, strokeColor: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const ROLE_ICONS: Record<BplDeviceRole, string> = {
  'proxy-master': svgDataUri(
    '<path d="M12 2L4 7v10l8 5 8-5V7l-8-5z"/><path d="M12 22V12"/><path d="M4 7l8 5 8-5"/><circle cx="12" cy="12" r="2.2" fill="#22d3ee"/>',
    '#22d3ee',
  ),
  'proxy-repeater': svgDataUri(
    '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2.3" fill="#a5b4fc"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
    '#a5b4fc',
  ),
  gin: svgDataUri(
    '<polyline points="2 12 6 12 9 4 15 20 18 12 22 12"/>',
    '#34d399',
  ),
  cpe: svgDataUri(
    '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 13V8"/><path d="M17 13V8"/><circle cx="7" cy="16.5" r="0.9" fill="#7dd3fc"/><circle cx="11" cy="16.5" r="0.9" fill="#7dd3fc"/>',
    '#7dd3fc',
  ),
  'smart-meter': svgDataUri(
    '<circle cx="12" cy="12" r="8"/><path d="M12 12l3.5-3.5"/><path d="M8 16h8"/>',
    '#bae6fd',
  ),
};

export interface FocusRequest {
  readonly deviceId: string;
  readonly nonce: number;
}

@Component({
  selector: 'app-topology-canvas',
  imports: [
    TitleCasePipe,
    Toolbar,
    ToolbarWidget,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardSubtitle,
    MatCardContent,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatIconButton,
    MatButton,
    MatIcon,
    MatTooltip,
  ],
  templateUrl: './topology-canvas.html',
  styleUrl: './topology-canvas.css',
})
export class TopologyCanvas {
  protected readonly store = inject(BplTopologyStore);
  private readonly destroyRef = inject(DestroyRef);

  readonly focusRequest = input<FocusRequest | null>(null);

  private readonly cyHost = viewChild.required<ElementRef<HTMLDivElement>>('cyHost');

  protected readonly tooltip = signal<HoverTooltipData | null>(null);
  protected readonly zoomPercent = signal<number>(100);
  protected readonly showLegend = signal<boolean>(true);
  protected readonly roleShortLabels = ROLE_SHORT_LABELS;

  private cy: Core | null = null;
  private isHeadless = false;
  private lastStructureSignature = '';
  private lastLayout: TopologyLayout | null = null;

  constructor() {
    afterNextRender(() => {
      this.initCytoscape();
    });

    this.destroyRef.onDestroy(() => {
      this.cy?.destroy();
      this.cy = null;
    });

    // Re-style Cytoscape labels/surfaces when switching M3 Dark <-> Light mode
    effect(() => {
      const mode = this.store.themeMode();
      if (!this.cy) return;
      this.cy.style(this.buildStylesheet(mode));
    });

    // Sync devices, links, collapsed badges, and layout
    effect(() => {
      const devices = this.store.visibleDevices();
      const links = this.store.visibleLinks();
      const layout = this.store.layout();
      const collapsed = this.store.collapsedIds();
      const descendants = this.store.descendantCounts();
      const edgeLabelMode = this.store.edgeLabelMode();

      if (!this.cy) return;

      this.syncGraphData(devices, links, layout, collapsed, descendants, edgeLabelMode);
    });

    // Sync selection, upstream Proxy/Master path trace, and filter match emphasis
    effect(() => {
      const selectedId = this.store.selectedDeviceId();
      const upstreamPath = this.store.upstreamPath();
      const matchedIds = this.store.matchedDeviceIds();
      const filters = this.store.filters();
      this.store.visibleDevices();

      if (!this.cy) return;

      const hasActiveFilter =
        filters.search.trim().length > 0 ||
        filters.role !== 'all' ||
        filters.status !== 'all' ||
        filters.phase !== 'all';

      this.applyVisualHighlights(selectedId, upstreamPath, matchedIds, hasActiveFilter);
    });

    // React to explicit "Locate on Map" requests
    effect(() => {
      const req = this.focusRequest();
      if (!req || !this.cy) return;
      untracked(() => this.centerOnDevice(req.deviceId));
    });
  }

  protected zoomIn(): void {
    if (!this.cy) return;
    const nextZoom = Math.min(2.6, this.cy.zoom() * 1.25);
    this.cy.animate({
      zoom: { level: nextZoom, renderedPosition: this.viewportCenter() },
      duration: 180,
    });
  }

  protected zoomOut(): void {
    if (!this.cy) return;
    const nextZoom = Math.max(0.18, this.cy.zoom() / 1.25);
    this.cy.animate({
      zoom: { level: nextZoom, renderedPosition: this.viewportCenter() },
      duration: 180,
    });
  }

  protected fitView(): void {
    if (!this.cy) return;
    this.cy.animate({
      fit: { eles: this.cy.elements(), padding: 42 },
      duration: 280,
    });
  }

  protected centerSelected(): void {
    const id = this.store.selectedDeviceId();
    if (id) {
      this.centerOnDevice(id);
    } else {
      this.fitView();
    }
  }

  protected toggleLegend(): void {
    this.showLegend.update((v) => !v);
  }

  private hasCanvasSupport(): boolean {
    try {
      const canvas = document.createElement('canvas');
      return typeof canvas.getContext === 'function' && canvas.getContext('2d') !== null;
    } catch {
      return false;
    }
  }

  private viewportCenter(): { x: number; y: number } {
    const host = this.cyHost().nativeElement;
    return { x: host.clientWidth / 2, y: host.clientHeight / 2 };
  }

  private centerOnDevice(deviceId: string): void {
    if (!this.cy) return;
    const node = this.cy.getElementById(deviceId);
    if (!node || node.empty()) return;
    this.cy.animate({
      center: { eles: node },
      zoom: Math.max(this.cy.zoom(), 1.15),
      duration: 320,
    });
  }

  private initCytoscape(): void {
    const container = this.cyHost().nativeElement;
    const canRenderCanvas = this.hasCanvasSupport();
    this.isHeadless = !canRenderCanvas;

    this.cy = cytoscape({
      container: canRenderCanvas ? container : undefined,
      headless: this.isHeadless,
      elements: [],
      style: this.buildStylesheet(this.store.themeMode()),
      minZoom: 0.06,
      maxZoom: 2.8,
      textureOnViewport: true,
      selectionType: 'single',
    });

    this.cy.on('tap', 'node', (evt) => {
      const node = evt.target as NodeSingular;
      this.store.selectDevice(node.id());
    });

    this.cy.on('dbltap', 'node', (evt) => {
      const node = evt.target as NodeSingular;
      this.store.toggleCollapse(node.id());
    });

    this.cy.on('tap', (evt) => {
      if (evt.target === this.cy) {
        this.store.selectDevice(null);
      }
    });

    this.cy.on('mouseover', 'node', (evt) => {
      const node = evt.target as NodeSingular;
      const dev = this.store.deviceMap().get(node.id());
      if (!dev) return;
      const pos = evt.renderedPosition;
      const childCount = this.store.descendantCounts().get(dev.id) ?? 0;
      const isCollapsed = this.store.collapsedIds().has(dev.id);
      this.tooltip.set({
        kind: 'device',
        x: pos.x,
        y: pos.y,
        device: dev,
        childCount,
        isCollapsed,
      });
      container.style.cursor = 'pointer';
    });

    this.cy.on('mouseover', 'edge', (evt) => {
      const edge = evt.target as EdgeSingular;
      const targetId = edge.data('target') as string;
      const link = this.store.linkByTargetMap().get(targetId);
      if (!link) return;
      const pos = evt.renderedPosition;
      this.tooltip.set({
        kind: 'link',
        x: pos.x,
        y: pos.y,
        link,
      });
      container.style.cursor = 'pointer';
    });

    this.cy.on('mouseout', 'node, edge', () => {
      this.tooltip.set(null);
      container.style.cursor = 'grab';
    });

    this.cy.on('zoom', () => {
      if (!this.cy) return;
      this.zoomPercent.set(Math.round(this.cy.zoom() * 100));
    });

    this.syncGraphData(
      this.store.visibleDevices(),
      this.store.visibleLinks(),
      this.store.layout(),
      this.store.collapsedIds(),
      this.store.descendantCounts(),
      this.store.edgeLabelMode(),
    );

    const filters = this.store.filters();
    const hasFilter =
      filters.search.trim().length > 0 ||
      filters.role !== 'all' ||
      filters.status !== 'all' ||
      filters.phase !== 'all';
    this.applyVisualHighlights(
      this.store.selectedDeviceId(),
      this.store.upstreamPath(),
      this.store.matchedDeviceIds(),
      hasFilter,
    );
  }

  private syncGraphData(
    devices: readonly BplDevice[],
    links: readonly BplLink[],
    layout: TopologyLayout,
    collapsed: ReadonlySet<string>,
    descendants: ReadonlyMap<string, number>,
    edgeLabelMode: EdgeLabelMode,
  ): void {
    const cy = this.cy;
    if (!cy) return;

    const signature =
      devices.map((d) => d.id).join(',') + '|' + links.map((l) => l.id).join(',');

    const needsRebuild = signature !== this.lastStructureSignature;
    const needsLayout = needsRebuild || layout !== this.lastLayout;

    if (needsRebuild) {
      const elements: ElementDefinition[] = [
        ...devices.map((d) => this.toNodeDef(d, collapsed, descendants)),
        ...links.map((l) => this.toEdgeDef(l, edgeLabelMode)),
      ];

      cy.batch(() => {
        cy.elements().remove();
        cy.add(elements);
      });
      this.lastStructureSignature = signature;
    } else {
      cy.batch(() => {
        for (const d of devices) {
          const node = cy.getElementById(d.id);
          if (!node.empty()) {
            const isCol = collapsed.has(d.id);
            const descCount = descendants.get(d.id) ?? 0;
            node.data({
              label: isCol && descCount > 0 ? `${d.id} (+${descCount})` : d.id,
              status: d.status,
              collapsed: isCol ? 'yes' : 'no',
            });
          }
        }
        for (const l of links) {
          const edge = cy.getElementById(l.id);
          if (!edge.empty()) {
            edge.data({
              quality: l.quality,
              edgeLabel: this.formatEdgeLabel(l, edgeLabelMode),
              phyDown: l.phyRateDownMbps,
            });
          }
        }
      });
    }

    if (needsLayout) {
      this.lastLayout = layout;
      this.runLayout(layout);
    }
  }

  private toNodeDef(
    d: BplDevice,
    collapsed: ReadonlySet<string>,
    descendants: ReadonlyMap<string, number>,
  ): ElementDefinition {
    const isCol = collapsed.has(d.id);
    const descCount = descendants.get(d.id) ?? 0;
    return {
      group: 'nodes',
      data: {
        id: d.id,
        label: isCol && descCount > 0 ? `${d.id} (+${descCount})` : d.id,
        role: d.role,
        status: d.status,
        hopCount: d.hopCount,
        domainMasterId: d.domainMasterId,
        collapsed: isCol ? 'yes' : 'no',
        icon: ROLE_ICONS[d.role],
      },
    };
  }

  private toEdgeDef(l: BplLink, mode: EdgeLabelMode): ElementDefinition {
    return {
      group: 'edges',
      data: {
        id: l.id,
        source: l.sourceId,
        target: l.targetId,
        quality: l.quality,
        phyDown: l.phyRateDownMbps,
        edgeLabel: this.formatEdgeLabel(l, mode),
      },
    };
  }

  private formatEdgeLabel(link: BplLink, mode: EdgeLabelMode): string {
    if (mode === 'none') return '';
    if (link.quality === 'down') return 'DOWN';
    switch (mode) {
      case 'phy':
        return `${link.phyRateDownMbps}M`;
      case 'snr':
        return `${link.snrDb}dB`;
      case 'phase':
        return link.phase === '3-Phase' ? '3Φ' : link.phase;
    }
  }

  private runLayout(layout: TopologyLayout): void {
    const cy = this.cy;
    if (!cy || cy.nodes().empty()) return;

    const nodeCount = cy.nodes().length;
    const isLarge = nodeCount > 250;
    const shouldAnimate = !this.isHeadless && !isLarge;
    let options: cytoscape.LayoutOptions;

    if (layout === 'dagre-tb' || layout === 'dagre-lr') {
      const isHorizontal = layout === 'dagre-lr';
      options = {
        name: 'dagre',
        rankDir: isHorizontal ? 'LR' : 'TB',
        nodeSep: isLarge ? 14 : isHorizontal ? 20 : 22,
        rankSep: isLarge ? 115 : isHorizontal ? 130 : 135,
        edgeSep: isLarge ? 6 : 10,
        ranker: 'tight-tree',
        fit: true,
        padding: isLarge ? 32 : 44,
        animate: shouldAnimate,
        animationDuration: 360,
        animationEasing: 'ease-out-cubic',
      } as cytoscape.LayoutOptions;
    } else if (layout === 'concentric') {
      options = {
        name: 'concentric',
        fit: true,
        padding: 40,
        minNodeSpacing: isLarge ? 16 : 26,
        spacingFactor: isLarge ? 1.05 : 1.15,
        animate: shouldAnimate,
        animationDuration: 420,
        concentric: (node: NodeSingular) => {
          const hop = (node.data('hopCount') as number) ?? 0;
          return 10 - hop * 2;
        },
        levelWidth: () => 2,
      };
    } else {
      options = {
        name: 'cose',
        fit: true,
        padding: 40,
        animate: shouldAnimate,
        animationDuration: 520,
        nodeRepulsion: () => (isLarge ? 5500 : 8500),
        idealEdgeLength: () => (isLarge ? 58 : 74),
        gravity: isLarge ? 0.5 : 0.35,
        numIter: isLarge ? 180 : 400,
      };
    }

    const runner = cy.layout(options);
    runner.on('layoutstop', () => {
      if (this.cy) {
        this.zoomPercent.set(Math.round(this.cy.zoom() * 100));
      }
    });
    runner.run();
  }

  private applyVisualHighlights(
    selectedId: string | null,
    upstreamPath: readonly BplDevice[],
    matchedIds: ReadonlySet<string>,
    hasActiveFilter: boolean,
  ): void {
    const cy = this.cy;
    if (!cy) return;

    cy.batch(() => {
      cy.elements().removeClass('selected-node in-path dimmed filter-match');

      if (hasActiveFilter) {
        cy.nodes().forEach((n) => {
          if (matchedIds.has(n.id())) {
            n.addClass('filter-match');
          } else {
            n.addClass('dimmed');
          }
        });
      }

      if (!selectedId) return;

      const selectedNode = cy.getElementById(selectedId);
      if (selectedNode.empty()) return;

      selectedNode.addClass('selected-node');

      const hop = (selectedNode.data('hopCount') as number) ?? 0;
      const highlightIds = new Set<string>();
      const highlightEdgeIds = new Set<string>();

      if (hop === 0) {
        const domainId = selectedNode.id();
        cy.nodes().forEach((n) => {
          if (n.data('domainMasterId') === domainId) {
            highlightIds.add(n.id());
          }
        });
        cy.edges().forEach((e) => {
          if (highlightIds.has(e.source().id()) && highlightIds.has(e.target().id())) {
            highlightEdgeIds.add(e.id());
          }
        });
      } else {
        for (let i = 0; i < upstreamPath.length; i++) {
          highlightIds.add(upstreamPath[i].id);
          if (i > 0) {
            highlightEdgeIds.add(`LNK-${upstreamPath[i - 1].id}-${upstreamPath[i].id}`);
          }
        }
        selectedNode.outgoers('node').forEach((n) => {
          highlightIds.add(n.id());
        });
        selectedNode.outgoers('edge').forEach((e) => {
          highlightEdgeIds.add(e.id());
        });
      }

      cy.nodes().forEach((n) => {
        if (highlightIds.has(n.id())) {
          n.removeClass('dimmed').addClass('in-path');
        } else {
          n.addClass('dimmed');
        }
      });

      cy.edges().forEach((e) => {
        if (highlightEdgeIds.has(e.id())) {
          e.removeClass('dimmed').addClass('in-path');
        } else {
          e.addClass('dimmed');
        }
      });
    });
  }

  private buildStylesheet(theme: 'dark' | 'light'): StylesheetStyle[] {
    const isLight = theme === 'light';
    const labelColor = isLight ? '#1e293b' : '#dce4ee';
    const labelBg = isLight ? '#f4f8fa' : '#0e1418';
    const edgeLabelColor = isLight ? '#334155' : '#94a3b8';
    const selectedBorder = isLight ? '#006874' : '#ffffff';

    return [
      {
        selector: 'node',
        style: {
          label: 'data(label)',
          'font-family': 'JetBrains Mono, Consolas, monospace',
          'font-size': 9,
          'min-zoomed-font-size': 6,
          'font-weight': 600,
          color: labelColor,
          'text-valign': 'bottom',
          'text-halign': 'center',
          'text-margin-y': 5,
          'text-background-color': labelBg,
          'text-background-opacity': 0.88,
          'text-background-padding': '2px',
          'text-background-shape': 'roundrectangle',
          'background-image': 'data(icon)',
          'background-fit': 'contain',
          'background-width': '62%',
          'background-height': '62%',
          'border-width': 2,
          'transition-property': 'opacity, border-width, border-color, background-color',
          'transition-duration': 180,
        },
      },
      {
        selector: 'node[role = "proxy-master"]',
        style: {
          shape: 'hexagon',
          width: 56,
          height: 56,
          'background-color': '#083344',
          'border-color': '#22d3ee',
          'border-width': 3,
          'font-size': 11,
          color: isLight ? '#083344' : '#ecfeff',
        },
      },
      {
        selector: 'node[role = "proxy-repeater"]',
        style: {
          shape: 'round-rectangle',
          width: 40,
          height: 40,
          'background-color': '#1e1b4b',
          'border-color': '#818cf8',
          'border-width': 2.5,
          'font-size': 9.5,
        },
      },
      {
        selector: 'node[role = "gin"]',
        style: {
          shape: 'pentagon',
          width: 34,
          height: 34,
          'background-color': '#064e3b',
          'border-color': '#10b981',
          'border-width': 2,
        },
      },
      {
        selector: 'node[role = "cpe"]',
        style: {
          shape: 'round-rectangle',
          width: 30,
          height: 30,
          'background-color': '#0c4a6e',
          'border-color': '#38bdf8',
          'border-width': 1.8,
        },
      },
      {
        selector: 'node[role = "smart-meter"]',
        style: {
          shape: 'ellipse',
          width: 24,
          height: 24,
          'background-color': '#0f2942',
          'border-color': '#38bdf8',
          'border-width': 1.6,
          'font-size': 8.5,
        },
      },
      {
        selector: 'node[collapsed = "yes"]',
        style: {
          'border-style': 'double',
          'border-width': 4,
          'border-color': '#f59e0b',
        },
      },
      {
        selector: 'node[status = "degraded"]',
        style: {
          'border-color': '#f59e0b',
          'background-color': '#422006',
          'border-width': 2.8,
        },
      },
      {
        selector: 'node[status = "offline"]',
        style: {
          'border-color': '#f43f5e',
          'border-style': 'dashed',
          'background-color': '#4c0519',
          'border-width': 2.8,
          color: isLight ? '#be123c' : '#fda4af',
        },
      },
      {
        selector: 'edge',
        style: {
          'curve-style': 'straight',
          'target-arrow-shape': 'triangle',
          'target-arrow-fill': 'filled',
          'arrow-scale': 0.72,
          width: 2,
          'line-color': '#38bdf8',
          'target-arrow-color': '#38bdf8',
          opacity: 0.78,
          label: 'data(edgeLabel)',
          'font-family': 'JetBrains Mono, Consolas, monospace',
          'font-size': 8,
          'min-zoomed-font-size': 7,
          color: edgeLabelColor,
          'text-background-color': labelBg,
          'text-background-opacity': 0.88,
          'text-background-padding': '2px',
          'text-background-shape': 'roundrectangle',
          'text-rotation': 'autorotate',
          'transition-property': 'opacity, width, line-color',
          'transition-duration': 180,
        },
      },
      {
        selector: 'edge[quality = "excellent"]',
        style: {
          'line-color': '#10b981',
          'target-arrow-color': '#10b981',
          width: 2.6,
        },
      },
      {
        selector: 'edge[quality = "good"]',
        style: {
          'line-color': '#0284c7',
          'target-arrow-color': '#0284c7',
          width: 2,
        },
      },
      {
        selector: 'edge[quality = "degraded"]',
        style: {
          'line-color': '#f59e0b',
          'target-arrow-color': '#f59e0b',
          'line-style': 'dashed',
          width: 2,
        },
      },
      {
        selector: 'edge[quality = "down"]',
        style: {
          'line-color': '#f43f5e',
          'target-arrow-color': '#f43f5e',
          'line-style': 'dotted',
          width: 1.8,
        },
      },
      {
        selector: '.dimmed',
        style: {
          opacity: 0.22,
        },
      },
      {
        selector: 'node.filter-match',
        style: {
          'border-color': '#eab308',
          'border-width': 3.5,
          opacity: 1,
        },
      },
      {
        selector: 'edge.in-path',
        style: {
          width: 3.4,
          opacity: 1,
          'z-index': 15,
        },
      },
      {
        selector: 'node.in-path',
        style: {
          opacity: 1,
          'z-index': 15,
        },
      },
      {
        selector: 'node.selected-node',
        style: {
          'border-color': selectedBorder,
          'border-width': 4,
          'overlay-color': '#06b6d4',
          'overlay-opacity': 0.22,
          'overlay-padding': 8,
          'z-index': 25,
          opacity: 1,
        },
      },
    ];
  }
}

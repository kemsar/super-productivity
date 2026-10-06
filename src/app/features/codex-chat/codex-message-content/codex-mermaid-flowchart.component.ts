import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

interface FlowNode {
  id: string;
  label: string;
  shape: 'box' | 'round' | 'diamond';
  x: number;
  y: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  labelX: number;
  labelY: number;
}

export interface FlowDiagram {
  direction: 'TD' | 'LR';
  nodes: FlowNode[];
  edges: FlowEdge[];
  width: number;
  height: number;
}

const NODE_WIDTH = 180;
const NODE_HEIGHT = 58;
const GAP = 48;
const PADDING = 28;
const HALF_NODE_WIDTH = NODE_WIDTH / 2;
const HALF_NODE_HEIGHT = NODE_HEIGHT / 2;
const positionedLength = (count: number, step: number): number => count * step;
const coordinateFor = (index: number, step: number): number => {
  const offset = index * step;
  return PADDING + offset;
};

const parseNode = (source: string): Pick<FlowNode, 'id' | 'label' | 'shape'> | null => {
  const value = source.trim().replace(/;$/, '');
  const match = /^([A-Za-z0-9_-]+)(?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?$/.exec(value);
  if (!match) return null;
  const rawLabel = match[2] ?? match[3] ?? match[4] ?? match[1];
  return {
    id: match[1],
    label: rawLabel.replace(/^['"]|['"]$/g, '').slice(0, 80),
    shape: match[4] !== undefined ? 'diamond' : match[3] !== undefined ? 'round' : 'box',
  };
};

export const parseMermaidFlowchart = (source: string): FlowDiagram | null => {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('%%'));
  const header = /^(?:flowchart|graph)\s+(TD|TB|LR)$/i.exec(lines.shift() ?? '');
  if (!header) return null;
  const direction: 'TD' | 'LR' = header[1].toUpperCase() === 'LR' ? 'LR' : 'TD';
  const nodeMap = new Map<string, Pick<FlowNode, 'id' | 'label' | 'shape'>>();
  const rawEdges: Array<{
    from: string;
    to: string;
    label: string;
    dashed: boolean;
  }> = [];
  const storeNode = (node: Pick<FlowNode, 'id' | 'label' | 'shape'>): void => {
    const existing = nodeMap.get(node.id);
    if (!existing || existing.label === existing.id) {
      nodeMap.set(node.id, node);
    }
  };

  for (const line of lines) {
    const normalized = line.replace(/--\s+([^|>-][^>]*)\s+-->/, '-->|$1|');
    const edge = /^(.*?)\s*(-->|---|-.->|==>)\s*(?:\|([^|]*)\|\s*)?(.*?)\s*;?$/.exec(
      normalized,
    );
    if (edge) {
      const from = parseNode(edge[1]);
      const to = parseNode(edge[4]);
      if (!from || !to) return null;
      storeNode(from);
      storeNode(to);
      rawEdges.push({
        from: from.id,
        to: to.id,
        label: (edge[3] ?? '').trim().slice(0, 40),
        dashed: edge[2] === '-.->',
      });
    } else {
      const node = parseNode(line);
      if (!node) return null;
      storeNode(node);
    }
  }
  if (nodeMap.size === 0 || nodeMap.size > 30) return null;

  const horizontalStep = NODE_WIDTH + GAP;
  const verticalStep = NODE_HEIGHT + GAP;
  const diagramPadding = PADDING * 2;
  const horizontalContent = positionedLength(nodeMap.size, horizontalStep);
  const verticalContent = positionedLength(nodeMap.size, verticalStep);
  const positionedNodes = [...nodeMap.values()].map(
    (node, index): FlowNode => ({
      ...node,
      x: direction === 'LR' ? coordinateFor(index, horizontalStep) : PADDING,
      y: direction === 'TD' ? coordinateFor(index, verticalStep) : PADDING,
    }),
  );
  const positionedById = new Map(positionedNodes.map((node) => [node.id, node]));
  const edges = rawEdges.map((edge): FlowEdge => {
    const from = positionedById.get(edge.from)!;
    const to = positionedById.get(edge.to)!;
    const x1 = direction === 'LR' ? from.x + NODE_WIDTH : from.x + HALF_NODE_WIDTH;
    const y1 = direction === 'LR' ? from.y + HALF_NODE_HEIGHT : from.y + NODE_HEIGHT;
    const x2 = direction === 'LR' ? to.x : to.x + HALF_NODE_WIDTH;
    const y2 = direction === 'LR' ? to.y + HALF_NODE_HEIGHT : to.y;
    const labelX = (x1 + x2) / 2;
    const labelY = (y1 + y2) / 2;
    return {
      ...edge,
      x1,
      y1,
      x2,
      y2,
      labelX,
      labelY: labelY - 6,
    };
  });
  return {
    direction,
    nodes: positionedNodes,
    edges,
    width:
      direction === 'LR'
        ? diagramPadding + horizontalContent - GAP
        : diagramPadding + NODE_WIDTH,
    height:
      direction === 'TD'
        ? diagramPadding + verticalContent - GAP
        : diagramPadding + NODE_HEIGHT,
  };
};

@Component({
  selector: 'codex-mermaid-flowchart',
  templateUrl: './codex-mermaid-flowchart.component.html',
  styleUrl: './codex-mermaid-flowchart.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CodexMermaidFlowchartComponent {
  readonly source = input.required<string>();
  readonly diagram = computed(() => parseMermaidFlowchart(this.source()));
}

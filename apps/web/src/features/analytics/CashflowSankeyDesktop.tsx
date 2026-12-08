import {
  formatMoney,
  toCents,
  type CashflowAnalyticsResponse,
  type Currency,
  type SankeyNode,
  type SankeyNodeKind,
} from '@clairflux/shared';
import { memo, useMemo, type ReactElement } from 'react';

export interface CashflowSankeyDesktopProps {
  readonly cashflow: CashflowAnalyticsResponse;
}

interface PositionedNode {
  readonly node: SankeyNode;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly valueCents: number;
}

interface PositionedRibbon {
  readonly key: string;
  readonly path: string;
  readonly color: string;
  readonly label: string;
}

const COLUMN_BY_KIND: Readonly<Record<SankeyNodeKind, number>> = {
  income: 0,
  pool: 1,
  budget_group: 2,
  savings: 2,
  category: 3,
};

const COLOR_BY_KIND: Readonly<Record<SankeyNodeKind, string>> = {
  income: '#0f5c4d',
  pool: '#1f4e5f',
  budget_group: '#b45309',
  category: '#475569',
  savings: '#15803d',
};

const SVG_WIDTH = 1120;
const SVG_HEIGHT = 500;
const NODE_WIDTH = 18;
const COLUMN_X = [20, 360, 720, 1082] as const;

function buildSankeyGeometry(cashflow: CashflowAnalyticsResponse): {
  readonly nodes: readonly PositionedNode[];
  readonly ribbons: readonly PositionedRibbon[];
} {
  const nodeById = new Map(cashflow.sankey_nodes.map((node) => [node.id, node]));
  const incomingTotals = new Map<string, number>();
  const outgoingTotals = new Map<string, number>();

  for (const link of cashflow.sankey_links) {
    outgoingTotals.set(link.source, (outgoingTotals.get(link.source) ?? 0) + link.value_cents);
    incomingTotals.set(link.target, (incomingTotals.get(link.target) ?? 0) + link.value_cents);
  }

  const columns: SankeyNode[][] = [[], [], [], []];
  for (const node of cashflow.sankey_nodes) {
    const colIdx = COLUMN_BY_KIND[node.kind];
    columns[colIdx]?.push(node);
  }

  const positionedById = new Map<string, PositionedNode>();
  const topPad = 28;
  const usableHeight = SVG_HEIGHT - topPad * 2;
  const gap = 14;

  for (let colIdx = 0; colIdx < columns.length; colIdx += 1) {
    const colNodes = columns[colIdx] ?? [];
    if (colNodes.length === 0) continue;

    const values = colNodes.map((n) =>
      Math.max(incomingTotals.get(n.id) ?? 0, outgoingTotals.get(n.id) ?? 0, 1),
    );
    const totalVal = values.reduce((sum, v) => sum + v, 0);
    const availableHeight = Math.max(40, usableHeight - gap * Math.max(0, colNodes.length - 1));
    const scale = totalVal > 0 ? availableHeight / totalVal : 1;

    let currentY = topPad;
    const x = COLUMN_X[colIdx] ?? 16;
    for (let i = 0; i < colNodes.length; i += 1) {
      const node = colNodes[i];
      if (!node) continue;
      const val = values[i] ?? 1;
      const rawH = Math.max(18, Math.round(val * scale));
      const placed: PositionedNode = { node, x, y: currentY, height: rawH, valueCents: val };
      positionedById.set(node.id, placed);
      currentY += rawH + gap;
    }
  }

  const outOffset = new Map<string, number>();
  const inOffset = new Map<string, number>();
  const ribbons: PositionedRibbon[] = [];

  for (let idx = 0; idx < cashflow.sankey_links.length; idx += 1) {
    const link = cashflow.sankey_links[idx];
    if (!link) continue;
    const src = positionedById.get(link.source);
    const dst = positionedById.get(link.target);
    if (!src || !dst) continue;

    const srcTotal = Math.max(1, outgoingTotals.get(src.node.id) ?? src.valueCents);
    const dstTotal = Math.max(1, incomingTotals.get(dst.node.id) ?? dst.valueCents);
    const hSrc = Math.max(2, (link.value_cents / srcTotal) * src.height);
    const hDst = Math.max(2, (link.value_cents / dstTotal) * dst.height);

    const y1 = src.y + (outOffset.get(src.node.id) ?? 0);
    const y2 = dst.y + (inOffset.get(dst.node.id) ?? 0);
    outOffset.set(src.node.id, (outOffset.get(src.node.id) ?? 0) + hSrc);
    inOffset.set(dst.node.id, (inOffset.get(dst.node.id) ?? 0) + hDst);

    const x1 = src.x + NODE_WIDTH;
    const x2 = dst.x;
    const cx = Math.round((x1 + x2) / 2);
    const path = [
      `M ${x1},${y1.toFixed(1)}`,
      `C ${cx},${y1.toFixed(1)} ${cx},${y2.toFixed(1)} ${x2},${y2.toFixed(1)}`,
      `L ${x2},${(y2 + hDst).toFixed(1)}`,
      `C ${cx},${(y2 + hDst).toFixed(1)} ${cx},${(y1 + hSrc).toFixed(1)} ${x1},${(y1 + hSrc).toFixed(1)}`,
      'Z',
    ].join(' ');

    const srcLabel = nodeById.get(link.source)?.label ?? link.source;
    const dstLabel = nodeById.get(link.target)?.label ?? link.target;
    ribbons.push({
      key: `${link.source}->${link.target}-${idx}`,
      path,
      color: COLOR_BY_KIND[dst.node.kind],
      label: `${srcLabel} → ${dstLabel} : ${formatMoney(toCents(link.value_cents), cashflow.display_currency)}`,
    });
  }

  return { nodes: [...positionedById.values()], ribbons };
}

function formatNodeNameMap(nodes: readonly SankeyNode[]): ReadonlyMap<string, string> {
  return new Map(nodes.map((node) => [node.id, node.label]));
}

export const CashflowSankeyDesktop = memo(function CashflowSankeyDesktop({
  cashflow,
}: CashflowSankeyDesktopProps): ReactElement {
  const currency: Currency = cashflow.display_currency;
  const geometry = useMemo(() => buildSankeyGeometry(cashflow), [cashflow]);
  const nodeNameMap = useMemo(
    () => formatNodeNameMap(cashflow.sankey_nodes),
    [cashflow.sankey_nodes],
  );

  if (cashflow.sankey_links.length === 0) {
    return (
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
        Aucun flux disponible sur cette période pour le diagramme Sankey.
      </p>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ overflowX: 'auto' }}>
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          role="img"
          aria-label="Diagramme Sankey des flux de trésorerie"
          style={{ inlineSize: '100%', minInlineSize: '780px', blockSize: 'auto', display: 'block' }}
        >
          {geometry.ribbons.map((ribbon) => (
            <path key={ribbon.key} d={ribbon.path} fill={ribbon.color} fillOpacity={0.28}>
              <title>{ribbon.label}</title>
            </path>
          ))}
          {geometry.nodes.map((item) => {
            const isLeftColumn = COLUMN_BY_KIND[item.node.kind] === 0;
            const textX = isLeftColumn ? item.x + NODE_WIDTH + 8 : item.x - 8;
            const textAnchor = isLeftColumn ? 'start' : 'end';
            const fill = COLOR_BY_KIND[item.node.kind];
            return (
              <g key={item.node.id}>
                <rect
                  x={item.x}
                  y={item.y}
                  width={NODE_WIDTH}
                  height={item.height}
                  rx={4}
                  fill={fill}
                >
                  <title>{`${item.node.label} : ${formatMoney(toCents(item.valueCents), currency)}`}</title>
                </rect>
                <text
                  x={textX}
                  y={item.y + item.height / 2 + 4.5}
                  textAnchor={textAnchor}
                  fill="#14171a"
                  fontSize="13"
                  fontWeight="600"
                >
                  {item.node.label} · {formatMoney(toCents(item.valueCents), currency)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <details className="cf-cat-group-details" style={{ borderBlockEnd: 0 }}>
        <summary className="cf-cat-group-summary" style={{ paddingInline: 0 }}>
          <span>Équivalent tabulaire des flux Sankey</span>
          <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            {cashflow.sankey_links.length} flux
          </span>
        </summary>
        <div style={{ overflowX: 'auto' }}>
          <table className="cf-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Destination</th>
                <th style={{ textAlign: 'end' }}>Montant</th>
              </tr>
            </thead>
            <tbody>
              {cashflow.sankey_links.map((link, idx) => (
                <tr key={`${link.source}-${link.target}-${idx}`}>
                  <td>{nodeNameMap.get(link.source) ?? link.source}</td>
                  <td>{nodeNameMap.get(link.target) ?? link.target}</td>
                  <td className="tabular-amount" style={{ textAlign: 'end', fontWeight: 600 }}>
                    {formatMoney(toCents(link.value_cents), currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
});

export default CashflowSankeyDesktop;

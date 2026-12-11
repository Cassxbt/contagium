// The network a scenario ran on, drawn from the engine's own rows. A circle's area is the system's
// equity; the filled area is the share of it lost; the thin ring marks the direct share. Italy, as
// the source of the shock, is a separate mark. Every drawn line is a row the engine returned.

import type { Snapshot } from "./useContagium";
import { bn, percent } from "./model";

export type View = "direct" | "propagated";
export type Scope = "focused" | "full";

const WIDTH = 680;
const HEIGHT = 470;
const R_MAX = 40;
const R_MIN = 7;

// Fixed regional positions, Americas left, Europe centre, Asia-Pacific right: the layout never
// moves, so a change on screen is a change in the data.
const PLACES: Record<string, [number, number]> = {
  CA: [118, 120], US: [110, 255], MX: [150, 360], BR: [175, 430], CL: [95, 425], PA: [140, 470],
  IE: [250, 115], GB: [318, 135], NL: [395, 92], BE: [392, 168], DE: [492, 172], DK: [455, 85],
  SE: [480, 50], FI: [550, 50], FR: [345, 250], CH: [425, 262], AT: [495, 250], ES: [270, 335],
  PT: [200, 330], IT: [430, 365], GR: [540, 400], TR: [570, 335],
  IN: [585, 430], JP: [640, 120], KR: [612, 190], TW: [618, 285], AU: [600, 430],
};

function place(code: string, index: number): [number, number] {
  return PLACES[code] ?? [60 + (index % 9) * 70, HEIGHT - 12];
}

/** A curve from a to b that bends to its right, so the two directions of a pair never overlap. */
function arc([x1, y1]: [number, number], [x2, y2]: [number, number], r1: number, r2: number, bend = 0.12) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / length, dy / length];
  const [sx, sy] = [x1 + ux * (r1 + 3), y1 + uy * (r1 + 3)];
  const [ex, ey] = [x2 - ux * (r2 + 5), y2 - uy * (r2 + 5)];
  const [cx, cy] = [(sx + ex) / 2 - uy * length * bend, (sy + ey) / 2 + ux * length * bend];
  return {
    d: `M${sx},${sy} Q${cx},${cy} ${ex},${ey}`,
    mid: [(sx + 2 * cx + ex) / 4, (sy + 2 * cy + ey) / 4] as [number, number],
    // the side the curve bends toward, for a label that sits beside the line instead of on it
    side: [-uy, ux] as [number, number],
  };
}

interface Props {
  snapshot: Snapshot;
  view: View;
  scope: Scope;
}

export function NetworkFigure({ snapshot, view, scope }: Props) {
  const { network, scenario, route, names } = snapshot;
  const results = new Map(scenario.systems.map((s) => [s.code, s]));
  const equity = network.systems.map((s) => s.equity_usd_m);
  const largest = Math.max(...equity);
  const radius = (usd: number) => Math.max(R_MIN, R_MAX * Math.sqrt(usd / largest));
  const clamped = network.systems.some((s) => R_MAX * Math.sqrt(s.equity_usd_m / largest) < R_MIN);
  const nodes = new Map(
    network.systems.map((s, i) => [s.code, { ...s, at: place(s.code, i), r: radius(s.equity_usd_m) }]),
  );
  const origin = nodes.get(network.epicenter);
  const originAt = origin?.at ?? place(network.epicenter, 0);
  const severed = new Set(scenario.severed.map(([a, b]) => `${a}>${b}`));
  const largestLink = Math.max(...network.links.map((l) => l.usd_m), 1);

  // The route as loss flows along it: from the shock origin back to the target.
  const legs = route
    ? route.chain
        .slice(0, -1)
        .map((creditor, i) => ({ creditor, debtor: route.chain[i + 1], seed: i === route.chain.length - 2 }))
        .reverse()
    : [];
  const shown = new Set(route?.chain ?? []);

  return (
    <figure className="network" aria-label="The banking network this scenario ran on">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-labelledby="network-caption">
        <defs>
          <marker id="flow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" className="flow-head" />
          </marker>
        </defs>

        {scope === "full" &&
          network.links.map((link) => {
            const a = nodes.get(link.creditor)!;
            const b = nodes.get(link.debtor)!;
            const { d } = arc(a.at, b.at, a.r, b.r);
            const cut = severed.has(`${link.creditor}>${link.debtor}`);
            return (
              <path
                key={`${link.creditor}>${link.debtor}`}
                d={d}
                className={cut ? "link link-cut" : "link"}
                strokeWidth={0.4 + 2.6 * Math.sqrt(link.usd_m / largestLink)}
              />
            );
          })}

        {legs.map(({ creditor, debtor, seed }) => {
          const from = seed ? (origin ?? { at: originAt, r: 8 }) : nodes.get(debtor)!;
          const to = nodes.get(creditor)!;
          const { d, mid, side } = arc(from.at, to.at, from.r, to.r, 0.08);
          const anchor = side[0] > 0.3 ? "start" : side[0] < -0.3 ? "end" : "middle";
          const cut = !seed && severed.has(`${creditor}>${debtor}`);
          const amount = seed
            ? nodes.get(creditor)?.seed_usd_m
            : network.links.find((l) => l.creditor === creditor && l.debtor === debtor)?.usd_m;
          return (
            <g key={`${creditor}>${debtor}`} className={cut ? "leg leg-cut" : seed ? "leg leg-seed" : "leg"}>
              <path d={d} markerEnd={cut ? undefined : "url(#flow)"} />
              <text x={mid[0] + side[0] * 14} y={mid[1] + side[1] * 14 - 3} textAnchor={anchor} className="leg-label">
                <tspan>{`${creditor} on ${debtor}${cut ? " · removed" : ""}`}</tspan>
                <tspan x={mid[0] + side[0] * 14} dy={13}>
                  {`${amount == null ? "—" : bn(amount)} · ${seed ? "all claims" : "interbank"}`}
                </tspan>
              </text>
            </g>
          );
        })}

        {!origin && (
          <g className="origin" transform={`translate(${originAt[0]},${originAt[1]})`}>
            <rect x={-8} y={-8} width={16} height={16} transform="rotate(45)" />
            <text x={0} y={26} textAnchor="middle">{`${network.epicenter} · shock origin`}</text>
            <title>{`${names[network.epicenter] ?? network.epicenter}: the source of the hypothetical haircut, not a modelled banking system`}</title>
          </g>
        )}

        {[...nodes.values()].map((node) => {
          const result = results.get(node.code);
          const direct = result?.first_round ?? 0;
          const lost = view === "direct" ? direct : (result?.reverberating ?? 0);
          const focus = node.code === snapshot.target;
          const dim = scope === "focused" && shown.size > 0 && !shown.has(node.code);
          const [x, y] = node.at;
          return (
            <g key={node.code} className={`node${focus ? " node-focus" : ""}${dim ? " node-dim" : ""}`} transform={`translate(${x},${y})`}>
              <circle r={node.r} className="node-body" />
              {lost > 0 && <circle r={node.r * Math.sqrt(lost)} className="node-loss" />}
              {view === "propagated" && direct > 0 && <circle r={node.r * Math.sqrt(direct)} className="node-direct" />}
              <text x={node.r + 4} y={4} className="node-code">{node.code}</text>
              {focus && result && (
                <text x={0} y={-node.r - 9} textAnchor="middle" className="node-figure">
                  {view === "direct" ? percent(direct) : `${percent(direct)} → ${percent(result.reverberating)}`}
                </text>
              )}
              <title>
                {`${node.name}: equity ${bn(node.equity_usd_m)}; loses ${percent(direct)} directly` +
                  (result ? `, ${percent(result.reverberating)} after propagation` : "")}
              </title>
            </g>
          );
        })}
      </svg>
      <figcaption id="network-caption" className="network-caption">
        {scope === "focused"
          ? `Focused view: the strongest route into ${snapshot.target ?? "—"}. The calculation uses all ${network.links.length} links.`
          : `All ${network.links.length} interbank links among the ${network.systems.length} modelled systems, each curving to its right from creditor to debtor.`}{" "}
        Circle area is equity{clamped ? " (the smallest are enlarged to stay visible)" : ""}; the filled area is the share lost
        {view === "propagated" ? "; the thin ring marks the direct share." : "."}
      </figcaption>
    </figure>
  );
}

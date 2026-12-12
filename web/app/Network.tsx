// The network a scenario ran on, drawn from the engine's own rows. A circle's area is the system's
// equity; the filled area is the share of it lost; the thin ring marks the direct share. Italy, as
// the source of the shock, is a separate mark. Every drawn line is a row the engine returned.

import { useId } from "react";

import type { Snapshot } from "./snapshot";
import { type Chain, type Pair, type Scenario, bn, share } from "./model";

export type View = "direct" | "single" | "propagated";
export type Scope = "focused" | "full" | "nodes" | "gaps";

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

export function place(code: string, index: number): [number, number] {
  return PLACES[code] ?? [60 + (index % 9) * 70, HEIGHT - 12];
}

/** A curve from a to b that bends to its right, so the two directions of a pair never overlap. */
export function arc([x1, y1]: [number, number], [x2, y2]: [number, number], r1: number, r2: number, bend = 0.12) {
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
  /** The answer to draw, when not the snapshot's own: a chapter can show the cut before the reader makes it. */
  scenario?: Scenario;
  /** Clicking a drawn link asks for it to be removed or restored. */
  onLink?: (link: Pair) => void;
  /** The route to draw; by default the strongest route before any link was removed. */
  route?: Chain | null;
}

const shareOf = (view: View, result: { first_round: number; single_pass: number; reverberating: number } | undefined) =>
  !result ? 0 : view === "direct" ? result.first_round : view === "single" ? result.single_pass : result.reverberating;

export function NetworkFigure({ snapshot, view, scope, scenario = snapshot.scenario, onLink, route = snapshot.route }: Props) {
  const { network, names } = snapshot;
  const id = useId();
  const flow = `${id}flow`;
  const caption = `${id}caption`;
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

  // The route as loss flows along it: from the shock origin back to the target. A removed link
  // that is not on it is drawn too, dashed, so the figure always shows what was cut.
  const onRoute =
    route && (scope === "focused" || scope === "full")
      ? route.chain
          .slice(0, -1)
          .map((creditor, i) => ({ creditor, debtor: route.chain[i + 1], seed: i === route.chain.length - 2 }))
          .reverse()
      : [];
  const removed =
    scope === "focused"
      ? scenario.severed
          .filter(([a, b]) => !onRoute.some((leg) => !leg.seed && leg.creditor === a && leg.debtor === b))
          .map(([creditor, debtor]) => ({ creditor, debtor, seed: false }))
      : [];
  const legs = [...onRoute, ...removed];
  const shown = new Set([...(route?.chain ?? []), ...removed.flatMap((leg) => [leg.creditor, leg.debtor])]);

  return (
    <figure className="network" aria-label="The banking network this scenario ran on">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-labelledby={caption}>
        <defs>
          <marker id={flow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" className="flow-head" />
          </marker>
        </defs>

        {scope === "full" &&
          network.links.map((link) => {
            const a = nodes.get(link.creditor)!;
            const b = nodes.get(link.debtor)!;
            const { d } = arc(a.at, b.at, a.r, b.r);
            const cut = severed.has(`${link.creditor}>${link.debtor}`);
            const name = `${names[link.creditor] ?? link.creditor} banks' claims on ${names[link.debtor] ?? link.debtor} banks: ${bn(link.usd_m)}`;
            return (
              <path
                key={`${link.creditor}>${link.debtor}`}
                d={d}
                className={`${cut ? "link link-cut" : "link"}${onLink ? " link-active" : ""}`}
                strokeWidth={0.4 + 2.6 * Math.sqrt(link.usd_m / largestLink)}
                onClick={onLink ? () => onLink([link.creditor, link.debtor]) : undefined}
              >
                <title>{onLink ? `${name}. Click to ${cut ? "restore" : "remove"} it.` : name}</title>
              </path>
            );
          })}

        {scope === "gaps" &&
          network.unpublished_links.map(([creditor, debtor]) => {
            const a = nodes.get(creditor);
            const b = nodes.get(debtor);
            if (!a || !b) return null;
            return (
              <path key={`${creditor}>${debtor}`} d={arc(a.at, b.at, a.r, b.r).d} className="link link-unknown">
                <title>{`${names[creditor] ?? creditor} on ${names[debtor] ?? debtor}: not published, so the model leaves this link out`}</title>
              </path>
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
              <path d={d} markerEnd={cut ? undefined : `url(#${flow})`} />
              {onLink && !seed && (
                <path d={d} className="leg-hit" onClick={() => onLink([creditor, debtor])}>
                  <title>{`Click to ${cut ? "restore" : "remove"} ${creditor}'s claims on ${debtor}.`}</title>
                </path>
              )}
              <text x={mid[0] + side[0] * 14} y={mid[1] + side[1] * 14 - 3} textAnchor={anchor} className="leg-label">
                <tspan>{`${creditor} on ${debtor}${cut ? " · removed" : ""}`}</tspan>
                <tspan x={mid[0] + side[0] * 14} dy={13}>
                  {`${amount == null ? "—" : bn(amount)} · ${seed ? (network.epicenter_fails ? "claims other than on its banks" : "all claims") : "interbank"}`}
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
          const lost = shareOf(view, result);
          const focus = node.code === snapshot.target;
          const dim = scope === "focused" && shown.size > 0 && !shown.has(node.code);
          const [x, y] = node.at;
          return (
            <g key={node.code} className={`node${focus ? " node-focus" : ""}${dim ? " node-dim" : ""}`} transform={`translate(${x},${y})`}>
              <circle r={node.r} className="node-body" />
              {lost > 0 && <circle r={node.r * Math.sqrt(lost)} className="node-loss" />}
              {view !== "direct" && direct > 0 && <circle r={node.r * Math.sqrt(direct)} className="node-direct" />}
              <text x={node.r + 4} y={4} className="node-code">{node.code}</text>
              {focus && result && (
                <text x={0} y={-node.r - 9} textAnchor="middle" className="node-figure">
                  {view === "direct" ? share(direct) : `${share(direct)} → ${share(lost)}`}
                </text>
              )}
              <title>
                {`${node.name}: capital ${bn(node.equity_usd_m)}; loses ${share(direct)} directly` +
                  (result ? `, ${share(result.single_pass)} after one pass, ${share(result.reverberating)} once losses keep circulating` : "")}
              </title>
            </g>
          );
        })}
      </svg>
      <figcaption id={caption} className="network-caption">
        {
          {
            focused: `Focused view: ${route ? `the strongest route into ${snapshot.target ?? "—"}` : "no route to draw"}${removed.length || scenario.severed.length ? ", and the links removed (dashed)" : ""}. The calculation uses all ${network.links.length - scenario.severed.length} links${scenario.severed.length ? " that remain" : ""}.`,
            full: `All ${network.links.length} interbank links among the ${network.systems.length} modelled systems, each curving to its right from creditor to debtor.`,
            nodes: `The ${network.systems.length} modelled systems; the calculation runs over ${network.links.length} interbank links between them.`,
            gaps: `Dashed: the ${network.unpublished_links.length} links between modelled systems that no one published. The model leaves them out, as if zero, which tends to understate losses.`,
          }[scope]
        }{" "}
        Circle area is equity{clamped ? " (the smallest are enlarged to stay visible)" : ""}; the filled area is the share lost
        {view !== "direct" ? "; the thin ring marks the direct share." : "."}
      </figcaption>
    </figure>
  );
}

// Every system's loss in one table: the network drawn as numbers, so nothing depends on reading a
// picture. Excluded holders stay in it, hatched, with whatever the engine could still say.

import { bn, percent, points, secondhand, share } from "../model";
import type { Snapshot } from "../snapshot";

export function Ledger({ snapshot, onTarget }: { snapshot: Snapshot; onTarget: (code: string) => void }) {
  const { scenario, network, names, target } = snapshot;
  const equity = new Map(network.systems.map((s) => [s.code, s.equity_usd_m]));
  const rows = [...scenario.systems]
    .filter((s) => s.code !== scenario.epicenter)
    .sort((a, b) => secondhand(b) - secondhand(a) || b.reverberating - a.reverberating);
  return (
    <table className="ledger">
      <caption>{`Loss as a share of each system's equity · ${scenario.quarter}`}</caption>
      <thead>
        <tr>
          <th scope="col">System</th>
          <th scope="col">Direct</th>
          <th scope="col">Single pass</th>
          <th scope="col">Reverberating</th>
          <th scope="col">Secondhand</th>
          <th scope="col">Equity</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.code} aria-current={row.code === target ? "true" : undefined}>
            <th scope="row">
              <button type="button" className="ledger-name" onClick={() => onTarget(row.code)} title="Trace routes into this system">
                <span className="ledger-code">{row.code}</span> {names[row.code] ?? row.code}
              </button>
            </th>
            <td>{percent(row.first_round)}</td>
            <td>{percent(row.single_pass)}</td>
            <td>{percent(row.reverberating)}</td>
            <td>{points(secondhand(row))}</td>
            <td>{equity.has(row.code) ? bn(equity.get(row.code)!) : "—"}</td>
          </tr>
        ))}
        {scenario.coverage.excluded_holders.map((holder) => (
          <tr key={holder.code} className="ledger-excluded">
            <th scope="row">
              <span className="ledger-code">{holder.code}</span> {names[holder.code] ?? holder.code}
            </th>
            <td>{holder.direct_share_not_propagated === null ? "—" : share(holder.direct_share_not_propagated)}</td>
            <td colSpan={4}>
              <code>{holder.refusal}</code>
              {holder.direct_share_not_propagated === null ? " · not modelled" : " · direct share only, not propagated"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Single pass to reverberating on one labelled scale: the model's sensitivity, not a confidence interval. */
export function RangeBar({ snapshot }: { snapshot: Snapshot }) {
  const { scenario } = snapshot;
  const direct = scenario.first_round_loss_usd_m;
  const low = scenario.total_loss_usd_m.single_pass;
  const high = scenario.total_loss_usd_m.reverberating;
  const top = Math.max(high, 1) * 1.08;
  const x = (value: number) => 32 + (value / top) * 536;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
  return (
    <figure className="range-bar">
      <svg viewBox="0 0 600 64" role="img" aria-label={`Total loss ${bn(low)} single pass to ${bn(high)} reverberating; direct ${bn(direct)}`}>
        <line x1={32} x2={568} y1={30} y2={30} className="range-axis" />
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={26} y2={34} className="range-axis" />
            <text x={x(t)} y={52} textAnchor="middle" className="range-tick">
              {bn(t)}
            </text>
          </g>
        ))}
        <rect x={x(low)} y={22} width={Math.max(2, x(high) - x(low))} height={16} className="range-span" />
        <line x1={x(direct)} x2={x(direct)} y1={16} y2={44} className="range-direct" />
        <text x={x(direct)} y={12} textAnchor="middle" className="range-label">
          direct
        </text>
      </svg>
      <figcaption>
        {`Total loss ${bn(low)} (single pass) to ${bn(high)} (reverberating, ${scenario.rounds.reverberating} iterations). ` +
          "Model sensitivity, not a confidence interval."}
      </figcaption>
    </figure>
  );
}

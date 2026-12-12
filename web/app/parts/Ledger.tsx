// Every system's loss in one table: the network drawn as numbers, so nothing depends on reading a
// picture. Excluded holders stay in it, hatched, with whatever the engine could still say.

import { bn, points, reason, secondhand, share } from "../model";

/** A share, marked where the model caps it: a system cannot lose more than all of its capital. */
const cell = (value: number) => (value >= 1 ? "100% (cap)" : share(value));
import type { Snapshot } from "../snapshot";

export function Ledger({ snapshot, onTarget }: { snapshot: Snapshot; onTarget: (code: string) => void }) {
  const { scenario, network, names, target } = snapshot;
  const equity = new Map(network.systems.map((s) => [s.code, s.equity_usd_m]));
  const rows = [...scenario.systems]
    .filter((s) => s.code !== scenario.epicenter)
    .sort((a, b) => secondhand(b) - secondhand(a) || b.reverberating - a.reverberating);
  const fails = scenario.epicenter_fails;
  return (
    <div className="table-scroll" id="ledger">
    <table className="ledger">
      <caption>
        {`Loss as a share of each banking system's capital · ${scenario.quarter}` +
          (fails ? " · with the epicentre's banks failing, claims on those banks count in propagation, not in the first column" : "")}
      </caption>
      <thead>
        <tr>
          <th scope="col">Banks headquartered in</th>
          <th scope="col">{fails ? "From the write-off" : "Direct"}</th>
          <th scope="col">Single pass</th>
          <th scope="col">Reverberating</th>
          <th scope="col">Secondhand</th>
          <th scope="col">Capital</th>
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
            <td>{cell(row.first_round)}</td>
            <td>{cell(row.single_pass)}</td>
            <td>{cell(row.reverberating)}</td>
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
              {`Left out: ${reason(holder.refusal)} `}
              <code>{holder.refusal}</code>
              {(holder.claims_usd_m === null ? "" : ` · ${bn(holder.claims_usd_m)} of claims on the epicentre`) +
                (holder.direct_share_not_propagated === null ? "" : " · direct share only, not propagated")}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

/** Single pass to reverberating on one labelled scale: the model's sensitivity, not a confidence interval. */
export function RangeBar({ snapshot }: { snapshot: Snapshot }) {
  const { scenario } = snapshot;
  const direct = scenario.first_round_loss_usd_m;
  const low = scenario.total_loss_usd_m.single_pass;
  const high = scenario.total_loss_usd_m.reverberating;
  // A round step (1, 2, 2.5 or 5 times a power of ten) and a scale that ends on a tick.
  const rough = (Math.max(high, 1) * 1.05) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((m) => m >= rough)!;
  const top = Math.ceil((Math.max(high, 1) * 1.05) / step) * step;
  const x = (value: number) => 32 + (value / top) * 536;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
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
        {`Total loss ${bn(low)} (one pass) to ${bn(high)} (losses keep circulating, ${scenario.rounds.reverberating} rounds). ` +
          "The range is the model's sensitivity, not a confidence interval."}
      </figcaption>
    </figure>
  );
}

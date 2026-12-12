// The network's stability through time, and its interbank exposures replayed quarter by quarter.
// Both describe the full core network, not a scenario: no losses are drawn while they play, and a
// quarter without published capital is shown as missing, not as zero.

import { useEffect, useId, useMemo, useState } from "react";

import { useEngine } from "../engine";
import { arc, place } from "../Network";

interface Series {
  spectral_radius: Record<string, number>;
  reading: string;
}

const W = 600;
const H = 74;

export function useSeries() {
  const { ask, boot } = useEngine();
  const [series, setSeries] = useState<Series | null>(null);
  useEffect(() => {
    if (boot.state === "ready") ask<Series>("stability", null).then(setSeries, () => {});
  }, [ask, boot.state]);
  return series;
}

export function StabilityLine({
  series,
  quarters,
  selected,
  onSelect,
}: {
  series: Series;
  quarters: string[];
  selected: string;
  onSelect: (quarter: string) => void;
}) {
  const values = series.spectral_radius;
  const top = Math.max(...Object.values(values), 0.01) * 1.15;
  const x = (i: number) => 6 + (i / Math.max(quarters.length - 1, 1)) * (W - 12);
  const y = (value: number) => H - 14 - (value / top) * (H - 26);
  const first = quarters.findIndex((q) => q in values);
  const points = quarters.map((q, i) => (q in values ? `${x(i)},${y(values[q])}` : null)).filter(Boolean);
  const at = quarters.indexOf(selected);
  const hatch = `${useId()}hatch`;
  return (
    <figure className="stability">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Spectral radius of the full core network, by quarter">
        <defs>
          <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" className="hatch-line" />
          </pattern>
        </defs>
        {first > 0 && <rect x={x(0)} y={4} width={x(first) - x(0) - 3} height={H - 18} fill={`url(#${hatch})`} />}
        {first > 0 && (
          <text x={(x(0) + x(first)) / 2} y={H / 2} textAnchor="middle" className="stability-gap">
            no capital published
          </text>
        )}
        <polyline points={points.join(" ")} className="stability-line" />
        {quarters.map((q, i) =>
          q in values ? (
            <rect key={q} x={x(i) - 3.5} y={0} width={7} height={H - 10} className="stability-hit" onClick={() => onSelect(q)}>
              <title>{`${q}: ρ(W) = ${values[q].toFixed(4)}`}</title>
            </rect>
          ) : null,
        )}
        {at >= 0 && selected in values && <circle cx={x(at)} cy={y(values[selected])} r={4} className="stability-mark" />}
        <text x={x(0)} y={H - 1} className="stability-axis">
          {quarters[0]}
        </text>
        <text x={x(quarters.length - 1)} y={H - 1} textAnchor="end" className="stability-axis">
          {quarters.at(-1)}
        </text>
      </svg>
      <figcaption>
        {selected in values
          ? `Full-core network stability ρ(W) in ${selected}: ${values[selected].toFixed(3)}. Click a quarter to run the scenario there.`
          : "Full-core network stability ρ(W) by quarter. Click a quarter to run the scenario there."}
      </figcaption>
    </figure>
  );
}

interface Exposure {
  quarter: string;
  a: string;
  b: string;
  w: number;
}

const STRONG = 0.02;

/** Interbank exposure weights through time, one observed quarter per step, never interpolated. */
export function ExposureHistory({ series, onClose }: { series: Series; onClose: () => void }) {
  const { ask } = useEngine();
  const [rows, setRows] = useState<Exposure[] | null>(null);
  const [index, setIndex] = useState(0);
  // the replay starts only for readers who have not asked for less motion
  const [playing, setPlaying] = useState(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [all, setAll] = useState(false);
  const quarters = useMemo(() => Object.keys(series.spectral_radius), [series]);

  useEffect(() => {
    ask<Exposure[]>("exposures").then(setRows, () => setRows([]));
  }, [ask]);

  useEffect(() => {
    if (!playing || !rows) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % quarters.length), 450);
    return () => clearInterval(timer);
  }, [playing, rows, quarters.length]);

  const quarter = quarters[index];
  const links = rows?.filter((row) => row.quarter === quarter) ?? [];
  // the network is dense; by default only links worth 2% or more of the creditor's capital are drawn
  const edges = all ? links : links.filter((e) => e.w >= STRONG);
  const codes = [...new Set(links.flatMap((e) => [e.a, e.b]))];

  return (
    <section className="history" aria-label="Interbank exposures by quarter">
      <header className="history-head">
        <p className="eyebrow">{`Exposure history · ${quarter}`}</p>
        <p className="history-note">Interbank exposure weights and ρ(W) of the full core network: not scenario losses.</p>
        <div className="history-controls">
          <button type="button" className="quiet" onClick={() => setPlaying(!playing)}>
            {playing ? "Pause" : "Play"}
          </button>
          <button type="button" className="quiet" onClick={() => { setPlaying(false); setIndex((index + quarters.length - 1) % quarters.length); }}>
            ← Quarter
          </button>
          <button type="button" className="quiet" onClick={() => { setPlaying(false); setIndex((index + 1) % quarters.length); }}>
            Quarter →
          </button>
          <button type="button" className="quiet" aria-pressed={all} onClick={() => setAll(!all)}>
            {all ? "Strong links only" : "All links"}
          </button>
          <button type="button" className="quiet" onClick={onClose}>
            Back to the scenario
          </button>
        </div>
      </header>
      {rows ? (
        <svg viewBox="0 0 680 470" role="img" aria-label={`Interbank exposures in ${quarter}`}>
          {edges.map((e) => (
            <path key={`${e.a}>${e.b}`} d={arc(place(e.a, 0), place(e.b, 0), 6, 6).d} className="history-edge" strokeWidth={0.5 + 6 * Math.sqrt(e.w)} />
          ))}
          {codes.map((code, i) => {
            const [cx, cy] = place(code, i);
            return (
              <g key={code} transform={`translate(${cx},${cy})`}>
                <circle r={6} className="node-body" />
                <text x={9} y={4} className="node-code">{code}</text>
              </g>
            );
          })}
          <text x={20} y={455} className="history-rho">{`ρ(W) ${series.spectral_radius[quarter].toFixed(3)} · ${all ? `${links.length} links` : `${edges.length} of ${links.length} links, those of 2% of capital or more`}`}</text>
        </svg>
      ) : (
        <p className="boot">Reading every quarter's exposures…</p>
      )}
    </section>
  );
}

// The instrument: any quarter, epicentre, haircut and cut, the network and the numbers behind it,
// the routes and loops, and a console onto the same graph. The URL is its state.

import { useEffect, useMemo, useRef, useState } from "react";

import { ENGINE } from "../../src/cypher.js";
import { RELATE_VERSION, useEngine } from "../engine";
import { type Pair, opening, percent } from "../model";
import { NetworkFigure, type Scope } from "../Network";
import { BootLog, Legend, receipt, stamp } from "../Opening";
import { Console } from "../parts/Console";
import { Ledger, RangeBar } from "../parts/Ledger";
import { ExposureHistory, StabilityLine, useSeries } from "../parts/Stability";
import { navigate, useLocation } from "../router";
import { type Snapshot, useSnapshot } from "../snapshot";
import { type State, type Tab, type View, parse, serialize } from "../url";

const PRESETS: { label: string; search: string }[] = [
  { label: "Italy 30%", search: "?x=IT&h=0.3" },
  { label: "United States 30%", search: "?x=US&h=0.3" },
  { label: "Italy fails", search: "?x=IT&h=0.3&fail=1" },
  { label: "Italy 30%, UK→France cut", search: "?x=IT&h=0.3&cut=GB>FR" },
  { label: "2008-Q3 (refused)", search: "?q=2008-Q3&x=IT&h=0.3" },
  { label: "Fail Japan (refused)", search: "?x=JP&h=0.3&fail=1" },
];

function useJurisdictions() {
  const { call, boot } = useEngine();
  const [list, setList] = useState<{ code: string; name: string }[]>([]);
  useEffect(() => {
    if (boot.state !== "ready") return;
    const page = (skip: number) =>
      call<{ rows: { code: string; name: string }[] }>(
        "cypher",
        "MATCH (j:Jurisdiction) RETURN j.code AS code, j.name AS name ORDER BY name SKIP $skip LIMIT 200",
        { skip },
        [],
      );
    Promise.all([page(0), page(200)]).then(([a, b]) => setList([...a.rows, ...b.rows]), () => {});
  }, [call, boot.state]);
  return list;
}

export function Instrument() {
  const { boot } = useEngine();
  const search = useLocation().split("?")[1] ?? "";
  const { state, errors } = useMemo(() => parse(search), [search]);
  const { shown, pending, failure, request } = useSnapshot(state.inputs);
  const series = useSeries();
  const jurisdictions = useJurisdictions();
  const [scope, setScope] = useState<Scope>("full");
  const [history, setHistory] = useState(false);
  const [haircut, setHaircut] = useState(state.inputs.shock);
  const [copied, setCopied] = useState(false);
  const asked = useRef(JSON.stringify(state.inputs));

  // A new URL is a new request; the snapshot shown changes only when its whole answer has arrived.
  useEffect(() => {
    const key = JSON.stringify(state.inputs);
    setHaircut(state.inputs.shock);
    if (key === asked.current || boot.state !== "ready") return;
    asked.current = key;
    request(state.inputs);
  }, [state.inputs, request, boot.state]);

  const latest = boot.latest ?? "";
  const go = (next: Partial<State["inputs"]>, extra: Partial<Pick<State, "view" | "tab">> = {}) =>
    navigate(`/app${serialize({ ...state, ...extra, inputs: { ...state.inputs, ...next } }, latest)}`);
  const setView = (view: View) => navigate(`/app${serialize({ ...state, view }, latest)}`, { replace: true });
  const setTab = (tab: Tab) => navigate(`/app${serialize({ ...state, tab }, latest)}`, { replace: true });

  const toggleCut = ([a, b]: Pair) => {
    const has = state.inputs.cuts.some(([x, y]) => x === a && y === b);
    go({ cuts: has ? state.inputs.cuts.filter(([x, y]) => !(x === a && y === b)) : [...state.inputs.cuts, [a, b]] });
  };

  const codes = shown?.network.systems.map((s) => s.code) ?? [];

  return (
    <main className="instrument">
      {errors.length > 0 && (
        <div className="refusal" role="alert">
          <strong>This link has settings the page cannot read, so it shows the defaults for them:</strong>
          <ul>
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}

      <aside className="rail-left" aria-label="Scenario">
        <h1 className="instrument-title">Instrument</h1>
        <label className="field">
          <span>Quarter</span>
          <select value={state.inputs.quarter ?? latest} onChange={(e) => go({ quarter: e.target.value })}>
            {[...boot.quarters].reverse().map((q) => (
              <option key={q} value={q}>
                {series && !(q in series.spectral_radius) ? `${q} (no capital published)` : q}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Epicentre</span>
          <select value={state.inputs.epicenter} onChange={(e) => go({ epicenter: e.target.value, cuts: [], target: null })}>
            {!jurisdictions.some((j) => j.code === state.inputs.epicenter) && <option>{state.inputs.epicenter}</option>}
            {jurisdictions.map((j) => (
              <option key={j.code} value={j.code}>{`${j.name} (${j.code})`}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{`Haircut on claims · ${Math.round(haircut * 100)}%`}</span>
          <input
            type="range"
            min={1}
            max={100}
            value={Math.round(haircut * 100)}
            onChange={(e) => setHaircut(Number(e.target.value) / 100)}
            onPointerUp={() => haircut !== state.inputs.shock && go({ shock: haircut })}
            onKeyUp={() => haircut !== state.inputs.shock && go({ shock: haircut })}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={state.inputs.fails} onChange={(e) => go({ fails: e.target.checked })} />
          <span>The epicentre's banks fail</span>
        </label>
        <label className="field">
          <span>Trace routes into</span>
          <select value={state.inputs.target ?? ""} onChange={(e) => go({ target: e.target.value || null })}>
            <option value="">{shown?.target && !state.inputs.target ? `Largest secondhand loss (${shown.target})` : "Largest secondhand loss"}</option>
            {codes.filter((c) => c !== state.inputs.epicenter).map((code) => (
              <option key={code} value={code}>
                {shown?.names[code] ?? code}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>Links removed</span>
          {state.inputs.cuts.length ? (
            <ul className="cuts">
              {state.inputs.cuts.map(([a, b]) => (
                <li key={`${a}>${b}`}>
                  <span>{`${a} → ${b}`}</span>
                  <button type="button" className="chip" onClick={() => toggleCut([a, b])} aria-label={`Restore ${a} to ${b}`}>
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">None. Click a link in the full network to remove it.</p>
          )}
        </div>
        <div className="field">
          <span>Presets</span>
          <div className="presets">
            {PRESETS.map((preset) => (
              <button key={preset.label} type="button" className="chip" onClick={() => navigate(`/app${preset.search}`)}>
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </aside>

      <section className="instrument-main">
        {series && boot.quarters.length > 0 && !history && (
          <div className="instrument-timeline">
            <StabilityLine
              series={series}
              quarters={boot.quarters}
              selected={shown?.scenario.quarter ?? latest}
              onSelect={(quarter) => go({ quarter })}
            />
            <button type="button" className="quiet" onClick={() => setHistory(true)}>
              Replay the exposures, 2013-Q4 to {latest}
            </button>
          </div>
        )}

        {pending && shown && <p className="state-line">{`Previous result · computing ${stamp(pending)}…`}</p>}
        {failure && (
          <div className="refusal" role="alert">
            <strong>{failure.failure.refusal ? `Refused · ${failure.failure.refusal}` : failure.failure.type}</strong>
            {` · ${plain(failure.failure)}`}
            <p className="hint">
              {`Asked: ${stamp(failure.inputs)}. ` +
                (shown ? "The result below is the previous one, under its own inputs." : "Choose another quarter or epicentre, or a preset.")}
            </p>
          </div>
        )}

        {!shown ? (
          boot.state === "ready" ? (
            !failure && <p className="state-line">{`Computing ${stamp(state.inputs)}…`}</p>
          ) : (
            <BootLog boot={boot} />
          )
        ) : history && series ? (
          <ExposureHistory series={series} onClose={() => setHistory(false)} />
        ) : (
          <Result snapshot={shown} view={state.view} scope={scope} setScope={setScope} setView={setView} onLink={toggleCut} />
        )}

        {shown && (
          <div className="instrument-actions">
            <button
              type="button"
              className="quiet"
              onClick={() => {
                const link = `${location.origin}/app${serialize({ ...state, inputs: shown.inputs }, shown.scenario.quarter)}`;
                navigator.clipboard?.writeText(link).then(() => setCopied(true));
                setTimeout(() => setCopied(false), 1600);
              }}
            >
              {copied ? "Link copied" : "Copy a link to this result"}
            </button>
          </div>
        )}

        {shown && (
          <section className="tabs">
            <div className="segmented" role="tablist" aria-label="Detail">
              {(["chains", "loops", "console"] as Tab[]).map((tab) => (
                <button key={tab} type="button" role="tab" aria-selected={state.tab === tab} aria-pressed={state.tab === tab} onClick={() => setTab(tab)}>
                  {{ chains: "Routes", loops: "Loops", console: "Console" }[tab]}
                </button>
              ))}
            </div>
            {state.tab === "chains" && <Routes snapshot={shown} />}
            {state.tab === "loops" && <Loops quarter={shown.scenario.quarter} names={shown.names} />}
            {state.tab === "console" && <Console quarters={boot.quarters} />}
          </section>
        )}

        {shown && <Details snapshot={shown} />}
      </section>
    </main>
  );
}

function Result({
  snapshot,
  view,
  scope,
  setScope,
  setView,
  onLink,
}: {
  snapshot: Snapshot;
  view: View;
  scope: Scope;
  setScope: (scope: Scope) => void;
  setView: (view: View) => void;
  onLink: (link: Pair) => void;
}) {
  const words = opening({
    scenario: snapshot.scenario,
    names: snapshot.names,
    target: snapshot.target,
    route: snapshot.chains[0]?.chain ?? null,
    ifCut: null,
  });
  return (
    <div className="result">
      <p className="stamp">{`Shown: ${stamp(snapshot.inputs, snapshot.scenario.quarter)}`}</p>
      <p className="sentence">{words.lead}</p>
      {snapshot.chainsRefused ? (
        <p className="refusal">{`Routes into ${snapshot.target} refused · ${snapshot.chainsRefused.refusal} · ${plain(snapshot.chainsRefused)}`}</p>
      ) : (
        words.route && <p className="sentence sentence-route">{words.route}</p>
      )}
      <RangeBar snapshot={snapshot} />
      <div className="result-tools">
        <div className="segmented" role="group" aria-label="Which loss to show">
          {(["direct", "single", "propagated"] as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
              {{ direct: "Direct", single: "Single pass", propagated: "Reverberating" }[v]}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="How much of the network to draw">
          {(["full", "focused", "gaps"] as Scope[]).map((s) => (
            <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)}>
              {{ full: "All links", focused: "Strongest route", gaps: "Unpublished links", nodes: "" }[s]}
            </button>
          ))}
        </div>
      </div>
      <NetworkFigure snapshot={snapshot} view={view} scope={scope} onLink={scope === "full" ? onLink : undefined} />
      <Legend />
      <Ledger snapshot={snapshot} onTarget={(code) => navigate(`/app${replaceParam("t", code)}`)} />
    </div>
  );
}

/** An engine message without the refusal code it starts with, which is shown beside it already. */
const plain = ({ refusal, message }: { refusal?: string; message: string }) =>
  refusal && message.startsWith(`${refusal}: `) ? message.slice(refusal.length + 2) : message;

const replaceParam = (name: string, value: string) => {
  const params = new URLSearchParams(location.search);
  params.set(name, value);
  return `?${params.toString().replaceAll("%3E", ">").replaceAll("%2C", ",")}`;
};

function Routes({ snapshot }: { snapshot: Snapshot }) {
  const { chains, names, target, chainsRefused } = snapshot;
  if (chainsRefused) return <p className="refusal">{`Refused · ${chainsRefused.refusal} · ${plain(chainsRefused)}`}</p>;
  if (!target) return <p className="hint">No system loses anything secondhand in this scenario, so there is no route to trace.</p>;
  return (
    <div>
      <p className="hint">
        {`Routes into ${names[target] ?? target}, strongest first. Each score is the first-order share of its equity arriving ` +
          "along that one route; scores are not additive and can sum to more than its final loss."}
      </p>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Route (loss flows left to right)</th>
            <th scope="col">Interbank hops</th>
            <th scope="col">Score</th>
          </tr>
        </thead>
        <tbody>
          {chains.map((chain) => (
            <tr key={chain.chain.join(">")}>
              <th scope="row">{[...chain.chain].reverse().map((c) => names[c] ?? c).join(" ⇢ ")}</th>
              <td>{chain.interbank_hops}</td>
              <td>{percent(chain.distress)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loops({ quarter, names }: { quarter: string; names: Record<string, string> }) {
  const { ask } = useEngine();
  const [loops, setLoops] = useState<{ cycle: string[]; loop_gain: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLoops(null);
    ask<{ loops: { cycle: string[]; loop_gain: number }[] }>("loops", quarter, 10).then(
      (answer) => setLoops(answer.loops),
      (e: { message?: string }) => setError(e.message ?? "failed"),
    );
  }, [ask, quarter]);
  if (error) return <p className="refusal">{error}</p>;
  if (!loops) return <p className="hint">Reading loops…</p>;
  return (
    <div>
      <p className="hint">Three-way loops of interbank exposure in the full core network, ranked by the product of their weights.</p>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Loop</th>
            <th scope="col">Loop gain</th>
          </tr>
        </thead>
        <tbody>
          {loops.map((loop) => (
            <tr key={loop.cycle.join(">")}>
              <th scope="row">{loop.cycle.map((c) => names[c] ?? c).join(" → ")}</th>
              <td>{loop.loop_gain.toFixed(5)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Details({ snapshot }: { snapshot: Snapshot }) {
  const { boot, call } = useEngine();
  const { command } = receipt(snapshot);
  const [rerun, setRerun] = useState<string | null>(null);
  const { quarter, epicenter, shock, severed, epicenter_fails } = snapshot.scenario;
  const again = () => {
    const start = performance.now();
    setRerun("running…");
    call<{ total_loss_usd_m: { reverberating: number } }>("scenario", quarter, epicenter, shock, severed.length ? severed : null, epicenter_fails).then(
      (answer) =>
        setRerun(
          `${Math.round(performance.now() - start)} ms · total ${(answer.total_loss_usd_m.reverberating / 1000).toFixed(1)} bn · ` +
            (answer.total_loss_usd_m.reverberating === snapshot.scenario.total_loss_usd_m.reverberating ? "same as shown" : "differs from shown"),
        ),
      (error: { message?: string }) => setRerun(error.message ?? "failed"),
    );
  };
  return (
    <section className="details">
      <details>
        <summary>How this was computed</summary>
        <p>
          {`Relate ${RELATE_VERSION} in this tab read ${quarter}'s claims and exposures from the source graph, copied the ` +
            "core network into a scratch graph of System nodes, seeded each system's first-round loss and repeated the " +
            "round below until no loss changed by more than 1e-12. The scratch graph is discarded; the source graph is only read."}
        </p>
        <h3>Parameters</h3>
        <pre>{JSON.stringify({ quarter, epicenter, shock, severed, epicenter_fails }, null, 2)}</pre>
        <h3>First round, read from the source graph</h3>
        <pre>{ENGINE.FIRST_ROUND.trim()}</pre>
        <h3>One reverberating round, in the scratch graph</h3>
        <pre>{ENGINE.REVERBERATE.trim()}</pre>
        <h3>One single-pass round, in the scratch graph</h3>
        <pre>{`${ENGINE.SINGLE_PASS_SPREAD.trim()}\n\n${ENGINE.SINGLE_PASS_ADVANCE.trim()}`}</pre>
        <h3>Routes, traversed in the scratch graph</h3>
        <pre>{ENGINE.CHAINS.trim()}</pre>
        <p>
          <button type="button" className="quiet" onClick={again}>
            Re-run this scenario now
          </button>{" "}
          {rerun && <span className="hint">{rerun}</span>}
        </p>
      </details>
      <details>
        <summary>Scenario receipt</summary>
        <dl>
          <dt>Inputs</dt>
          <dd>{stamp(snapshot.inputs, quarter)}</dd>
          <dt>Engine</dt>
          <dd>{`@relate/relate-wasm ${RELATE_VERSION}, in this tab, ${Math.round(snapshot.ms)} ms`}</dd>
          <dt>Data</dt>
          <dd>{`BIS CBS extract ${snapshot.scenario.provenance.extract_sha256}`}</dd>
          <dt>Reproduce in Python</dt>
          <dd>
            <code>{command}</code>
          </dd>
        </dl>
      </details>
      <details>
        <summary>Engine in this tab</summary>
        <dl>
          <dt>Ready</dt>
          <dd>{boot.readyMs !== null ? `${Math.round(boot.readyMs)} ms` : "—"}</dd>
          {boot.steps.map((step) => (
            <FragmentStep key={step.step} step={step.step} ms={step.ms} />
          ))}
          <dt>This answer</dt>
          <dd>{`${Math.round(snapshot.ms)} ms (cached parts take no time)`}</dd>
        </dl>
      </details>
    </section>
  );
}

function FragmentStep({ step, ms }: { step: string; ms: number }) {
  const label = { wasm: "WASM ready", graph: "Graph built", claims: "Latest claims loaded" }[step] ?? step;
  return (
    <>
      <dt>{label}</dt>
      <dd>{`${Math.round(ms)} ms`}</dd>
    </>
  );
}


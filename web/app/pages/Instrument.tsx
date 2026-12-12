// The instrument: any quarter, epicentre, haircut and cut, the network and the numbers behind it,
// the routes and loops, and a console onto the same graph. The URL is its state.

import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { useEngine } from "../engine";
import { type Pair, bn, haircut as asHaircut, opening, plain, reason, share } from "../model";
import { NetworkFigure, type Scope } from "../Network";
import { BootLog, Computed, Coverage, Legend, TraceLine, stamp } from "../Opening";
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
  { label: "Italy 30%, UK→France removed", search: "?x=IT&h=0.3&cut=GB>FR" },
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
  const [scope, setScope] = useState<Scope>("focused");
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

  // Until the engine is ready the latest quarter is unknown, so nothing may write the URL.
  const ready = boot.state === "ready" && Boolean(boot.latest);
  const latest = boot.latest ?? "";
  const go = (next: Partial<State["inputs"]>) => {
    if (ready) navigate(`/app${serialize({ ...state, inputs: { ...state.inputs, ...next } }, latest)}`);
  };
  const setView = (view: View) => ready && navigate(`/app${serialize({ ...state, view }, latest)}`, { replace: true });
  const setTab = (tab: Tab) => ready && navigate(`/app${serialize({ ...state, tab }, latest)}`, { replace: true });

  // The slider commits once it settles, however it was moved: pointer, keys or assistive technology.
  useEffect(() => {
    if (haircut === state.inputs.shock) return;
    const timer = setTimeout(() => go({ shock: haircut }), 350);
    return () => clearTimeout(timer);
    // go reads the state and readiness listed here
  }, [haircut, state, ready, latest]);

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
        <fieldset className="rail-fields" disabled={!ready}>
        <legend className="sr-only">Scenario inputs</legend>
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
          <span>{`Share of claims written off · ${asHaircut(haircut)}`}</span>
          <input
            type="range"
            min={1}
            max={100}
            value={Math.max(1, Math.round(haircut * 100))}
            onChange={(e) => setHaircut(Number(e.target.value) / 100)}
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
            <p className="hint">None. Choose one below, or click a link drawn in the network.</p>
          )}
          {shown && <RemoveLink snapshot={shown} cuts={state.inputs.cuts} onRemove={toggleCut} />}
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
        </fieldset>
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

        <p className={`state-line${pending && shown ? "" : " is-quiet"}`} aria-hidden={!(pending && shown)}>
          {pending && shown ? `Previous result · computing ${stamp(pending)}…` : "·"}
        </p>
        {failure && (
          <div className="refusal" role="alert">
            <strong>{failure.failure.refusal ? `Refused: ${reason(failure.failure.refusal)}` : failure.failure.type}</strong>
            {` · ${plain(failure.failure)} `}
            {failure.failure.refusal && <code>{failure.failure.refusal}</code>}
            <p className="hint">
              {`Asked: ${stamp(failure.inputs)}. ` +
                (shown ? "Below, dimmed, is the previous result under its own inputs." : "Choose another quarter or epicentre, or a preset.")}
            </p>
          </div>
        )}
        {failure && shown && <h2 className="previous-title">{`Previous result: ${stamp(shown.inputs, shown.scenario.quarter)}`}</h2>}

        {!shown ? (
          boot.state === "ready" ? (
            !failure && <p className="state-line">{`Computing ${stamp(state.inputs)}…`}</p>
          ) : (
            <BootLog boot={boot} />
          )
        ) : history && series ? (
          <ExposureHistory series={series} onClose={() => setHistory(false)} />
        ) : (
          <div className={failure || pending ? "is-previous" : undefined}>
            <Result snapshot={shown} view={state.view} scope={scope} setScope={setScope} setView={setView} onLink={toggleCut} />
          </div>
        )}

        {shown && (
          <div className="instrument-actions">
            <button
              type="button"
              className="quiet"
              onClick={() => {
                const link = `${location.origin}/app${serialize({ ...state, inputs: shown.inputs }, shown.scenario.quarter)}`;
                navigator.clipboard?.writeText(link).then(() => setCopied(true), () => {});
                setTimeout(() => setCopied(false), 1600);
              }}
            >
              {copied ? "Link copied" : "Copy a link to this result"}
            </button>
          </div>
        )}

        {shown && (
          <div className={failure ? "is-previous" : undefined}>
            <Tabs tab={state.tab} setTab={setTab} snapshot={shown} quarters={boot.quarters} />
          </div>
        )}
        {!shown && failure && ready && (
          <section className="tabs" aria-labelledby="console-alone">
            <h2 id="console-alone" className="section-title">
              Console
            </h2>
            <p className="hint">The scenario was refused, but the source graph can still be read.</p>
            <Console quarters={boot.quarters} />
          </section>
        )}

        {shown && (
          <div className={failure ? "is-previous" : undefined}>
            <Details snapshot={shown} />
          </div>
        )}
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
        <p className="refusal">{`Routes into ${snapshot.names[snapshot.target ?? ""] ?? snapshot.target} refused · ${snapshot.chainsRefused.refusal} · ${plain(snapshot.chainsRefused)}`}</p>
      ) : (
        words.route && <p className="sentence sentence-route">{words.route}</p>
      )}
      <TraceLine trace={snapshot.trace} ms={snapshot.ms} />
      <div className="result-tools">
        <div className="segmented" role="group" aria-label="Which loss to show">
          {(["direct", "single", "propagated"] as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
              {{ direct: "Direct", single: "One pass", propagated: "Losses keep circulating" }[v]}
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
      <NetworkFigure
        snapshot={snapshot}
        view={view}
        scope={scope}
        route={snapshot.inputs.cuts.length ? (snapshot.chains[0] ?? null) : snapshot.route}
        onLink={scope === "gaps" ? undefined : onLink}
      />
      <Legend />
      <RangeBar snapshot={snapshot} />
      <Coverage scenario={snapshot.scenario} names={snapshot.names} />
      <Ledger snapshot={snapshot} onTarget={(code) => navigate(`/app${replaceParam("t", code)}`)} />
    </div>
  );
}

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
      <div className="table-scroll">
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
              <td>{share(chain.distress)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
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
      <p className="hint">
        Three-way loops of interbank exposure in the full core network, drawn in the direction loss travels. The loop gain is the
        product of the three links' weights, each the share of a creditor's capital lent to the next system: roughly the share
        of a loss that comes back to where it started after one lap.
      </p>
      <div className="table-scroll">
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
              <th scope="row">{[...loop.cycle].reverse().map((c) => names[c] ?? c).join(" ⇢ ")}</th>
              <td>{loop.loop_gain.toFixed(5)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function Details({ snapshot }: { snapshot: Snapshot }) {
  const { boot, call } = useEngine();
  const [rerun, setRerun] = useState<string | null>(null);
  useEffect(() => setRerun(null), [snapshot]);
  const { quarter, epicenter, shock, severed, epicenter_fails } = snapshot.scenario;
  const again = () => {
    const start = performance.now();
    setRerun("running…");
    call<{ total_loss_usd_m: { reverberating: number } }>("scenario", quarter, epicenter, shock, severed.length ? severed : null, epicenter_fails).then(
      (answer) =>
        setRerun(
          `${Math.round(performance.now() - start)} ms · total ${bn(answer.total_loss_usd_m.reverberating)} · ` +
            (answer.total_loss_usd_m.reverberating === snapshot.scenario.total_loss_usd_m.reverberating ? "same as shown" : "differs from shown"),
        ),
      (error: { message?: string }) => setRerun(error.message ?? "failed"),
    );
  };
  return (
    <section className="details">
      <Computed snapshot={snapshot} />
      <p>
        <button type="button" className="quiet" onClick={again}>
          Re-run this scenario now, uncached
        </button>{" "}
        {rerun && <span className="hint">{rerun}</span>}
      </p>
      <details>
        <summary>Engine in this tab</summary>
        <dl>
          <dt>Ready</dt>
          <dd>{boot.readyMs !== null ? `${Math.round(boot.readyMs)} ms` : "—"}</dd>
          {boot.steps.map((step) => (
            <FragmentStep key={step.step} step={step.step} ms={step.ms} />
          ))}
          <dt>This answer</dt>
          <dd>{`${Math.round(snapshot.ms)} ms (parts asked before come from this tab's cache)`}</dd>
        </dl>
      </details>
    </section>
  );
}

/** A keyboard path to the cut: any published link of the network on screen. */
function RemoveLink({ snapshot, cuts, onRemove }: { snapshot: Snapshot; cuts: Pair[]; onRemove: (link: Pair) => void }) {
  const links = snapshot.network.links
    .filter(({ creditor, debtor }) => !cuts.some(([a, b]) => a === creditor && b === debtor))
    .sort((x, y) => y.usd_m - x.usd_m);
  const [chosen, setChosen] = useState("");
  const value = links.some((l) => `${l.creditor}>${l.debtor}` === chosen) ? chosen : links[0] ? `${links[0].creditor}>${links[0].debtor}` : "";
  if (!links.length) return null;
  return (
    <div className="remove-link">
      <label className="sr-only" htmlFor="remove-link">
        Link to remove
      </label>
      <select id="remove-link" value={value} onChange={(e) => setChosen(e.target.value)}>
        {links.map((l) => (
          <option key={`${l.creditor}>${l.debtor}`} value={`${l.creditor}>${l.debtor}`}>
            {`${l.creditor} on ${l.debtor} · ${bn(l.usd_m)}`}
          </option>
        ))}
      </select>
      <button type="button" className="chip" onClick={() => value && onRemove(value.split(">") as Pair)}>
        Remove
      </button>
    </div>
  );
}

const TABS: { id: Tab; label: string }[] = [
  { id: "chains", label: "Routes" },
  { id: "loops", label: "Loops" },
  { id: "console", label: "Console" },
];

function Tabs({ tab, setTab, snapshot, quarters }: { tab: Tab; setTab: (tab: Tab) => void; snapshot: Snapshot; quarters: string[] }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (event: KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = (index + step + TABS.length) % TABS.length;
    setTab(TABS[next].id);
    refs.current[next]?.focus();
  };
  return (
    <section className="tabs">
      <div className="segmented" role="tablist" aria-label="Detail">
        {TABS.map(({ id, label }, index) => (
          <button
            key={id}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => onKey(event, index)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "chains" && <Routes snapshot={snapshot} />}
        {tab === "loops" && <Loops quarter={snapshot.scenario.quarter} names={snapshot.names} />}
        {tab === "console" && <Console quarters={quarters} />}
      </div>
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


// The opening screen: one hypothetical scenario computed in this tab, the system whose direct
// claims hide the most, the route its loss arrives by, and one link the reader can remove. Also the
// pieces other pages share: the stamp, the receipt, the statements Relate ran, and the excluded dock.

import { useState } from "react";

import { ENGINE } from "../src/cypher.js";
import { type Boot, RELATE_VERSION, type Step, useEngine } from "./engine";
import { NetworkFigure, type Scope, type View } from "./Network";
import { bn, capital, haircut, opening, points, reason, share, signedBn, the } from "./model";
import { Link } from "./router";
import type { Inputs, Snapshot } from "./snapshot";

const DASH = "—";

export function stamp({ quarter, epicenter, shock, fails, cuts }: Inputs, resolved?: string) {
  const parts = [resolved ?? quarter ?? "latest quarter", epicenter, `${haircut(shock)} written off`];
  if (fails) parts.push(`${epicenter} banks fail`);
  parts.push(cuts.length ? `removed ${cuts.map(([a, b]) => `${a}→${b}`).join(", ")}` : "no links removed");
  return parts.join(" · ");
}

/** The Python commands that reproduce what the screen shows: the scenario, and the routes when there are any. */
export function receipt(snapshot: Snapshot) {
  const { scenario, inputs, target } = snapshot;
  const common = [
    inputs.epicenter,
    `--quarter ${scenario.quarter}`,
    `--shock ${inputs.shock}`,
    ...inputs.cuts.map(([a, b]) => `--sever ${a}:${b}`),
    ...(inputs.fails ? ["--fails"] : []),
  ];
  const command = ["contagium run", ...common, "--json"].join(" ");
  const routes = target && snapshot.chains.length ? ["contagium chains", ...common, `--target ${target}`, "--json"].join(" ") : null;
  return { command, routes, extract: scenario.provenance.extract_sha256 };
}

const copy = (text: string, done: () => void) => {
  navigator.clipboard?.writeText(text).then(done, () => {});
};

interface Props {
  shown: Snapshot | null;
  pending: Inputs | null;
  failure: { inputs: Inputs; failure: { type: string; message: string } } | null;
  request: (inputs: Inputs) => void;
}

export function Opening({ shown, pending, failure, request }: Props) {
  const { boot } = useEngine();
  const [view, setView] = useState<View>("propagated");
  const [scope, setScope] = useState<Scope>("focused");
  const words = shown
    ? opening({
        scenario: shown.baseline,
        names: shown.names,
        target: shown.target,
        route: shown.route?.chain ?? null,
        ifCut: shown.ifCut,
      })
    : null;
  const target = shown?.target ?? null;
  const place = target && shown ? the(shown.names[target] ?? target) : null;
  const via = shown?.cutLink ? the(shown.names[shown.cutLink[1]] ?? shown.cutLink[1]) : null;
  const isCut = Boolean(shown?.inputs.cuts.length);
  const base = shown?.baseline;
  const now = shown?.scenario;
  const hit = (s: typeof now, code: string | null) => s?.systems.find((x) => x.code === code);
  const before = hit(base, target);
  const after = hit(now, target);

  const toggleCut = () => {
    if (!shown?.cutLink) return;
    request({ ...shown.inputs, cuts: isCut ? [] : [shown.cutLink] });
  };

  return (
    <main className="opening">
      <section className="copy" aria-live="polite">
        <p className="eyebrow">{`Hypothetical scenario · Bank for International Settlements data, ${shown?.scenario.quarter ?? DASH}`}</p>
        <h1 className="display">Look past the direct hit.</h1>
        <p className="lede">
          Banks lend to each other across borders. When a loss hits one country's banks, it does not stop there: it passes on to
          the banks that lent to them. Contagium computes how far, from public data, in this browser tab.
        </p>

        <p className={`state-line${pending && shown ? "" : " is-quiet"}`} aria-hidden={!(pending && shown)}>
          {pending && shown ? `Previous result · computing ${stamp(pending)}…` : "·"}
        </p>
        {failure && <p className="refusal" role="alert">{`${failure.failure.type}: ${failure.failure.message} (${stamp(failure.inputs)})`}</p>}

        {before && after && place ? (
          <div className="hook" aria-label={`${capital(place)}: ${share(before.first_round)} directly, ${share(after.reverberating)} after propagation`}>
            <div>
              <span className="hook-figure">{share(before.first_round)}</span>
              <span className="hook-label">direct</span>
            </div>
            <span className="hook-arrow" aria-hidden="true">
              →
            </span>
            <div>
              <span className="hook-figure hook-figure-after">{share(after.reverberating)}</span>
              <span className="hook-label">{isCut ? `after propagation, ${place}'s link to ${via} removed` : "after propagation"}</span>
            </div>
            <p className="hook-whose">{`of the capital of banks headquartered in ${place}`}</p>
          </div>
        ) : (
          <div className="hook hook-empty" aria-hidden="true">
            <span className="hook-figure">{DASH}</span>
          </div>
        )}

        {shown && <TraceLine trace={shown.trace} ms={shown.ms} />}
        <p className="stamp">{shown ? `Shown: ${stamp(shown.inputs, shown.scenario.quarter)}` : `Shown: ${DASH}`}</p>
        <div className="controls">
          <div className="segmented" role="group" aria-label="Which loss to show">
            <button type="button" aria-pressed={view === "direct"} onClick={() => setView("direct")}>
              Direct loss
            </button>
            <button type="button" aria-pressed={view === "propagated"} onClick={() => setView("propagated")}>
              Loss after propagation
            </button>
          </div>
          <button type="button" className="action" disabled={!shown?.cutLink || Boolean(pending)} onClick={toggleCut}>
            {shown?.cutLink && place && via
              ? isCut
                ? `Restore ${place}'s interbank claims on ${via}`
                : `Remove ${place}'s interbank claims on ${via}`
              : "Remove a link"}
          </button>
          <Link className="quiet" to="/app">
            Try your own scenario →
          </Link>
        </div>

        {isCut && <p className="aside">Before the link was removed:</p>}
        <p className="sentence">{words?.lead ?? DASH}</p>
        {words?.route && <p className="sentence sentence-route">{words.route}</p>}

        {isCut && base && now && target && before && after && (
          <p className="delta">
            {`Total ${bn(base.total_loss_usd_m.reverberating)} → ${bn(now.total_loss_usd_m.reverberating)} ` +
              `(${signedBn(now.total_loss_usd_m.reverberating - base.total_loss_usd_m.reverberating)}). ` +
              `${target} ${share(before.reverberating)} → ${share(after.reverberating)} (${points(after.reverberating - before.reverberating)}). ` +
              (now.first_round_loss_usd_m === base.first_round_loss_usd_m
                ? `Direct loss unchanged at ${bn(now.first_round_loss_usd_m)}. `
                : `Direct loss ${bn(base.first_round_loss_usd_m)} → ${bn(now.first_round_loss_usd_m)}. `) +
              "A counterfactual, not a hedge."}
          </p>
        )}

        <p className="range">
          {base && before
            ? `Total loss ${bn(base.total_loss_usd_m.single_pass)} (one pass) to ${bn(base.total_loss_usd_m.reverberating)} ` +
              `(losses keep circulating, ${base.rounds.reverberating} rounds) · ${target} ${share(before.single_pass)} to ` +
              `${share(before.reverberating)} · the range is the model's sensitivity, not a confidence interval`
            : DASH}
        </p>
        {base && <Coverage scenario={base} names={shown!.names} />}
        {place && !shown?.inputs.target && (
          <p className="coverage">
            {`Why ${place}: its loss after propagation exceeds its direct loss by the most percentage points of any modelled system. ` +
              "A small banking system can show a large jump on modest claims, so read it beside the dollar figures."}
          </p>
        )}
        <p className="audience">
          For financial-stability analysts, researchers and journalists working from public data.{" "}
          <Link to="/verify#method">How the model works →</Link>
        </p>

        {shown && <Computed snapshot={shown} />}
      </section>

      <section className="figure">
        {shown ? (
          <>
            <div className="figure-tools" role="group" aria-label="How much of the network to draw">
              <button type="button" aria-pressed={scope === "focused"} onClick={() => setScope("focused")}>
                Focused
              </button>
              <button type="button" aria-pressed={scope === "full"} onClick={() => setScope("full")}>
                Full network
              </button>
            </div>
            <NetworkFigure snapshot={shown} view={view} scope={scope} />
            <Legend />
            <Dock snapshot={shown} />
          </>
        ) : (
          <BootLog boot={boot} />
        )}
      </section>
    </main>
  );
}

/** How much of the picture the model covers for this epicentre. */
export function Coverage({ scenario, names }: { scenario: Snapshot["scenario"]; names: Record<string, string> }) {
  const { coverage, epicenter } = scenario;
  const held = coverage.excluded_holders;
  const excluded = held.reduce((total, h) => total + (h.claims_usd_m ?? 0), 0);
  const origin = the(names[epicenter] ?? epicenter);
  return (
    <p className="coverage">
      {`${coverage.systems_modelled.length} banking systems are modelled. ` +
        (held.length
          ? `${held.length} others hold claims on ${origin} but are left out for missing data: ${bn(excluded)} of published claims. `
          : "") +
        `${coverage.missing_interbank_links.length} links between modelled systems were never published.`}
    </p>
  );
}

/** What Relate ran in this tab for what is on screen, counted by the worker as it ran; listed under How this was computed. */
export function TraceLine({ trace, ms }: { trace: Step[]; ms: number }) {
  const total = trace.reduce((n, step) => n + step.count, 0);
  if (!total) return null;
  return (
    <p className="trace-line">
      <span className="trace-total">{`Relate ran ${total.toLocaleString("en-US")} Cypher statements in this tab for what is on screen`}</span>
      {` · ${Math.round(ms)} ms · listed under How this was computed`}
    </p>
  );
}

export function Legend() {
  return (
    <ul className="legend">
      <li>
        <span className="key key-flow" /> Direction the loss travels
      </li>
      <li>
        <span className="key key-seed" /> Where the shock starts: claims on the epicentre
      </li>
      <li>
        <span className="key key-origin" /> The epicentre, not a modelled banking system
      </li>
    </ul>
  );
}

export function Dock({ snapshot, compact = false }: { snapshot: Snapshot; compact?: boolean }) {
  const held = snapshot.baseline.coverage.excluded_holders;
  if (!held.length) return null;
  return (
    <section className={compact ? "dock dock-compact" : "dock"} aria-label={compact ? "Left out of the model" : "Outside the model"}>
      <h2 className="dock-title">Outside the model</h2>
      <ul>
        {held.map((holder) => (
          <li key={holder.code}>
            <span className="dock-code">{holder.code}</span>
            <span className="dock-name">{snapshot.names[holder.code] ?? holder.code}</span>
            <span className="dock-reason">{reason(holder.refusal)}</span>
            <code>{holder.refusal}</code>
            {holder.claims_usd_m !== null && <span className="dock-claims">{`${bn(holder.claims_usd_m)} of claims`}</span>}
            {holder.direct_share_not_propagated !== null && (
              <span className="dock-direct">{`direct ${share(holder.direct_share_not_propagated)}, not propagated`}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function BootLog({ boot }: { boot: Boot }) {
  const line = (step: Boot["steps"][number]) => {
    const ms = `${Math.round(step.ms)} ms`;
    if (step.step === "wasm") return `Relate WASM ready · ${ms}`;
    if (step.step === "graph") return `graph built from verified files · ${ms}`;
    return `${step.quarter} claims loaded · ${ms}`;
  };
  return (
    <div className="boot" role="status">
      <p className="boot-title">{boot.state === "failed" ? "The engine did not start" : "Starting the engine in this tab"}</p>
      <ol>
        {boot.steps.map((step) => (
          <li key={step.step}>{line(step)}</li>
        ))}
      </ol>
    </div>
  );
}

const ENGINE_TEXT = ENGINE as Record<string, unknown>;

/** Every statement Relate ran for this answer, with its text; the model's reading notes; the receipt. */
export function Computed({ snapshot }: { snapshot: Snapshot }) {
  return (
    <>
      <details className="computed">
        <summary>How this was computed</summary>
        <p>
          {`In this tab, Relate ${RELATE_VERSION} read ${snapshot.scenario.quarter}'s claims and interbank exposures from the source ` +
            "graph, copied them into a separate scratch graph for this scenario, seeded each system's first-round loss and ran " +
            "propagation rounds there until nothing changed. The scratch graph is then discarded. These are the statements it ran, " +
            "counted as they ran:"}
        </p>
        <ul className="statements">
          {snapshot.trace.map((step) => (
            <li key={step.name}>
              <details>
                <summary>
                  <code>{step.name}</code>
                  {` ×${step.count} · ${step.ms < 1 ? "<1" : Math.round(step.ms)} ms`}
                </summary>
                {typeof ENGINE_TEXT[step.name] === "string" ? <pre>{String(ENGINE_TEXT[step.name]).trim()}</pre> : <p>Part of building the graph.</p>}
              </details>
            </li>
          ))}
        </ul>
        <p>
          Totals are exact sums in JavaScript over the per-system results Relate returns; the stability measure ρ(W) is an
          eigenvalue computed in JavaScript from the exposures Relate reads.
        </p>
        <h2 className="computed-title">How to read it</h2>
        <ul className="readings">
          {snapshot.scenario.reading.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </details>
      <Receipt snapshot={snapshot} />
    </>
  );
}

export function Receipt({ snapshot }: { snapshot: Snapshot }) {
  const { command, routes, extract } = receipt(snapshot);
  const [done, setDone] = useState<string | null>(null);
  const cite =
    `Contagium, ${stamp(snapshot.inputs, snapshot.scenario.quarter)}, computed with @relate/relate-wasm ${RELATE_VERSION} ` +
    `from BIS consolidated banking statistics (extract ${extract.slice(0, 12)}, retrieved ${snapshot.scenario.provenance.retrieved_utc}). ` +
    "Hypothetical model output, not a forecast.";
  const download = () => {
    const body = JSON.stringify(
      { inputs: snapshot.inputs, scenario: snapshot.scenario, routes: snapshot.chains, engine: `@relate/relate-wasm ${RELATE_VERSION}`, reproduce: [command, routes].filter(Boolean) },
      null,
      2,
    );
    const url = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `contagium-${snapshot.scenario.quarter}-${snapshot.inputs.epicenter}.json` });
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <details className="receipt">
      <summary>Scenario receipt</summary>
      <dl>
        <dt>Inputs</dt>
        <dd>{stamp(snapshot.inputs, snapshot.scenario.quarter)}</dd>
        <dt>Engine</dt>
        <dd>{`@relate/relate-wasm ${RELATE_VERSION}, in this tab, ${Math.round(snapshot.ms)} ms`}</dd>
        <dt>Data</dt>
        <dd>{`BIS consolidated banking statistics, extract ${extract}`}</dd>
        <dt>Reproduce in Python</dt>
        <dd>
          <code>{command}</code>
          {routes && (
            <>
              <br />
              <code>{routes}</code>
            </>
          )}
        </dd>
      </dl>
      <div className="receipt-actions">
        <button type="button" className="chip" onClick={() => copy([command, routes].filter(Boolean).join("\n"), () => setDone("commands"))}>
          {done === "commands" ? "Copied" : "Copy the commands"}
        </button>
        <button type="button" className="chip" onClick={() => copy(cite, () => setDone("cite"))}>
          {done === "cite" ? "Copied" : "Copy a citation"}
        </button>
        <button type="button" className="chip" onClick={download}>
          Download this result (JSON)
        </button>
      </div>
    </details>
  );
}

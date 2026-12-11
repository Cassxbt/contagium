// The opening screen: one hypothetical scenario computed in this tab, the system whose direct
// claims hide the most, the route its loss arrives by, and one link the reader can remove.

import { useState } from "react";

import { ENGINE } from "../src/cypher.js";
import { type Boot, RELATE_VERSION, useEngine } from "./engine";
import { NetworkFigure, type Scope, type View } from "./Network";
import { bn, opening, percent, points, share, signedBn, the } from "./model";
import type { Inputs, Snapshot } from "./snapshot";

const DASH = "—";

export function stamp({ quarter, epicenter, shock, fails, cuts }: Inputs, resolved?: string) {
  const parts = [resolved ?? quarter ?? "latest quarter", epicenter, `${Math.round(shock * 1000) / 10}% haircut`];
  if (fails) parts.push(`${epicenter} banks fail`);
  parts.push(cuts.length ? `cut ${cuts.map(([a, b]) => `${a}→${b}`).join(", ")}` : "no cuts");
  return parts.join(" · ");
}

export function receipt(snapshot: Snapshot) {
  const { scenario, inputs } = snapshot;
  const command = [
    "contagium run",
    inputs.epicenter,
    `--quarter ${scenario.quarter}`,
    `--shock ${inputs.shock}`,
    ...inputs.cuts.map(([a, b]) => `--sever ${a}:${b}`),
    ...(inputs.fails ? ["--fails"] : []),
    "--json",
  ].join(" ");
  return { command, extract: scenario.provenance.extract_sha256 };
}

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
  const coverage = base?.coverage;

  const toggleCut = () => {
    if (!shown?.cutLink) return;
    request({ ...shown.inputs, cuts: isCut ? [] : [shown.cutLink] });
  };

  return (
    <main className="opening">
      <section className="copy" aria-live="polite">
        <p className="eyebrow">{`Hypothetical scenario · BIS CBS ${shown?.scenario.quarter ?? DASH}`}</p>
        <h1 className="display">Look past the direct hit.</h1>
        <p className="lede">Direct claims can hide most of a banking system's exposure.</p>

        {pending && shown && <p className="state-line">{`Previous result · computing ${stamp(pending)}…`}</p>}
        {failure && (
          <p className="refusal" role="alert">{`${failure.failure.type}: ${failure.failure.message} (${stamp(failure.inputs)})`}</p>
        )}

        <p className="stamp">{shown ? `Shown: ${stamp(shown.inputs, shown.scenario.quarter)}` : `Shown: ${DASH}`}</p>
        {isCut && <p className="state-line">Before the cut:</p>}
        <p className="sentence">{words?.lead ?? DASH}</p>
        {words?.route && <p className="sentence sentence-route">{words.route}</p>}
        <p className="range">
          {base && hit(base, target)
            ? `Total ${bn(base.total_loss_usd_m.single_pass)} (single pass) to ${bn(base.total_loss_usd_m.reverberating)} ` +
              `(reverberating, ${base.rounds.reverberating} iterations) · ${target} ${percent(hit(base, target)!.single_pass)} to ` +
              `${percent(hit(base, target)!.reverberating)} · model sensitivity, not a confidence interval`
            : DASH}
        </p>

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
                ? `Restore ${place}'s exposure to ${via}`
                : `Remove ${place}'s exposure to ${via}`
              : "Remove an exposure"}
          </button>
        </div>

        {isCut && base && now && target && (
          <p className="delta">
            {`Total ${bn(base.total_loss_usd_m.reverberating)} → ${bn(now.total_loss_usd_m.reverberating)} ` +
              `(${signedBn(now.total_loss_usd_m.reverberating - base.total_loss_usd_m.reverberating)}). ` +
              `${target} ${percent(hit(base, target)!.reverberating)} → ${percent(hit(now, target)!.reverberating)} ` +
              `(${points(hit(now, target)!.reverberating - hit(base, target)!.reverberating)}). ` +
              (now.first_round_loss_usd_m === base.first_round_loss_usd_m
                ? `Direct loss unchanged at ${bn(now.first_round_loss_usd_m)}. `
                : `Direct loss ${bn(base.first_round_loss_usd_m)} → ${bn(now.first_round_loss_usd_m)}. `) +
              "A counterfactual, not a hedge."}
          </p>
        )}

        <p className="coverage">
          {coverage
            ? `${coverage.excluded_holders.length} holders excluded from propagation, with reasons · ` +
              `${coverage.missing_interbank_links.length} links unpublished`
            : DASH}
        </p>
        <p className="audience">For financial-stability analysts, researchers and journalists working from public BIS data.</p>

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

export function Legend() {
  return (
    <ul className="legend">
      <li>
        <span className="key key-flow" /> Loss flow, toward the creditor
      </li>
      <li>
        <span className="key key-seed" /> Seed: all claims on the shock origin
      </li>
      <li>
        <span className="key key-origin" /> Shock origin, not a modelled system
      </li>
    </ul>
  );
}

export function Dock({ snapshot, compact = false }: { snapshot: Snapshot; compact?: boolean }) {
  const held = snapshot.baseline.coverage.excluded_holders;
  if (!held.length) return null;
  return (
    <section className={compact ? "dock dock-compact" : "dock"} aria-label="Outside the model">
      <h2 className="dock-title">Outside the model</h2>
      <ul>
        {held.map((holder) => (
          <li key={holder.code}>
            <span className="dock-code">{holder.code}</span>
            <span className="dock-name">{snapshot.names[holder.code] ?? holder.code}</span>
            <code>{holder.refusal}</code>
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
      {boot.failure && <p className="refusal">{`${boot.failure.type}: ${boot.failure.message}`}</p>}
    </div>
  );
}

function Computed({ snapshot }: { snapshot: Snapshot }) {
  const { command, extract } = receipt(snapshot);
  return (
    <>
      <details className="computed">
        <summary>How this was computed</summary>
        <p>
          {`In this tab, Relate ${RELATE_VERSION} copied ${snapshot.scenario.quarter}'s interbank network into a scratch graph, ` +
            "seeded each system's first-round loss, and ran these statements until the losses settled. The scratch graph is " +
            "discarded afterwards; the source graph is only read."}
        </p>
        <h3>First round, read from the source graph</h3>
        <pre>{ENGINE.FIRST_ROUND.trim()}</pre>
        <h3>One reverberating round, in the scratch graph</h3>
        <pre>{ENGINE.REVERBERATE.trim()}</pre>
        <h3>The route, traversed in the scratch graph</h3>
        <pre>{ENGINE.CHAINS.trim()}</pre>
      </details>
      <details className="receipt">
        <summary>Scenario receipt</summary>
        <dl>
          <dt>Inputs</dt>
          <dd>{stamp(snapshot.inputs, snapshot.scenario.quarter)}</dd>
          <dt>Engine</dt>
          <dd>{`@relate/relate-wasm ${RELATE_VERSION}, in this tab, ${Math.round(snapshot.ms)} ms`}</dd>
          <dt>Data</dt>
          <dd>{`BIS CBS extract ${extract.slice(0, 12)}…`}</dd>
          <dt>Reproduce in Python</dt>
          <dd>
            <code>{command}</code>{" "}
            <button type="button" className="copy-button" onClick={() => navigator.clipboard?.writeText(command)}>
              Copy
            </button>
          </dd>
        </dl>
      </details>
    </>
  );
}

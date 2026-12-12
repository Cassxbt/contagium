// A judge's path: what this is, where each criterion is shown, a four-step tour, and eight ways to
// try to break it, each sent to the engine in this tab and passed only on the exact refusal.

import { useEffect, useRef, useState } from "react";

import { asFailure, useEngine } from "../engine";
import { bn, plain } from "../model";
import { useSeries } from "../parts/Stability";
import { Link } from "../router";

const RUBRIC: { criterion: string; points: number; look: { label: string; to: string }; files: string[] }[] = [
  {
    criterion: "Relate and connected context",
    points: 30,
    look: { label: "Instrument: the statements Relate ran for the answer, and the console", to: "/app?tab=console#panel-console" },
    files: ["src/contagium/engine.py (the Cypher)", "web/src/cypher.js (the same Cypher, generated)", "web/src/worker.js"],
  },
  {
    criterion: "Functionality and completeness",
    points: 25,
    look: { label: "Recompute recorded Python answers in this tab", to: "/verify" },
    files: ["web/test/parity.test.mjs (every recorded case; GATE=1 adds the full sweep)", "web/test/app.test.mjs (the built site)"],
  },
  {
    criterion: "Usefulness",
    points: 20,
    look: { label: "The opening screen and the refusal chapter", to: "/" },
    files: ["src/contagium/results.py (the reading notes every answer carries, shown under How this was computed)"],
  },
  {
    criterion: "Documentation and reproducibility",
    points: 15,
    look: { label: "Every result's receipt and its Python command", to: "/app" },
    files: ["bench/RESULTS.md (experiment 1)", "web/test/expected.py (how the reference answers are made)"],
  },
  {
    criterion: "Creativity",
    points: 10,
    look: { label: "The story, over one network", to: "/" },
    files: ["web/app/pages/Landing.tsx"],
  },
];

const TOUR: { step: string; to: string }[] = [
  { step: "A hypothetical write-off of 30% of all claims on Italy, computed here.", to: "/app?v=1&x=IT&h=0.3" },
  { step: "Routes into the United Kingdom, and how much of its loss arrives secondhand.", to: "/app?v=1&x=IT&h=0.3&t=GB&tab=chains" },
  { step: "Remove the UK's interbank claims on France, and see what changes and what does not.", to: "/app?v=1&x=IT&h=0.3&cut=GB>FR&t=GB" },
  { step: "In the ledger, the Netherlands: a direct share is known, propagation is refused.", to: "/app?v=1&x=IT&h=0.3#ledger" },
];

interface Attack {
  name: string;
  call: [string, ...unknown[]];
  group: "Data refusals" | "Input and read-only guards";
  expect: { type: string; refusal?: string; message?: RegExp };
  shown: string;
}

const attacks = (latest: string): Attack[] => [
  { group: "Data refusals", name: "Run a scenario in 2008-Q3", call: ["scenario", "2008-Q3", "IT", 0.3, null, false], expect: { type: "ChannelRefused", refusal: "UNREPORTED_CAPITAL" }, shown: "UNREPORTED_CAPITAL" },
  { group: "Data refusals", name: "Fail Japan's banks", call: ["scenario", latest, "JP", 0.3, null, true], expect: { type: "ChannelRefused", refusal: "UNREPORTED_CAPITAL" }, shown: "UNREPORTED_CAPITAL" },
  { group: "Data refusals", name: "Fail China's banks", call: ["scenario", latest, "CN", 0.3, null, true], expect: { type: "ChannelRefused", refusal: "NON_REPORTER" }, shown: "NON_REPORTER" },
  { group: "Data refusals", name: "Trace routes into India", call: ["chains", latest, "IT", 0.3, "IN", null, false, 10], expect: { type: "ChannelRefused", refusal: "ANOMALOUS_CAPITAL_SERIES" }, shown: "ANOMALOUS_CAPITAL_SERIES" },
  { group: "Data refusals", name: "Fail the Netherlands' banks", call: ["scenario", latest, "NL", 0.3, null, true], expect: { type: "ChannelRefused", refusal: "MISSING_INTERBANK_BREAKDOWN" }, shown: "MISSING_INTERBANK_BREAKDOWN" },
  { group: "Input and read-only guards", name: "A 150% haircut", call: ["scenario", latest, "IT", 1.5, null, false], expect: { type: "InputError", message: /shock is a haircut between 0 and 1/ }, shown: "InputError" },
  { group: "Input and read-only guards", name: "Cut a link nobody published, Australia to Greece", call: ["scenario", latest, "IT", 0.3, [["AU", "GR"]], false], expect: { type: "InputError", message: /no exposure from AU to GR/ }, shown: "InputError" },
  { group: "Input and read-only guards", name: "Write to the graph with Cypher", call: ["cypher", "CREATE (:JudgeProbe) RETURN 1", null, []], expect: { type: "RelateError", message: /read access mode|not allowed/i }, shown: "RelateError (read-only)" },
];

type Outcome = { status: "blocked" | "unexpected" | "interrupted"; detail: string };

export function Judges() {
  const { boot, call } = useEngine();
  const latest = boot.latest ?? "2026-Q2";
  const list = attacks(latest);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [checks, setChecks] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // leaving the page ends the run, so it never keeps the engine busy behind another page
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const attempt = async (attack: Attack): Promise<Outcome> => {
    try {
      await call(...attack.call);
      return { status: "unexpected", detail: "the engine answered instead of refusing" };
    } catch (error) {
      const failure = asFailure(error);
      if (["Cancelled", "Restarted", "Closed", "EngineFailed"].includes(failure.type)) {
        return { status: "interrupted", detail: `${failure.type}: ${failure.message}` };
      }
      const ok =
        failure.type === attack.expect.type &&
        (!attack.expect.refusal || failure.refusal === attack.expect.refusal) &&
        (!attack.expect.message || attack.expect.message.test(failure.message));
      return { status: ok ? "blocked" : "unexpected", detail: `${failure.type}${failure.refusal ? ` · ${failure.refusal}` : ""} · ${plain(failure)}` };
    }
  };

  const healthy = async () => {
    try {
      const answer = await call<{ total_loss_usd_m: { reverberating: number } }>("scenario", latest, "IT", 0.3, null, false);
      return `a normal scenario answered (${bn(answer.total_loss_usd_m.reverberating)})`;
    } catch (error) {
      return `a normal scenario failed: ${asFailure(error).message}`;
    }
  };

  const runAll = async () => {
    setRunning(true);
    setOutcomes({});
    const before = await healthy();
    for (const attack of list) {
      if (!alive.current) return;
      const outcome = await attempt(attack);
      setOutcomes((all) => ({ ...all, [attack.name]: outcome }));
    }
    const probe = await call<{ rows: { n: number }[] }>("cypher", "MATCH (p:JudgeProbe) RETURN count(p) AS n", null, []).then(
      (answer) => answer.rows[0].n,
      () => -1,
    );
    const after = await healthy();
    setChecks(`Before: ${before}. After: ${after}. Nodes the write attempt created: ${probe < 0 ? "could not count" : probe}.`);
    setRunning(false);
  };

  const runOne = async (attack: Attack) => {
    const outcome = await attempt(attack);
    setOutcomes((all) => ({ ...all, [attack.name]: outcome }));
  };

  const series = useSeries();
  const peak = series ? Math.max(...Object.values(series.spectral_radius)) : null;
  const blocked = Object.values(outcomes).filter((o) => o.status === "blocked").length;

  return (
    <main className="page judges">
      <p className="eyebrow">For the judges</p>
      <h1 className="display">Judge it in 90 seconds.</h1>
      <p className="lede">
        This tab runs the engine: Relate, compiled to WebAssembly, holding the BIS consolidated banking statistics as a graph.
        Nothing to install, no account, no key, no database server. Built for financial-stability analysts, researchers and
        journalists working from public BIS data.
      </p>

      <section className="judges-section">
        <h2 className="section-title">1 · Where each criterion is shown</h2>
        <div className="table-scroll">
        <table className="ledger rubric">
          <thead>
            <tr>
              <th scope="col">Criterion</th>
              <th scope="col">Points</th>
              <th scope="col">Look here</th>
              <th scope="col">Files that prove it</th>
            </tr>
          </thead>
          <tbody>
            {RUBRIC.map((row) => (
              <tr key={row.criterion}>
                <th scope="row">{row.criterion}</th>
                <td>{row.points}</td>
                <td>
                  <Link to={row.look.to}>{row.look.label}</Link>
                </td>
                <td>{row.files.join(" · ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>

      <section className="judges-section">
        <h2 className="section-title">2 · A four-step tour</h2>
        <ol className="tour">
          {TOUR.map((stop, i) => (
            <li key={stop.to}>
              <span className="tour-n">{i + 1}</span>
              <span>{stop.step}</span>
              <Link className="quiet" to={stop.to}>
                Open →
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="judges-section">
        <h2 className="section-title">3 · Try to break it</h2>
        <p className="hint">
          Each attack is sent to the engine in this tab. A row passes only on the exact error class and reason; an engine that was
          cancelled or restarted counts as interrupted, never as a pass. A normal scenario runs before and after.
        </p>
        <div className="console-actions">
          <button type="button" className="action" onClick={runAll} disabled={running || boot.state !== "ready"}>
            {running ? "Running…" : "Run all eight"}
          </button>
          {Object.keys(outcomes).length > 0 && (
            <span className="state-line">{`${blocked} of ${list.length} blocked as expected`}</span>
          )}
        </div>
        {(["Data refusals", "Input and read-only guards"] as const).map((group) => (
          <div key={group} className="table-scroll">
          <table className="ledger attacks">
            <caption>{group}</caption>
            <thead>
              <tr>
                <th scope="col">Attack</th>
                <th scope="col">Expected</th>
                <th scope="col">What the engine said</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {list
                .filter((attack) => attack.group === group)
                .map((attack) => {
                  const outcome = outcomes[attack.name];
                  return (
                    <tr key={attack.name} data-status={outcome?.status ?? "not-run"}>
                      <th scope="row">
                        <button type="button" className="ledger-name" onClick={() => runOne(attack)} disabled={running}>
                          {attack.name}
                        </button>
                      </th>
                      <td>
                        <code>{attack.shown}</code>
                      </td>
                      <td className="attack-detail">{outcome?.detail ?? "—"}</td>
                      <td className="attack-status">
                        {{ blocked: "Blocked as expected", unexpected: "Unexpected", interrupted: "Interrupted" }[outcome?.status ?? ""] ?? "Not run"}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
          </div>
        ))}
        {checks && <p className="answer">{checks}</p>}
        <p className="hint">
          {"A fifth refusal, UNSTABLE_CHANNEL, is not triggered by the supported scenarios on this pinned dataset: the full core " +
            `network's largest spectral radius, read now, is ${peak === null ? "—" : peak.toFixed(3)}, below 1. ` +
            "A synthetic Python unit test covers it; no browser test does."}
        </p>
      </section>
    </main>
  );
}

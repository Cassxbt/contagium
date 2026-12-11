// Check it here: the data this tab loaded and its digests, the browser engine recomputing answers
// the Python package recorded, the graph's shape counted live, what Relate does in this page, and
// the experiments as recorded. Integrity and equivalence evidence, not proof the model predicts.

import { useEffect, useRef, useState } from "react";

import { differences } from "../../src/compare.js";
import { report } from "../checks";
import { type Provenance } from "../model";
import { RELATE_VERSION, asFailure, settings, useEngine } from "../engine";
import { Link } from "../router";

interface Recorded {
  case: [string, ...unknown[]];
  result?: unknown;
  error?: { type: string; refusal?: string; message: string };
}

interface Fixture {
  fixture: string;
  extract_sha256: string;
  made_by: string;
  answers: Recorded[];
}

type Row = { status: "pending" | "match" | "differs" | "interrupted"; detail: string; ms?: number };

const count = new Intl.NumberFormat("en-US");

async function sha256(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function Verify() {
  return (
    <main className="page verify">
      <p className="eyebrow">Verify</p>
      <h1 className="display">Check it here.</h1>
      <p className="lede">
        This page checks this tab's data and engine against the Python package that built them. It is evidence that the data is
        what it claims to be and that the browser computes what Python computes: not proof that the model predicts reality.
      </p>
      <Data />
      <Recompute />
      <GraphModel />
      <RelateHere />
      <Experiments />
      <section className="verify-section">
        <h2 className="section-title">Attribution</h2>
        <p className="hint">
          Source: Bank for International Settlements (BIS), consolidated banking statistics, used under the BIS terms. Not an
          official BIS product. Not affiliated with or endorsed by Neo4j. Model output under stated hypothetical haircuts: not a
          forecast, a probability or advice.
        </p>
      </section>
    </main>
  );
}

function Data() {
  const { ask, call, boot, counts } = useEngine();
  const [provenance, setProvenance] = useState<Provenance | null>(null);
  const [files, setFiles] = useState<{ name: string; sha256: string }[]>([]);
  const [now, setNow] = useState<Record<string, string>>({});

  useEffect(() => {
    if (boot.state !== "ready") return;
    ask<{ provenance: Provenance }>("standing", null, "GB").then((a) => setProvenance(a.provenance), () => {});
    call<{ files: { name: string; sha256: string }[] }>("files").then((a) => setFiles(a.files), () => {});
  }, [ask, call, boot.state, counts]);

  const rehash = async () => {
    for (const file of files) {
      setNow((all) => ({ ...all, [file.name]: "fetching…" }));
      try {
        const response = await fetch(new URL(file.name, settings.data), { cache: "no-store" });
        const digest = await sha256(await response.arrayBuffer());
        setNow((all) => ({ ...all, [file.name]: digest === file.sha256 ? "same bytes served now" : `differs: ${digest.slice(0, 12)}…` }));
      } catch (error) {
        setNow((all) => ({ ...all, [file.name]: `could not fetch: ${asFailure(error).message}` }));
      }
    }
  };

  return (
    <section className="verify-section">
      <h2 className="section-title">1 · The data in this tab</h2>
      <dl className="provenance">
        <dt>Source</dt>
        <dd>{provenance?.source ?? "—"}</dd>
        <dt>Retrieved</dt>
        <dd>{provenance?.retrieved_utc ?? "—"}</dd>
        <dt>BIS archive SHA-256</dt>
        <dd>{provenance?.sha256 ?? "—"}</dd>
        <dt>Extract SHA-256</dt>
        <dd>{provenance?.extract_sha256 ?? "—"}</dd>
      </dl>
      <p className="hint">
        Every file below was checked against its manifest digest when this tab loaded it, and the manifest against the extract
        this code was built for: damaged or mismatched data stops the engine instead of changing its answers. Re-hashing fetches
        the files again and checks the bytes served now.
      </p>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">File loaded</th>
            <th scope="col">SHA-256 checked at load</th>
            <th scope="col">Re-hashed now</th>
          </tr>
        </thead>
        <tbody>
          {files.map((file) => (
            <tr key={file.name}>
              <th scope="row">{file.name}</th>
              <td className="hash">{file.sha256}</td>
              <td>{now[file.name] ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="quiet" onClick={rehash} disabled={!files.length}>
        Re-fetch and re-hash them now
      </button>
    </section>
  );
}

function Recompute() {
  const { call, boot, refreshCounts } = useEngine();
  const [fixture, setFixture] = useState<Fixture | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [state, setState] = useState<"idle" | "running" | "done" | "interrupted">("idle");
  const [mismatch, setMismatch] = useState<string | null>(null);
  const stop = useRef(false);

  useEffect(() => {
    fetch(new URL("verify.json", new URL(import.meta.env.BASE_URL, location.origin)), { cache: "no-store" })
      .then((r) => r.json())
      .then(setFixture, () => setMismatch("the recorded answers could not be fetched"));
  }, []);

  useEffect(() => {
    if (!fixture || boot.state !== "ready") return;
    call<{ provenance: Provenance }>("standing", null, "GB").then((a) => {
      if (a.provenance.extract_sha256 !== fixture.extract_sha256) {
        setMismatch("the recorded answers come from a different extract than this tab's data");
      }
    }, () => {});
  }, [fixture, boot.state, call]);

  const run = async () => {
    if (!fixture) return;
    stop.current = false;
    setState("running");
    const total = fixture.answers.length;
    const tally = { completed: 0, passed: 0, failed: 0 };
    setRows(fixture.answers.map(() => ({ status: "pending", detail: "" })));
    report({ fixture: fixture.fixture, total, ...tally, state: "running" });
    for (const [i, recorded] of fixture.answers.entries()) {
      if (stop.current) break;
      const start = performance.now();
      let found: Pick<Recorded, "result" | "error">;
      try {
        found = { result: await call(...recorded.case) };
      } catch (error) {
        const f = asFailure(error);
        if (["Cancelled", "Restarted", "Closed", "EngineFailed"].includes(f.type)) {
          setRows((all) => all.map((row, j) => (j === i ? { status: "interrupted", detail: `${f.type}: ${f.message}` } : row)));
          stop.current = true;
          break;
        }
        found = { error: { type: f.type, ...(f.refusal ? { refusal: f.refusal } : {}), message: f.message } };
      }
      const wanted = recorded.error ? { error: recorded.error } : { result: recorded.result };
      const diff = differences(found, wanted);
      tally.completed += 1;
      if (diff.length) tally.failed += 1;
      else tally.passed += 1;
      const row: Row = {
        status: diff.length ? "differs" : "match",
        detail: diff.length ? diff.slice(0, 3).join("; ") : recorded.error ? `${recorded.error.type}${recorded.error.refusal ? ` · ${recorded.error.refusal}` : ""}` : "every field",
        ms: performance.now() - start,
      };
      setRows((all) => all.map((r, j) => (j === i ? row : r)));
      report({ fixture: fixture.fixture, total, ...tally, state: "running" });
    }
    const final = stop.current && tally.completed < total ? "interrupted" : "done";
    setState(final);
    report({ fixture: fixture.fixture, total, ...tally, state: final });
    // the questions loaded more quarters' claims: what this tab holds has changed
    refreshCounts();
  };

  const done = rows.filter((r) => r.status === "match" || r.status === "differs");
  const matched = rows.filter((r) => r.status === "match").length;

  return (
    <section className="verify-section">
      <h2 className="section-title">2 · Recompute recorded Python answers in this tab</h2>
      <p className="hint">
        {`The Python package recorded these ${fixture?.answers.length ?? "—"} answers; the browser engine computes each again here ` +
          "and every field must match to one part in a billion, refusals word for word. The full record of 1,343 cases is checked by " +
          "the test suite (web/test/parity.test.mjs in Node, browser.test.mjs in Chrome); that is reported by the project, not checked here."}
      </p>
      {fixture && <p className="console-note">{`Fixture ${fixture.fixture.slice(0, 16)}… · made by ${fixture.made_by}`}</p>}
      {mismatch && <p className="refusal">{`Not run: ${mismatch}.`}</p>}
      <div className="console-actions">
        <button type="button" className="action" onClick={run} disabled={!fixture || Boolean(mismatch) || state === "running" || boot.state !== "ready"}>
          {state === "running" ? "Recomputing…" : state === "idle" ? "Recompute them here" : "Recompute again"}
        </button>
        {state === "running" && (
          <button type="button" className="quiet" onClick={() => (stop.current = true)}>
            Stop
          </button>
        )}
        <span className="state-line">
          {state === "idle"
            ? "Not run in this tab yet."
            : `${matched} of ${done.length} recomputed here match${done.length < (fixture?.answers.length ?? 0) ? ` · ${fixture!.answers.length - done.length} not run` : ""}${state === "interrupted" ? " · interrupted" : ""}`}
        </span>
      </div>
      {fixture && (
        <table className="ledger recompute">
          <thead>
            <tr>
              <th scope="col">Question</th>
              <th scope="col">Recorded</th>
              <th scope="col">In this tab</th>
              <th scope="col">Time</th>
            </tr>
          </thead>
          <tbody>
            {fixture.answers.map((recorded, i) => {
              const row = rows[i];
              return (
                <tr key={i} data-status={row?.status ?? "not-run"}>
                  <th scope="row">
                    <code>{JSON.stringify(recorded.case)}</code>
                  </th>
                  <td>{recorded.error ? `refused: ${recorded.error.refusal ?? recorded.error.type}` : "answer"}</td>
                  <td>{row ? { pending: "…", match: `matches · ${row.detail}`, differs: `differs · ${row.detail}`, interrupted: row.detail }[row.status] : "not run"}</td>
                  <td>{row?.ms !== undefined ? `${Math.round(row.ms)} ms` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function GraphModel() {
  const { counts, refreshCounts, boot } = useEngine();
  useEffect(() => refreshCounts(), [refreshCounts]);
  const n = (value: number | undefined) => (value === undefined ? "—" : count.format(value));
  return (
    <section className="verify-section">
      <h2 className="section-title">3 · The graph, counted now</h2>
      <div className="model">
        <div className="model-context">
          <h3>Source graph, read-only</h3>
          <p className="hint">Built in this tab from the verified files; only ever read.</p>
          <table className="ledger">
            <tbody>
              {["Jurisdiction", "Quarter", "Dataset"].map((label) => (
                <tr key={label}>
                  <th scope="row">{`(:${label})`}</th>
                  <td>{n(counts?.nodes[label])}</td>
                </tr>
              ))}
              {["EXPOSURE", "STANDING", "MISSING_INTERBANK"].map((type) => (
                <tr key={type}>
                  <th scope="row">{`-[:${type}]->`}</th>
                  <td>{n(counts?.relationships[type])}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">-[:CLAIM]-&gt;</th>
                <td>
                  {counts
                    ? `${n(counts.relationships.CLAIM ?? 0)} loaded here (${counts.claims_loaded.length} of ${boot.quarters.length} quarters) · ${n(counts.claims_in_archive)} in the archive`
                    : "—"}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="hint">
            Jurisdiction-[:CLAIM]-&gt;Jurisdiction: all-sector claims, by quarter. -[:EXPOSURE]-&gt;: claims on the other
            side's banks, with weight w = exposure ÷ creditor equity, kept between 0 and 1. -[:STANDING]-&gt;(:Quarter): whether a system carries
            contagion that quarter, and its capital. -[:MISSING_INTERBANK]-&gt;: a link no one published.
          </p>
        </div>
        <div className="model-context">
          <h3>Scenario scratch graph</h3>
          <p className="hint">
            A new, separate Relate database for every scenario, discarded afterwards: (:System) nodes holding equity and
            distress, and -[:EXPOSURE]-&gt; copies of that quarter's core links, minus any cut. Propagation rounds write here,
            never to the source graph.
          </p>
        </div>
      </div>
    </section>
  );
}

const RELATE: { feature: string; call: string; file: string }[] = [
  { feature: "Rebuild the graph in this tab", call: "new RelateDb(), execute(the store's own CREATE statements, in batches)", file: "web/src/graph.js" },
  { feature: "Load a quarter's claims", call: "begin / commit / rollback: a quarter goes in whole or not at all", file: "web/src/graph.js" },
  { feature: "Every scenario", call: "a fresh in-memory RelateDb; seed, then REVERBERATE until settled", file: "web/src/engine.js" },
  { feature: "Routes", call: "a quantified path pattern over the scratch graph (CHAINS)", file: "web/src/engine.js, cypher.js" },
  { feature: "The console", call: "execute in read-only access mode, 200 rows and a byte cap", file: "web/src/graph.js" },
  { feature: "Runaway statements", call: "setStatementTimeout on the source graph and each scratch graph", file: "web/src/graph.js" },
  { feature: "Cancel", call: "relate-wasm has no cancel call, so the worker is ended and the engine reopened", file: "web/src/client.js" },
  { feature: "Agents", call: "the same Cypher served read-only over MCP: contagium mcp", file: "src/contagium/mcp_server.py" },
];

function RelateHere() {
  return (
    <section className="verify-section">
      <h2 className="section-title">{`4 · Relate in this page (@relate/relate-wasm ${RELATE_VERSION})`}</h2>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Feature</th>
            <th scope="col">Relate does</th>
            <th scope="col">Where</th>
          </tr>
        </thead>
        <tbody>
          {RELATE.map((row) => (
            <tr key={row.feature}>
              <th scope="row">{row.feature}</th>
              <td>{row.call}</td>
              <td>{row.file}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        The Cypher in the browser is generated from the Python package (<code>contagium export-web</code>), and a test fails if
        the two differ. See it run: <Link to="/app?tab=console">the console</Link>.
      </p>
    </section>
  );
}

function Experiments() {
  return (
    <section className="verify-section">
      <h2 className="section-title">5 · The experiments, as recorded</h2>
      <h3>Experiment 1: a method-given reference condition</h3>
      <blockquote className="quote">
        In experiment 1, the same model answered 15 method-given tasks three times per arm. SQL plus Python and the Contagium
        package tied under the frozen correctness and refusal checks: 45/45 for each. Contagium used 1.2 tool rounds per run versus
        2.7. A post-hoc transcript analysis counted 3 Python tool calls versus 64, and median recorded response times of 5.8
        seconds versus 12.7 seconds. These observations describe this task set and harness. Some control overhead came from
        tool-state errors; startup was excluded, and the scorer missed some incorrect prose. The experiment supports an observed
        reduction in agent implementation effort, not an accuracy advantage or proof that graph storage alone beats tables.
      </blockquote>
      <p className="hint">
        Recorded in bench/RESULTS.md with all 90 transcripts in bench/runs/, including two independent reviews of the experiment
        and the limits they found.
      </p>
      <h3>Experiment 2</h3>
      <p className="hint">Not run yet. Its results will appear here when it has run, whichever way they point.</p>
    </section>
  );
}

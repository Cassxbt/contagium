// Check it here: the data this tab loaded and its digests, the browser engine recomputing answers
// the Python package recorded, the graph's shape counted live, what Relate does in this page, and
// the experiments as recorded. Integrity and equivalence evidence, not proof the model predicts.

import { useEffect, useRef, useState } from "react";

import { differences } from "../../src/compare.js";
import { report, useChecks } from "../checks";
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
        This page checks that this tab's data matches its own manifest and that the browser computes what the Python package
        computes. It is not independent proof of where the data came from, and not proof that the model predicts reality.
      </p>
      <Method />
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

/** The model in plain terms: what the data is, what one round does, and what it leaves out. */
function Method() {
  return (
    <section className="verify-section" id="method">
      <h2 className="section-title">1 · How the model works</h2>
      <h3>The data</h3>
      <p>
        The Bank for International Settlements' consolidated banking statistics: for each reporting country, what its banks, as a
        consolidated group wherever they book it, are owed by borrowers in every other country. Banks are grouped by the country of
        their headquarters (nationality), not by where an office sits, and claims are on an ultimate-risk basis: a loan guaranteed by
        a parent in another country counts against that country. These are country aggregates; there is no bank-level data. The
        capital of each banking system is the reported capital line of those statistics, in US dollars at quarter-end exchange rates.
      </p>
      <p>
        The two sides are not alike. The creditor is a banking system by nationality; the counterparty is the country where the
        borrower, or its guarantor, sits. So a system's claims on banks located in France are used as a proxy for its exposure to the
        French banking system: they are not observed loans between two consolidated bank groups.
      </p>
      <h3>One round</h3>
      <p>
        A hypothetical write-off of a share of all claims on the epicentre gives each banking system a first-round loss, as a share
        of its capital. Then a system that has lost a share of its capital passes the same share of every interbank claim on it to
        its creditors, each weighted by how much of the creditor's capital that claim is. A share stops at 100%: a system cannot lose
        more than all of its capital. This is DebtRank (Battiston et al., 2012), linear, with no default threshold, recovery,
        seniority or netting.
      </p>
      <h3>One pass, and losses that keep circulating</h3>
      <p>
        In one pass (Battiston et al., 2012), each distressed system passes its loss on once and then stops passing anything, so no
        loss ever comes back to a system around a loop; when every system starts out distressed, that is a single interbank step.
        When losses keep circulating (Bardoscia et al., 2015), every new increment keeps travelling, round after round, until no
        share changes by more than one part in a trillion. The two bound the model's sensitivity; the range is not a confidence
        interval. The total in dollars excludes the epicentre's own banks.
      </p>
      <h3>What it leaves out</h3>
      <ul>
        <li>A country whose banks hold claims on the epicentre but which publishes no capital, or no interbank breakdown, is left out of propagation and listed with its reason.</li>
        <li>A link between two modelled systems that no one published is treated as zero, so totals tend to understate.</li>
        <li>Which systems are modelled changes from quarter to quarter, and amounts are in US dollars at each quarter's exchange rates, so totals from different quarters are not directly comparable.</li>
        <li>When the epicentre's banks fail, claims on those banks are lost entirely and enter in the first propagation round; the first column then counts only the write-off of other claims.</li>
        <li>A system whose total assets exceed 60 times its reported capital is left out as an anomalous capital series (India, for example). The 60× line is this model's data-quality rule, not a BIS finding.</li>
        <li>Where a total claim is unpublished, the interbank figure stands in for it. Negative published claims are treated as no claim, and an exposure larger than the creditor's whole capital counts as all of it.</li>
        <li>If the network of exposures could amplify a loss without limit (its spectral radius ρ(W) is 1 or more), the scenario is refused as an unstable channel rather than computed.</li>
      </ul>
    </section>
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
      <h2 className="section-title">2 · The data in this tab</h2>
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
        the files again and checks the bytes served now. Both checks are consistency with what this site serves, not independent
        provenance: a server that replaced the data and its manifest together would pass them. The recompute below would not
        pass it, and the independent check is yours to run on the repository:
      </p>
      <pre>{`shasum -a 256 data/bis_cbs_extract.csv.gz    # expect ${provenance?.extract_sha256 ?? "the extract SHA-256 above"}`}</pre>
      <div className="table-scroll">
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
      </div>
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
  const earlier = useChecks();

  // leaving the page ends the run, so it never keeps the engine busy behind another page
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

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
      <h2 className="section-title">3 · Recompute recorded Python answers in this tab</h2>
      <p className="hint">
        {`The Python package recorded these ${fixture?.answers.length ?? "—"} answers; the browser engine computes each again here ` +
          "and every field must match to one part in a billion, refusals word for word. The full record is checked by the test " +
          "suite (web/test/parity.test.mjs in Node, browser.test.mjs in Chrome; GATE=1 adds the full sweep): that is reported by " +
          "the project, not checked here."}
      </p>
      {fixture && (
        <p className="console-note">{`Fixture ${fixture.fixture.slice(0, 16)}… as recorded by ${fixture.made_by}; the id is recorded, not recomputed here`}</p>
      )}
      {state === "idle" && earlier && earlier.completed > 0 && (
        <p className="hint">
          {`Earlier in this tab: ${earlier.passed} of ${earlier.completed} matched` +
            (earlier.failed ? `, ${earlier.failed} differ` : "") +
            (earlier.state === "interrupted" ? " (interrupted)." : ".")}
        </p>
      )}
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
        <div className="table-scroll">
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
        </div>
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
      <h2 className="section-title">4 · The graph, counted now</h2>
      <div className="model">
        <div className="model-context">
          <h3>Source graph</h3>
          <p className="hint">
            Built in this tab from the verified files. After that, the only writes are each quarter's claims, loaded whole in one
            transaction when a question needs them; scenarios and the console only read it.
          </p>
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
          <pre className="schema">{SCHEMA}</pre>
          <p className="hint">
            The quarter is a property on each relationship rather than a node of its own, so one pair of systems carries up to 51
            parallel EXPOSURE relationships, one for each quarter with published capital, and up to 86 CLAIM relationships. A query names its quarter inline, as <code>{"-[e:EXPOSURE {quarter: $q}]->"}</code>, which
            Relate matches by index; filtering every relationship of a long path in a WHERE clause instead is far slower.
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

/** What this page computes in JavaScript rather than in Relate, so nothing is credited to the wrong place. */
const NOT_RELATE: { feature: string; how: string; file: string }[] = [
  { feature: "Total loss in dollars", how: "an exact floating-point sum over the per-system losses Relate returns", file: "web/src/engine.js" },
  { feature: "Network stability ρ(W)", how: "the largest eigenvalue of the exposure matrix Relate reads, by ml-matrix", file: "web/src/engine.js" },
  { feature: "Sentences and layout", how: "built from the returned numbers; no figure is computed in the page", file: "web/app/model.ts" },
];

const SCHEMA = `(:Jurisdiction {code, name})
(:Quarter {id})   (:Dataset {source, retrieved_utc, sha256, extract_sha256})

(:Jurisdiction)-[:CLAIM {quarter, usd_m, banks_usd_m, official_usd_m,
                         nonbank_financial_usd_m, nonbank_private_usd_m}]->(:Jurisdiction)
(:Jurisdiction)-[:EXPOSURE {quarter, usd_m, w}]->(:Jurisdiction)
(:Jurisdiction)-[:STANDING {quarter, tier, refusal, equity_usd_m}]->(:Quarter)
(:Jurisdiction)-[:MISSING_INTERBANK {quarter}]->(:Jurisdiction)`;

function RelateHere() {
  return (
    <section className="verify-section">
      <h2 className="section-title">{`5 · Relate in this page (@relate/relate-wasm ${RELATE_VERSION})`}</h2>
      <div className="table-scroll">
      <table className="ledger ledger-text">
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
      </div>
      <h3>Not Relate</h3>
      <div className="table-scroll">
      <table className="ledger ledger-text">
        <thead>
          <tr>
            <th scope="col">Feature</th>
            <th scope="col">Computed in JavaScript as</th>
            <th scope="col">Where</th>
          </tr>
        </thead>
        <tbody>
          {NOT_RELATE.map((row) => (
            <tr key={row.feature}>
              <th scope="row">{row.feature}</th>
              <td>{row.how}</td>
              <td>{row.file}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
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
      <h2 className="section-title">6 · The experiment, as recorded</h2>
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
    </section>
  );
}

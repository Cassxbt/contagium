// Cypher a reader types, run read-only against the source graph in this tab. Claims are loaded a
// quarter at a time, so the console says exactly which quarters' claims a query could see.

import { useState } from "react";

import { READ_LIMITS } from "../../src/cypher.js";
import { asFailure, useEngine } from "../engine";

const EXAMPLES: { label: string; cypher: string; params: string; scope: string[] }[] = [
  {
    label: "Routes into the UK through one system",
    cypher:
      "MATCH (gb:Jurisdiction {code: 'GB'})-[e:EXPOSURE {quarter: $q}]->(mid:Jurisdiction)\n" +
      "      -[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: 'IT'})\n" +
      "WHERE c.usd_m IS NOT NULL\n" +
      "RETURN mid.code AS through, e.usd_m AS uk_interbank_usd_m, c.usd_m AS claims_on_italy_usd_m\n" +
      "ORDER BY e.w * c.usd_m DESC LIMIT 5",
    params: '{"q": "2026-Q2"}',
    scope: ["2026-Q2"],
  },
  {
    label: "Direct lookup: the UK's claims on Italy",
    cypher:
      "MATCH (:Jurisdiction {code: 'GB'})-[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: 'IT'})\n" +
      "RETURN c.usd_m AS all_claims_usd_m, c.banks_usd_m AS on_banks_usd_m",
    params: '{"q": "2026-Q2"}',
    scope: ["2026-Q2"],
  },
  {
    label: "Who withholds capital, and why",
    cypher:
      "MATCH (j:Jurisdiction)-[s:STANDING {quarter: $q}]->()\nWHERE s.tier <> 'core'\n" +
      "RETURN s.refusal AS refusal, collect(j.code) AS systems ORDER BY refusal",
    params: '{"q": "2026-Q2"}',
    scope: [],
  },
  {
    label: "Try to write (refused)",
    cypher: "CREATE (:Probe {by: 'a reader'}) RETURN 1",
    params: "",
    scope: [],
  },
];

interface Answer {
  rows: Record<string, unknown>[];
  truncated: boolean;
  claims_loaded: string[];
  claims_complete: boolean;
}

const show = (value: unknown) => (typeof value === "object" && value !== null ? JSON.stringify(value) : String(value));

export function Console({ quarters, initial }: { quarters: string[]; initial?: { cypher: string; params: string } }) {
  const { call, cancel, refreshCounts } = useEngine();
  const [cypher, setCypher] = useState(initial?.cypher ?? EXAMPLES[0].cypher);
  const [params, setParams] = useState(initial?.params ?? EXAMPLES[0].params);
  const [scope, setScope] = useState<string[]>(initial ? [] : EXAMPLES[0].scope);
  const [adding, setAdding] = useState(quarters.at(-1) ?? "");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ answer?: Answer; error?: string; unloaded?: string[]; ms: number } | null>(null);

  const run = async () => {
    let parsed: Record<string, unknown> | null = null;
    if (params.trim()) {
      try {
        parsed = JSON.parse(params);
      } catch {
        setResult({ error: "Parameters are not valid JSON", ms: 0 });
        return;
      }
    }
    setRunning(true);
    const start = performance.now();
    try {
      const answer = await call<Answer>("cypher", cypher, parsed, scope);
      // A quarter named in the parameters whose claims are not loaded reads as no claims, not as zero.
      const named = Object.values(parsed ?? {}).filter((v): v is string => typeof v === "string" && /^\d{4}-Q[1-4]$/.test(v));
      const unloaded = /CLAIM/.test(cypher) && !answer.claims_complete ? named.filter((q) => !answer.claims_loaded.includes(q)) : [];
      setResult({ answer, unloaded, ms: performance.now() - start });
    } catch (error) {
      const failure = asFailure(error);
      setResult({ error: `${failure.type}: ${failure.message}`, ms: performance.now() - start });
    } finally {
      setRunning(false);
      refreshCounts();
    }
  };

  const columns = result?.answer?.rows.length ? Object.keys(result.answer.rows[0]) : [];

  return (
    <div className="console">
      <div className="console-examples">
        {EXAMPLES.map((example) => (
          <button
            key={example.label}
            type="button"
            className="quiet"
            onClick={() => {
              setCypher(example.cypher);
              setParams(example.params);
              setScope(example.scope);
            }}
          >
            {example.label}
          </button>
        ))}
      </div>
      <label className="console-label" htmlFor="cypher">
        Cypher, read-only
      </label>
      <textarea
        id="cypher"
        value={cypher}
        spellCheck={false}
        rows={6}
        onChange={(event) => setCypher(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") run();
        }}
      />
      <label className="console-label" htmlFor="params">
        Parameters (JSON)
      </label>
      <input id="params" value={params} spellCheck={false} onChange={(event) => setParams(event.target.value)} />
      <div className="console-scope">
        <span className="console-label">Load claims for</span>
        {scope.length === quarters.length && quarters.length > 0 ? (
          <button type="button" className="chip" onClick={() => setScope([])}>
            {`all ${quarters.length} quarters ×`}
          </button>
        ) : (
          scope.map((quarter) => (
            <button key={quarter} type="button" className="chip" onClick={() => setScope(scope.filter((q) => q !== quarter))}>
              {`${quarter} ×`}
            </button>
          ))
        )}
        <select value={adding} onChange={(event) => setAdding(event.target.value)} aria-label="Quarter to load">
          {quarters.map((quarter) => (
            <option key={quarter}>{quarter}</option>
          ))}
        </select>
        <button type="button" className="quiet" onClick={() => adding && !scope.includes(adding) && setScope([...scope, adding])}>
          Add
        </button>
        <button type="button" className="quiet" onClick={() => setScope([...quarters])}>
          {`Load all ${quarters.length}`}
        </button>
      </div>
      <p className="console-note">
        {`Scope loads those quarters' claims; it does not filter. Add a quarter predicate to restrict a query. ` +
          `Other relationship types cover every quarter. At most ${READ_LIMITS.MAX_ROWS} rows and ` +
          `${(READ_LIMITS.MAX_BYTES / 1_000_000).toFixed(0)} MB per answer.`}
      </p>
      <div className="console-actions">
        <button type="button" className="action" onClick={run} disabled={running}>
          {running ? "Running…" : "Run (⌘↵)"}
        </button>
        {running && (
          <button type="button" className="quiet" onClick={() => cancel()}>
            Cancel and restart the engine
          </button>
        )}
      </div>
      {result?.error && <p className="refusal">{result.error}</p>}
      {result?.answer && (
        <div className="console-result">
          <p className="console-note">
            {`${result.answer.rows.length} row${result.answer.rows.length === 1 ? "" : "s"}` +
              (result.answer.truncated ? ` (cut at ${READ_LIMITS.MAX_ROWS})` : "") +
              ` · ${Math.round(result.ms)} ms · claims loaded: ` +
              (result.answer.claims_complete ? "all quarters" : result.answer.claims_loaded.join(", ") || "none")}
          </p>
          {result.unloaded?.length ? (
            <p className="refusal">
              {`The claims for ${result.unloaded.join(", ")} are not loaded in this tab, so this query could not see them. ` +
                "Add the quarter under “Load claims for” and run it again."}
            </p>
          ) : null}
          {columns.length > 0 && (
            <div className="table-scroll">
              <table className="ledger">
                <thead>
                  <tr>
                    {columns.map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.answer.rows.map((row, i) => (
                    <tr key={i}>
                      {columns.map((column) => (
                        <td key={column}>{show(row[column])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

<div align="center">

<img src="assets/cover.png" alt="Contagium: look past the direct hit" width="100%" />

&nbsp;

[![Live](https://img.shields.io/badge/live-contagium--live.vercel.app-b4321f)](https://contagium-live.vercel.app)
![Relate](https://img.shields.io/badge/Relate-1.6.0%20·%20Python%20%2B%20WASM%20%2B%20MCP-2a110c)
![Tests](https://img.shields.io/badge/tests-147%20Python%20·%2070%20web%20passing-10b981)
![Parity](https://img.shields.io/badge/browser%20%3D%20Python-1%2C384%20cases-10b981)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

### Shock one country's banks, and Relate traces where the loss travels next: route by route, in your browser.

UK banks look 1.9% exposed when 30% of all claims on Italy are written off. Once the loss passes between banking systems, they lose **25.5%** of their capital, mostly through France. Direct exposure tables can't show that. **Contagium** builds the cross-border banking network from public Bank for International Settlements data as a **Relate** graph. Relate traverses it: who loses, by which route, and what changes if one link is removed. Where the data cannot support an answer, Contagium refuses with a named reason.

**[ Open it live ↗ ](https://contagium-live.vercel.app)** · **[ Judge it in 90 seconds ↗ ](https://contagium-live.vercel.app/judges)** · **[ Verify it in your tab ↗ ](https://contagium-live.vercel.app/verify)** · **[ Run it locally ](#setup-and-run)**

</div>

## ▶ Demo

**Live, zero install:** https://contagium-live.vercel.app. Relate, compiled to WebAssembly, runs every Cypher statement in your own browser tab. No server, account or key is needed.

The story follows one scenario. Write off 30% of all claims on Italy, and the UK looks safe on its direct claims. Then the loss comes back through France. Remove one link and the UK's loss falls from 25.5% to 7.0%, while the direct loss stays the same. Ask about 2008, and the engine refuses, because no capital was published then, yet the claims stay readable. Every figure on screen carries the Python command that reproduces it.

*The 2-minute video walkthrough is linked here at submission.*

## Contents

- [Judge it in 90 seconds](#judge-it-in-90-seconds)
- [Use case](#use-case)
- [How it uses Relate](#how-it-uses-relate)
- [What it computes](#what-it-computes)
- [Refusals, next to the answers](#refusals-next-to-the-answers)
- [Setup and run](#setup-and-run)
- [Where the data lives](#where-the-data-lives)
- [Verification](#verification)
- [What's real, and what is simplified](#whats-real-and-what-is-simplified)
- [Architecture and project layout](#architecture-and-project-layout)
- [Tools, AI use and attribution](#tools-ai-use-and-attribution)

## Judge it in 90 seconds

| Step | Open | What you should see |
|---|---|---|
| 1. The answer | [`/`](https://contagium-live.vercel.app) | The header reads LIVE. Then **1.9% → 25.5%** for UK banks, the route through France, and "Relate ran 178 Cypher statements in this tab". |
| 2. Remove one link | Press *Remove the United Kingdom's interbank claims on France* | Total $731.0 bn → $535.3 bn (−$195.7 bn). UK 25.5% → 7.0%. Direct loss unchanged at $289.8 bn. |
| 3. Try to break it | [`/judges`](https://contagium-live.vercel.app/judges) → *Run all eight* | 8 of 8 attacks blocked with the exact error, a normal scenario before and after, and 0 nodes written. |
| 4. Check it | [`/verify`](https://contagium-live.vercel.app/verify) → *Recompute them here* | 17 of 17 recorded Python answers recomputed in your tab, to one part in a billion. |
| 5. Ask it yourself | [`/app?tab=console`](https://contagium-live.vercel.app/app?tab=console#panel-console) | Read-only Cypher against the same graph. Writes are refused, and runaway queries time out. |

## Use case

**The problem.** A country's banks can look safe on their direct claims and still be hit hard, because they lend to banks that are exposed. Direct exposure tables can't show that second hop, or the third. When Italy is the shock, the useful question is not "who lends to Italy?" but **"whose capital does a loss on Italy reach, by which route, and what if one route were closed?"**

Most exposure tools answer the easier question: *who holds claims on this country?* Contagium answers the harder one: **where does the loss go next, and how much of it arrives secondhand?**

**Who it is for.** Financial-stability analysts, researchers and journalists who work from public data, without supervisory bank-level data. They can:
- pick a quarter, an epicentre and a write-off;
- read which banking systems lose capital, directly and after propagation;
- see the routes the loss takes;
- remove a link and see what changes;
- copy a citation, download the result, or reproduce it in Python.

**What it is not.** It is not a forecast, a probability or advice. It is a conditional model over country aggregates: the method and its limits are on [`/verify#method`](https://contagium-live.vercel.app/verify#method).

## How it uses Relate

> **How are we using Relate, and why?** The network of exposures between banking systems *is* a graph. A loss moves along `EXPOSURE` relationships, and the answer is a path, a cycle or a fixed point over them. Relate holds that graph in one committed file. It also gives every scenario its own scratch graph to propagate in, and it runs in the browser, so a judge can run the whole model with nothing installed.

### Mode

| Where | Mode | Why this mode |
|---|---|---|
| The persistent store | **Single file**: [`data/contagium.rl`](data/contagium.rl), 45 MB, committed | It is one portable file a judge can open and query, and it ships in git. The engine opens it `read_only=True`, so no scenario can alter it. |
| Each scenario | **In memory**: a fresh scratch database per scenario, discarded afterwards | Propagation writes distress onto nodes round after round. Those writes belong to one what-if, never to the source data. Removing a link is a `DELETE` in the scratch graph only. |
| The browser | **In memory**, in `@relate/relate-wasm` inside a Web Worker | The browser rebuilds the same graph from files exported from the store and checked against a SHA-256 manifest. A first visit downloads about 4 MB rather than 45 MB, and each quarter's claims load in one transaction when a question needs them. |

### What the graph models

These counts come from `contagium build`, and the page re-counts them live on [`/verify`](https://contagium-live.vercel.app/verify):

| Element | Count | Meaning |
|---|---|---|
| `(:Jurisdiction {code, name})` | 221 | A country, or a banking system by nationality |
| `(:Quarter {id})` | 86 | 2005-Q1 to 2026-Q2 |
| `(:Dataset)` | 1 | Provenance: source URL, archive and extract SHA-256 |
| `-[:CLAIM {quarter, usd_m, banks_usd_m, official_usd_m, …}]->` | 187,545 | What one system's banks are owed by borrowers in another country, by sector |
| `-[:EXPOSURE {quarter, usd_m, w}]->` | 11,423 | Claims on the other country's banks; `w` = exposure ÷ creditor capital, capped at 1 |
| `-[:STANDING {quarter, tier, refusal, equity_usd_m}]->(:Quarter)` | 2,326 | Whether a system can carry contagion that quarter, and if not, the named reason |
| `-[:MISSING_INTERBANK {quarter}]->` | 1,511 | A link between modelled systems that no one published |

The quarter is a property on each relationship. One pair of systems carries up to 51 parallel `EXPOSURE` relationships (one per quarter with published capital) and up to 86 `CLAIM` relationships. Queries name the quarter inline, as `-[e:EXPOSURE {quarter: $q}]->`.

### The Relate features that carry the use case

| Relate does | Where it is used | File |
|---|---|---|
| Embedded Python, single file, read-only | The engine's source graph | [`src/contagium/engine.py`](src/contagium/engine.py) |
| In-memory databases | One scratch graph per scenario: seed, then propagate until no share moves more than 1e-12 | [`src/contagium/engine.py`](src/contagium/engine.py), [`web/src/engine.js`](web/src/engine.js) |
| Quantified path pattern `((:System)-[es:EXPOSURE]->(:System)){0,3}` | Routes into a target, with no system visited twice | `CHAINS` in [`engine.py`](src/contagium/engine.py) |
| Cycle match | Three-way loops of exposure and their loop gain | `CYCLES` |
| WebAssembly, in a Web Worker | The whole engine, in the judge's tab | [`web/src/worker.js`](web/src/worker.js), [`web/src/graph.js`](web/src/graph.js) |
| Transactions (`begin`/`commit`/`rollback`) | A quarter's claims load whole or not at all | [`web/src/graph.js`](web/src/graph.js) |
| Read-only access mode, row and byte caps | The console: a judge's Cypher can read, never write | [`web/src/graph.js`](web/src/graph.js) |
| `setStatementTimeout` | A runaway query stops at 10 s and the engine survives | [`web/src/graph.js`](web/src/graph.js) |
| The same Cypher served to agents | A read-only MCP server (stdio) over the store: `contagium mcp` | [`src/contagium/mcp_server.py`](src/contagium/mcp_server.py) |

The browser's Cypher is generated from the Python package (`contagium export-web` writes [`web/src/cypher.js`](web/src/cypher.js)), and a test fails if the two differ. The page counts every statement Relate runs for an answer and lists each one, with its text, under *How this was computed*.

**Without Relate,** there are no named routes, no per-scenario what-if graph, no refusal relationships to query, and nothing runs in the browser. A numpy matrix can compute the same totals, and does: it is the test oracle, [`src/contagium/oracle.py`](src/contagium/oracle.py). What the graph adds is the routes, the counterfactual, the reasons, and a model a judge can query.

## What it computes

1. **Seed.** `FIRST_ROUND` reads, from the source graph, every modelled system's claims on the epicentre and turns the write-off into a first-round loss, as a share of each system's capital.
2. **Copy.** The quarter's core network goes into a fresh scratch graph as `(:System)` nodes and `EXPOSURE` copies, minus any link the reader removed.
3. **Propagate.** `REVERBERATE` runs round after round. A system that has lost a share of its capital passes that share of every interbank claim on it to its creditors, weighted by how much of each creditor's capital that claim is, and capped at 100%. This is DebtRank: one pass (Battiston et al., 2012), and losses that keep circulating (Bardoscia et al., 2015). The two bound the model's sensitivity.
4. **Trace.** `CHAINS` returns the strongest routes into the system whose loss grows most after propagation. For Italy at 30% in 2026-Q2:

   ```text
   $ contagium chains IT --quarter 2026-Q2 --shock 0.3 --target GB --top 3
     GB > FR > IT             +11.91%
     GB > IT                  +1.87%
     GB > DE > IT             +1.04%
   ```
5. **Account.** Every answer lists what it leaves out: the countries outside the model and why, the unpublished links, and reading notes that travel with the numbers.

## Refusals, next to the answers

A refusal is a result, with a code, a reason and the data behind it, stored as `STANDING` relationships in the graph:

| Code | When | Live example |
|---|---|---|
| `UNREPORTED_CAPITAL` | No capital published for that system or quarter | 2008-Q3: "the BIS capital series begins in 2013-Q4", yet its 1,976 claims stay queryable |
| `NON_REPORTER` | The system does not report to the BIS | Failing China's banks |
| `MISSING_INTERBANK_BREAKDOWN` | Claims published, but not the interbank split | The Netherlands: a direct share of 6.9% is known, but it is not propagated |
| `ANOMALOUS_CAPITAL_SERIES` | Assets above 60× reported capital, this model's data-quality rule | India |
| `UNSTABLE_CHANNEL` | The exposure network could amplify without limit (ρ(W) ≥ 1) | Not triggered on this dataset; the peak ρ(W) is 0.599 (2014-Q1) |

[`/judges`](https://contagium-live.vercel.app/judges) sends eight attacks to the engine in your tab:
- five data refusals;
- a write, refused by read-only mode;
- an invalid haircut;
- a runaway query, stopped by the timeout.

A row passes only on the exact error class and reason, and a normal scenario must answer identically before and after.

<img src="assets/judges.png" alt="Eight attacks, eight named refusals, zero nodes written" width="100%" />

## Setup and run

**Nothing to install:** open https://contagium-live.vercel.app.

**Locally**, with Python 3.10+ (the store is committed, so no download is needed):

```bash
git clone https://github.com/Cassxbt/contagium && cd contagium
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"           # relate-db==1.6.0 is pinned
contagium run IT --quarter 2026-Q2 --shock 0.3
#   first round    $289.8B
#   with contagion $487.6B to $731.0B
#   GB       1.87%       16.10%         25.53%   (direct, single pass, reverberating)
contagium chains IT --quarter 2026-Q2 --shock 0.3 --target GB --sever GB:FR
contagium run IT --quarter 2008-Q3 --shock 0.3      # refused: UNREPORTED_CAPITAL
contagium standing JP --quarter 2026-Q2             # refused (UNREPORTED_CAPITAL)
pytest                                              # 147 passed
```

Use the editable install (`-e`): the package finds the committed store relative to the repository.

**Open the store yourself:**

```python
import relate
db = relate.connect("data/contagium.rl", read_only=True)
db.execute("""MATCH (:Jurisdiction {code: 'GB'})-[e:EXPOSURE {quarter: '2026-Q2'}]->(b:Jurisdiction)
              RETURN b.code AS debtor, e.usd_m AS usd_m ORDER BY e.usd_m DESC LIMIT 3""").fetchall()
# [{'debtor': 'FR', 'usd_m': 255247.0}, {'debtor': 'DE', 'usd_m': 77176.0}, {'debtor': 'US', 'usd_m': 63503.0}]
```

**For agents:** `contagium mcp` serves the store read-only over MCP (stdio). Its tools are:
- `get_schema`
- `read_cypher`
- `run_scenario`
- `explain_chains`
- `exposure_loops`
- `stability`
- `standing`

**The site**, with Node 22:

```bash
contagium export-web          # writes web/public/data and web/src/cypher.js from the store
python web/test/expected.py   # records the Python answers the browser must match (about 2 min)
cd web && npm ci
npm run dev                   # http://localhost:5173
npm test                      # 70 tests, incl. browser = Python parity
```

**Rebuild the store** from the committed extract: `contagium build` takes about 8 s. The rebuilt file has the same counts; its bytes differ from run to run, so compare the counts, not a file hash. `contagium fetch` downloads whatever the BIS publishes today and **replaces** the pinned extract and `data/SOURCE.json`, recording the new hashes. A newer BIS release changes the figures, so skip it to reproduce this README.

**Keys.** Nothing above needs one. Only the optional agent benchmark in [`bench/`](bench) calls an LLM. It takes any Anthropic-compatible endpoint, set in `.env` (see [`.env.example`](.env.example)), with the model `claude-sonnet-5-5` by default.

## Where the data lives

| Path | What it is |
|---|---|
| [`data/contagium.rl`](data/contagium.rl) | The Relate store, single file, committed. 221 jurisdictions, 86 quarters, 187,545 claims |
| [`data/bis_cbs_extract.csv.gz`](data/bis_cbs_extract.csv.gz) | The slice of the BIS consolidated banking statistics the store is built from (SHA-256 `aedc9970…`) |
| [`data/SOURCE.json`](data/SOURCE.json) | Source URL, retrieval time, archive SHA-256 `52d477da…`, extract SHA-256 and attribution |
| [`data/names.json`](data/names.json) | Country names |
| `web/public/data/` | Generated by `contagium export-web` for the site: `graph.json`, one claims file per quarter, and a SHA-256 manifest the browser checks before it trusts a byte |

**Source:** Bank for International Settlements, [consolidated banking statistics](https://data.bis.org/static/bulk/WS_CBS_PUB_csv_col.zip) (`WS_CBS_PUB_csv_col.csv`), retrieved 2026-12-10.
- Banks are grouped by nationality, consolidated.
- Claims are on an ultimate-risk (guarantor) basis.
- Amounts are in USD millions.
- Not an official BIS product.

## Verification

| Check | Result | Run it |
|---|---|---|
| Python package | 147 tests passed (13 slow benchmark tests deselected), ruff clean | `pytest` |
| Site and browser engine | 70 tests passed. They cover every figure on the opening screen against Python, one complete answer per frame during a change, the stacked story on phones, no sideways scroll at 390 px, and the keyboard path to the cut | `cd web && npm test` |
| Browser engine = Python | **1,384 recorded cases** match within 1e-9, refusals word for word, in Node and in real Chrome | `python web/test/expected.py --gate && GATE=1 npm test` |
| In the judge's own tab | 17 recorded answers recomputed live | [`/verify`](https://contagium-live.vercel.app/verify) |
| Data integrity | Every file is checked against its manifest digest when the tab loads it. Damaged data stops the engine with `IntegrityError` and never changes an answer | [`/verify`](https://contagium-live.vercel.app/verify) |
| Model vs reference | DebtRank in Cypher matches an independent numpy implementation | [`tests/`](tests), [`oracle.py`](src/contagium/oracle.py) |

**The agent benchmark, experiment 1.** It was pre-registered and frozen at `f3731ee`: 15 questions × 2 arms × 3 runs, with `claude-sonnet-5-5`. Results in [`bench/RESULTS.md`](bench/RESULTS.md), all 90 transcripts in [`bench/runs/`](bench/runs).

> Given the method, SQL plus Python and the Contagium package **tied** on correctness and refusals: 45/45 each. The difference was in how the answer was reached: 1.2 tool rounds per run versus 2.7, 3 Python scripts written versus 64, and a median of 5.8 s versus 12.7 s. This supports an observed reduction in agent implementation effort, not an accuracy advantage, and not proof that graph storage alone beats tables.

## What's real, and what is simplified

| Capability | Status |
|---|---|
| Data | **Real.** Public BIS statistics, pinned by SHA-256, with every refusal traceable to a missing series |
| Engine | **Real.** Relate 1.6.0 runs every scenario, in Python and in the browser. Totals and ρ(W) are computed in code from what Relate returns, and the page says which is which |
| Live site | **Real.** Static files on Vercel; all computation happens in the visitor's tab |
| The banking systems | **Simplified.** Country aggregates by nationality, not individual banks. Claims on a country's banks stand in for exposure to its banking system |
| The model | **Simplified.** Linear DebtRank, with no default threshold, recovery, seniority or netting. A share stops at 100% of capital |
| Unpublished links | **Simplified.** Treated as zero, so totals tend to understate |
| Comparing quarters | **Limited.** The set of modelled systems changes by quarter, and amounts are in USD at each quarter's exchange rates |
| A second, model-free agent experiment | **Not run.** Only experiment 1 is reported |

## Architecture and project layout

```mermaid
flowchart LR
  subgraph Build["Python · build once"]
    BIS["BIS archive<br/>SHA-256 pinned"] --> X["extract.csv.gz"] --> B["contagium build"] --> RL[("data/contagium.rl<br/>Relate single file")]
  end
  subgraph Engine["Python · per question"]
    RL -->|read_only| E["Engine: FIRST_ROUND, CHAINS, STANDING"] --> S[("scratch graph<br/>in memory")]
    S -->|REVERBERATE until settled| R["answer + coverage + refusals"]
    RL --> M["contagium mcp<br/>read-only, for agents"]
  end
  subgraph Browser["Browser · zero install"]
    RL -->|export-web + manifest| J["graph.json, claims/*.json"] --> W["Relate WASM<br/>in a Web Worker"] --> UI["story · instrument · judges · verify"]
  end
```

```text
src/contagium/   engine.py (the Cypher), store.py (build), bis.py, tiers.py (refusals), oracle.py (numpy reference),
                 results.py, cli.py, mcp_server.py, web.py (export-web)
tests/           the Python suite
web/src/         the browser engine: graph.js, engine.js, worker.js, client.js, cypher.js (generated)
web/app/         the site: React 19, Vite, TypeScript
web/test/        parity, client, model, URL and built-site tests
bench/           experiment 1: task, pre-registration, scorer, runs, results
data/            the store, the extract, provenance
```

## Tools, AI use and attribution

- **Relate capabilities used:**
  - `relate-db` 1.6.0, embedded in Python: single-file store, read-only mode, in-memory scratch databases.
  - `@relate/relate-wasm` 1.6.0, in the browser: Web Worker, transactions, read-only access mode, statement timeout.
  - Cypher 25 quantified path patterns.
  - An MCP server over the store.
- **Third-party tools:** numpy (reference oracle), the `mcp` Python SDK, React, Vite, TypeScript, ml-matrix (the stability measure ρ(W)), playwright-core with Chrome for Testing (tests), and Vercel (hosting). Fonts: Bodoni Moda, DM Sans and JetBrains Mono, via Fontsource.
- **AI use:**
  - The project was built with substantial help from AI coding agents. Claude Code (Anthropic) wrote most of the code under the author's direction.
  - Google Gemini (via Antigravity) and other AI models checked the work independently, and Claude models ran stress tests as judge and user personas.
  - Experiment 1 used `claude-sonnet-5-5` as the agent under test.
  - Every figure in this README was produced by the code above and checked against it.
- **Data:** Source: Bank for International Settlements (BIS), consolidated banking statistics. Not an official BIS product. Model output under stated hypothetical write-offs: not a forecast, a probability or advice.

Built for the **Relate by Neo4j Hackathon** by [cassxbt](https://github.com/Cassxbt). Not affiliated with or endorsed by Neo4j. [MIT](LICENSE).

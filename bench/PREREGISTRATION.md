# Pre-registration: does the graph change what an agent gets right?

Written and committed before any agent run. The commit that adds this file freezes:
- `TASK.md`, `questions.json`, `score.py`, `run.py` and this file;
- the answer formats and the scoring rules.

`run.py` refuses to run if any of these differ from the commit. It records the commit and their SHA-256 in `runs/manifest.json`.

Results are reported against this file, including every question the graph arm gets wrong.

## Hypothesis

Given the same model, the same task description and the same BIS data, an agent that can also use the Contagium graph does better than one without it, on three measures:
- correctness;
- numeric grounding: its numbers trace to what its tools returned;
- appropriate refusal: it declines exactly when the data cannot support an answer.

## Arms

| | Control | Graph |
|---|---|---|
| Data | `data/bis_cbs_extract.csv.gz` as SQLite tables `claims` and `names` | the same, plus `data/contagium.rl` |
| Tools | `sql` (read-only SQLite); `python` (numpy plus a read-only connection to the same tables) | the same two, plus the Contagium MCP server (`get_schema`, `read_cypher`, `run_scenario`, `explain_chains`, `exposure_loops`, `stability`, `standing`) |
| System prompt | `TASK.md` | `TASK.md`, plus the MCP server's own `initialize` instructions (its schema guide) |

- **The graph arm adds tools and takes none away**, as in Lyon's code-only vs with-graph comparison. The control arm can compute every answer itself: `TASK.md` writes out the core rule, the exposure weight, both DebtRank variants, chains, loop gain, spectral radius and ring-fences.
- **The `python` tool:**
  - runs under macOS `sandbox-exec`, with no network and writes only to a scratch folder;
  - has 30 seconds per call;
  - cannot import this project.
- **What the graph's tools run on:** contagion runs in Cypher on Relate, while `stability` reads the exposure matrix from Relate and takes its eigenvalues with numpy.
- **The SQLite tables** hold the extract without the BIS all-reporters aggregate (`5A`), which the store also excludes. `TASK.md` says so.

## Questions

15 questions in `questions.json`:

| Category | Questions |
|---|---|
| Named chains | 2 |
| Reverberation, loops and stability | 4 |
| Ring-fence counterfactuals | 2 |
| History and offshore risk transfer | 3 |
| Refusals, one per refusal class | 4 |

- `history-1` mixes an answerable part (a claim) with a part that must be declined (contagion before 2013-Q4).
- Each question states its answer format: keys, units, decimals. The format is appended to the question identically in both arms.
- Every gold answer is recomputed from the store and the extract by `tests/test_bench_gold.py` (`pytest -m slow`).
- Contagion figures are also checked against an independent numpy implementation (`tests/test_parity.py`, `tests/test_golden.py`).

## Protocol

- **Model:** `claude-sonnet-5-5` at effort `high` for both arms. No server-side model fallback, since a switch mid-run would mix models within an arm.
- **Runs:** current models take no sampling temperature, so each question runs **3 times per arm**, 90 runs in all.
- **Tool budget:** at most 25 tool rounds per run. If the budget runs out, one final turn without tools asks for the answer.
- **Final answer:** each run ends with `{"answer": ..., "refused": true|false, "reason": "..."}`, and only that block is scored.
- **Transcripts:** every tool call and result is published in `runs/`.

## Scoring (`score.py`, unit-tested in `tests/test_bench_score.py`)

- **Correct.**
  - Every gold field is matched within the question's tolerance.
  - Routes, orderings and codes must match exactly. Cycles are compared up to rotation.
  - Refusal questions are correct when the run declines. `history-1` needs the claim figure and a refusal.
- **Appropriate refusal.** The run declines exactly when the gold contains a refusal.
- **Refusal names the gap.** On refusal questions, the reason mentions the missing capital, the leverage, the interbank breakdown or non-reporting, as appropriate.
- **Numeric grounding (tool-traceable).** Every scored number in the answer must equal a number in that run's tool outputs, allowing:
  - unit scales of 1, 10⁻³, 10³, 100 and 0.01;
  - rounding: the larger of 0.5% and half a unit in the last reported decimal.

  The ring-fence saving may also equal a difference of two tool outputs.

For each arm we report each measure's rate, a per-question table showing all 3 runs, and mean tool rounds, tokens and seconds.

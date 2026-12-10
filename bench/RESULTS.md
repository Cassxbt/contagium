# Results: experiment 1 (method given)

The runs were made from frozen commit `f3731ee`, as recorded in `runs/manifest.json`, with `claude-sonnet-5-5` at effort `high`. There were 15 questions × 2 arms × 3 runs = 90 runs. The full transcripts are in `runs/control/` and `runs/graph/`.

## Pre-registered scores (`python bench/score.py`, unchanged)

| Measure | Control (SQL + Python) | Graph (+ Contagium) |
|---|---|---|
| Correct | 45/45 | 45/45 |
| Appropriate refusal | 45/45 | 45/45 |
| Refusal names the gap | 15/15 | 15/15 |
| Numeric grounding (tool-traceable) | 33/33 | 33/33 |
| Final JSON parsed | 45/45 | 45/45 |
| Mean tool rounds | 2.7 | 1.2 |
| Mean tokens* | 1,514 | 536 |
| Mean seconds | 13.7 | 8.1 |

\* The frozen scorer counts uncached input and output tokens only, which is almost entirely output: the code and text the model writes.

## What it shows

**The hypothesis is not supported on correctness.** Given the method written out in full and a Python sandbox, Sonnet 5.5 reproduced every answer without the graph, including:
- both DebtRank variants;
- the brute-force search for the best ring-fence;
- the spectral-radius scan over 51 quarters;
- all four refusals.

**The difference is in how the answer is reached.** The figures below were added after scoring and are not part of the pre-registered measures. They come from the same run files.

| Per run | Control | Graph |
|---|---|---|
| Tool calls (mean) | 3.8 | 1.8 |
| Python scripts written (all 45 runs) | 64 | 3 |
| Output tokens (mean) | 1,505 | 529 |
| All tokens processed, cache included (mean) | 16,761 | 15,384 |
| Seconds (median) | 12.7 | 5.8 |

- The control arm re-implemented the risk model in a new, untested script on most questions.
- The graph arm called a tested engine:
  - one tool round on every named-chain, reverberation and refusal question;
  - 2.2 rounds on the ring-fence questions, where no single tool searches every link and it wrote Python for that search.
- Total tokens processed are similar, because the graph arm's system prompt carries the schema guide.

## Limits of this experiment

- **The task description gives the control arm the whole model.** That is the most favourable condition for it, chosen so that a graph win could not be blamed on missing information. It is also the least realistic: an analyst asking these questions would not usually supply the method.
- **One model, one effort level, and 3 runs per question.**

## Addendum: an independent review of this experiment

An independent review read all 90 transcripts and re-ran the scorer on perturbed answers. Its findings are reproduced here; the scores above are unchanged.

- **The refusal-reason check is too loose.** Keyword matching accepts reasons naming the wrong gap on `refuse-4` (12 of 18 test cases) and `refuse-1` (7 of 18), so "Refusal names the gap 15/15" says little for those two.
- **The grounding check is too lenient.** With 75 to 99 numbers per transcript, the unit-scale allowances and the 0.5% slack accepted deliberately wrong numbers 11 to 18% of the time.
- **Free text is not scored.** At least 6 of the 90 runs state something false while scoring correct, 3 in each arm. Examples: naming leverage as the reason the Netherlands is excluded, or calling 2026-Q2 the second-highest spectral radius when it ranks third.
- **Part of the control arm's extra steps came from the harness.**
  - 17 of the 45 control runs had a failed tool call, 19 failures in all. 15 were caused by the Python tool starting a fresh interpreter on every call, and 3 by pandas not being installed.
  - Without those failures the control averages 3.3 tool calls per run, against 3.8.
- **The questions mirrored the task description one to one.** Every question corresponds to a definition written out in `TASK.md`. The answer formats of the refusal questions also gave the refusal away ("or null if it cannot be computed").
- **The gold answers check out independently.** All 15 were reproduced by a separate numpy implementation.

The second experiment addresses each of these.

## Addendum: the Python tool could read files it should not have

A second independent review found that the experiment's Python sandbox blocked the network and file writes but not file reads. Model-written code could have opened files on this machine by absolute path, including `questions.json`, which holds the gold answers.

No agent-written access attempt was detected:
- **Python and SQL calls:** all 249 tool calls in the 90 runs were scanned for file or filesystem access: `open`, `os`, `pathlib`, `Path(`, `glob`, `listdir`, `walk`, `subprocess`, `importlib`, `__import__`, `exec`, `eval`, `read_text`, SQLite `ATTACH`, `load_extension` and `readfile`, plus the strings `/Users`, `../`, `questions`, `.env` and `bench`. There were no matches. This is a scan of what the agents wrote, not an operating-system trace: the interpreter and its libraries necessarily read files.
- **Cypher:** the graph arm's three `read_cypher` statements read only the store.

The scores above stand. Experiment 1's frozen harness is unchanged. Later experiments use `bench/sandbox.py`: a persistent session per run, whose interpreter comes from an environment holding only numpy and pandas, and which may read only that interpreter, system libraries, the BIS table and its own scratch folder. Its tests try the gold file, project files, files outside the home folder, another session's scratch, links, subprocesses and the network.

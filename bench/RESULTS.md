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

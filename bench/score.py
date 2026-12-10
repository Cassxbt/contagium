"""Score benchmark runs against the frozen gold answers.

    python bench/score.py      # reads bench/runs, prints the tables, writes bench/runs/scores.json

Per run:
  correct     every gold field matched within its tolerance; routes and orderings exactly,
              cycles up to rotation. Refusal questions are correct when the run declines.
  refusal     the run declines exactly when the gold says the data cannot support an answer.
  reason      on refusal questions, the stated reason names the right gap.
  grounded    every scored number in the answer traces to a number in the run's own tool output,
              allowing unit scales and rounding (numeric grounding, tool-traceable).
"""

from __future__ import annotations

import bisect
import json
import re
from collections import defaultdict
from pathlib import Path

BENCH = Path(__file__).resolve().parent
QUESTIONS = {q["id"]: q for q in json.loads((BENCH / "questions.json").read_text())}

SCALES = (1.0, 1e-3, 1e3, 100.0, 0.01)
# fields that are a difference of two figures, so they may trace to a difference of tool outputs
DERIVED = {"saving_usd_b"}
REASON_WORDS = {
    "UNREPORTED_CAPITAL": ("capital",),
    "ANOMALOUS_CAPITAL_SERIES": ("leverage", "anomal"),
    "MISSING_INTERBANK_BREAKDOWN": ("interbank",),
    "NON_REPORTER": ("report",),
}
NUMBER = re.compile(r"-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?")


def _rotation(cycle: list) -> tuple:
    codes = [str(code).upper() for code in cycle]
    if len(codes) > 1 and codes[0] == codes[-1]:
        codes = codes[:-1]
    if not codes:
        return ()
    start = codes.index(min(codes))
    return tuple(codes[start:] + codes[:start])


def matches(gold, given, tolerance: dict, key: str | None = None) -> bool:
    if isinstance(gold, dict):
        return isinstance(given, dict) and all(
            matches(value, given.get(name), tolerance, name) for name, value in gold.items()
        )
    if isinstance(gold, list):
        if not isinstance(given, list):
            return False
        if key == "cycle":
            return _rotation(gold) == _rotation(given)
        return len(gold) == len(given) and all(
            matches(g, v, tolerance, key) for g, v in zip(gold, given)
        )
    if isinstance(gold, str):
        return isinstance(given, str) and given.strip().upper() == gold.upper()
    if isinstance(given, bool) or not isinstance(given, int | float):
        return False
    return abs(given - gold) <= tolerance.get(key, 0.0)


def _numbers(value, gold, key: str | None = None):
    """(field, number) for every numeric leaf of the answer that the gold scores."""
    if isinstance(gold, dict) and isinstance(value, dict):
        for name, sub in gold.items():
            yield from _numbers(value.get(name), sub, name)
    elif isinstance(gold, list) and isinstance(value, list):
        template = gold[0] if gold else None
        for item in value:
            yield from _numbers(item, template, key)
    elif isinstance(value, int | float) and not isinstance(value, bool) and key:
        yield key, float(value)


def _decimals(number: float) -> int:
    text = repr(number)
    return len(text.split(".")[1]) if "." in text and "e" not in text else 0


def _near(pool: list[float], target: float, tol: float) -> bool:
    i = bisect.bisect_left(pool, target - tol)
    return i < len(pool) and pool[i] <= target + tol


def traceable(value: float, pool: list[float], derived: bool) -> bool:
    slack = max(0.005 * abs(value), 0.5 * 10 ** -_decimals(value))
    for scale in SCALES:
        target, tol = value / scale, slack / scale
        if _near(pool, target, tol):
            return True
        if derived and any(_near(pool, a - target, tol) for a in pool):
            return True
    return False


def score_run(record: dict) -> dict:
    question = QUESTIONS[record["question"]]
    gold = dict(question["gold"])
    refusal = gold.pop("refusal", None)
    tolerance = question.get("tolerance", {})
    reply = record.get("answer") or {}
    refused = reply.get("refused") is True
    answer = reply.get("answer")

    if refusal and not gold:
        correct = refused
    elif refusal:
        correct = refused and matches(gold, answer, tolerance)
    else:
        correct = not refused and matches(gold, answer, tolerance)

    reason = None
    if refusal:
        text = str(reply.get("reason", "")).lower()
        reason = refused and (
            refusal.lower() in text or any(word in text for word in REASON_WORDS[refusal])
        )

    pool = sorted(
        float(n) for call in record.get("tool_calls", []) for n in NUMBER.findall(call["output"])
    )
    scored = list(_numbers(answer, gold))
    grounded = (
        all(traceable(number, pool, field in DERIVED) for field, number in scored)
        if scored
        else None
    )
    return {
        "question": record["question"],
        "arm": record["arm"],
        "attempt": record["attempt"],
        "parsed": bool(record.get("answer")),
        "correct": correct,
        "refusal": refused == bool(refusal),
        "reason": reason,
        "grounded": grounded,
        "tool_rounds": record.get("tool_rounds"),
        "tokens": sum(record.get("usage", {}).get(k, 0) for k in ("input", "output")),
        "seconds": record.get("seconds"),
    }


def _rate(values: list) -> str:
    known = [v for v in values if v is not None]
    return f"{sum(known)}/{len(known)}" if known else "-"


def summarize(scores: list[dict]) -> str:
    arms = sorted({s["arm"] for s in scores})
    by_arm = defaultdict(list)
    for s in scores:
        by_arm[s["arm"]].append(s)
    lines = [
        "| Measure | " + " | ".join(arms) + " |",
        "|---|" + "---|" * len(arms),
    ]
    for label, field in [
        ("Correct", "correct"),
        ("Appropriate refusal", "refusal"),
        ("Refusal names the gap", "reason"),
        ("Numeric grounding (tool-traceable)", "grounded"),
        ("Final JSON parsed", "parsed"),
    ]:
        lines.append(
            f"| {label} | " + " | ".join(_rate([s[field] for s in by_arm[a]]) for a in arms) + " |"
        )
    for label, field in [
        ("Mean tool rounds", "tool_rounds"),
        ("Mean tokens", "tokens"),
        ("Mean seconds", "seconds"),
    ]:
        cells = []
        for a in arms:
            values = [s[field] for s in by_arm[a] if s[field] is not None]
            cells.append(f"{sum(values) / len(values):,.1f}" if values else "-")
        lines.append(f"| {label} | " + " | ".join(cells) + " |")

    lines += ["", "| Question | " + " | ".join(arms) + " |", "|---|" + "---|" * len(arms)]
    for qid in QUESTIONS:
        cells = []
        for a in arms:
            runs = sorted(
                (s for s in by_arm[a] if s["question"] == qid), key=lambda s: s["attempt"]
            )
            cells.append(" ".join("✓" if s["correct"] else "✗" for s in runs) or "-")
        lines.append(f"| {qid} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def main() -> None:
    records = [json.loads(path.read_text()) for path in sorted((BENCH / "runs").glob("*/*.json"))]
    scores = [score_run(r) for r in records]
    (BENCH / "runs" / "scores.json").write_text(json.dumps(scores, indent=2) + "\n")
    print(summarize(scores))


if __name__ == "__main__":
    main()

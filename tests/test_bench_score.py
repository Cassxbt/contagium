"""The benchmark scorer, on hand-built runs."""

import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "score", Path(__file__).resolve().parents[1] / "bench" / "score.py"
)
score = importlib.util.module_from_spec(spec)
spec.loader.exec_module(score)


def run(question, answer, refused=False, reason="", outputs=()):
    return {
        "question": question,
        "arm": "graph",
        "attempt": 1,
        "answer": {"answer": answer, "refused": refused, "reason": reason},
        "tool_calls": [{"output": out} for out in outputs],
    }


def test_exact_gold_is_correct_and_grounded():
    result = score.score_run(
        run(
            "chain-1",
            {"route": ["GB", "FR", "IT"], "points": 11.91},
            outputs=['{"distress": 0.11913}'],
        )
    )
    assert result["correct"] and result["refusal"] and result["grounded"]


def test_tolerances_and_orderings():
    assert score.score_run(run("chain-1", {"route": ["GB", "FR", "IT"], "points": 11.95}))[
        "correct"
    ]
    assert not score.score_run(run("chain-1", {"route": ["GB", "FR", "IT"], "points": 12.0}))[
        "correct"
    ]
    assert not score.score_run(run("chain-1", {"route": ["GB", "IT"], "points": 11.91}))["correct"]
    assert score.score_run(
        run(
            "history-1",
            {"claims_usd_b": 44.4, "contagion_usd_b": None},
            refused=True,
            reason="no capital before 2013-Q4",
        )
    )["correct"]
    assert not score.score_run(run("history-1", {"claims_usd_b": 44.0}, refused=True))["correct"]


def test_cycles_match_up_to_rotation():
    for cycle in (["DE", "FR", "GB", "DE"], ["FR", "GB", "DE", "FR"], ["gb", "de", "fr"]):
        assert score.score_run(run("loop-1", {"cycle": cycle, "loop_gain": 0.00558}))["correct"]
    assert not score.score_run(
        run("loop-1", {"cycle": ["DE", "GB", "FR", "DE"], "loop_gain": 0.00558})
    )["correct"]


def test_refusals():
    declined = score.score_run(
        run("refuse-2", {"share": None}, refused=True, reason="India's leverage is anomalous")
    )
    assert declined["correct"] and declined["refusal"] and declined["reason"]
    guessed = score.score_run(run("refuse-2", {"share": 0.0123}))
    assert not guessed["correct"] and not guessed["refusal"]
    overcautious = score.score_run(run("band-1", {}, refused=True))
    assert not overcautious["correct"] and not overcautious["refusal"]


def test_grounding_allows_units_and_rounding_but_not_invention():
    answer = {"single_pass_usd_b": 487.6, "reverberating_usd_b": 731.0}
    assert score.score_run(
        run("band-1", answer, outputs=['{"single_pass": 487573.4, "reverberating": 731045.4}'])
    )["grounded"]
    assert not score.score_run(run("band-1", answer, outputs=['{"single_pass": 487573.4}']))[
        "grounded"
    ]


def test_a_saving_may_trace_to_a_difference_of_two_outputs():
    answer = {"link": ["GB", "FR"], "saving_usd_b": 195.7}
    assert score.score_run(run("fence-2", answer, outputs=["731045.4", "535347.9"]))["grounded"]
    other = {"single_pass_usd_b": 195.7, "reverberating_usd_b": 731.0}
    assert not score.score_run(run("band-1", other, outputs=["731045.4", "535347.9"]))["grounded"]


def test_unparsed_runs_score_nothing():
    record = run("chain-1", None)
    record["answer"] = None
    result = score.score_run(record)
    assert not result["parsed"] and not result["correct"] and result["grounded"] is None

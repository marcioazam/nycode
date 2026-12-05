"""select-midrange: pooled pass rate per task, filters, summary line."""

import json
from pathlib import Path
from typing import Any

from bench import run as cli
from bench.power import midrange


def rnd(
    d: Path,
    runs: dict[str, tuple[int, int]],
    arm: str = "nycode",
    model: str = "m",
    meta: bool = True,
) -> Path:
    """runs: task -> (passes, fails); suite s. Rows carry the round's name: two rounds never share a line."""
    d.mkdir(parents=True)
    if meta:
        (d / "meta.json").write_text(json.dumps({"arm": arm, "model": model}))
    rows = [{"suite": "s", "task_id": t, "passed": i < p, "error": None, "round": d.name} for t, (p, f) in runs.items() for i in range(p + f)]  # fmt: skip
    (d / "runs.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    return d


def out(tmp: Path, **kw: Any) -> str:
    return midrange.run(
        [str(tmp)],
        kw.get("arm", "nycode"),
        kw.get("model", "m"),
        0.30,
        0.70,
        kw.get("min_runs", 6),
    )


def test_bounds_inclusive(tmp_path: Path) -> None:
    rnd(
        tmp_path / "a",
        {
            "lo": (3, 7),
            "hi": (7, 3),
            "below": (29, 71),
            "above": (71, 29),
            "easy": (10, 0),
        },
    )
    text = out(tmp_path)
    assert (
        "| s | lo | 10 | 3 | 0.300 |" in text and "| s | hi | 10 | 7 | 0.700 |" in text
    )
    assert "below" not in text and "above" not in text and "easy" not in text
    assert (
        "2 of 5 tasks (≥ 6 runs) in [0.3, 0.7]; 1 files read, 0 without meta.json"
        in text
    )


def test_errors_and_bad_lines_skipped(tmp_path: Path) -> None:
    d = rnd(tmp_path / "a", {"t": (3, 3)})
    with (d / "runs.jsonl").open("a") as f:
        f.write(
            '{"suite": "s", "task_id": "t", "passed": true, "error": "boom"}\nnot json\n[1]\n'
        )
    assert "| s | t | 6 | 3 | 0.500 |" in out(tmp_path)


def test_agent_timeout_with_spend_counts_as_failure(tmp_path: Path) -> None:
    """U14B-001: the gate's rule (stats.excluded_run): a timeout that spent money is the agent's failure, not a skip."""
    d = rnd(tmp_path / "a", {"t": (3, 2)})
    with (d / "runs.jsonl").open("a") as f:
        f.write(
            '{"suite": "s", "task_id": "t", "passed": true, "error": "timeout", "cost_usd": 1.0}\n'
        )
        f.write(
            '{"suite": "s", "task_id": "t", "passed": false, "error": "timeout", "cost_usd": 0}\n'
        )
    # 5 clean runs (3 passed) plus the paid timeout as a failure; the unpaid timeout is infrastructure and leaves.
    assert "| s | t | 6 | 3 | 0.500 |" in out(tmp_path)


def test_arm_and_model_filter(tmp_path: Path) -> None:
    rnd(tmp_path / "a", {"t": (3, 3)})
    rnd(tmp_path / "b", {"u": (3, 3)}, arm="other")
    rnd(tmp_path / "c", {"v": (3, 3)}, model="x")
    text = out(tmp_path)
    assert "| s | t |" in text and "| s | u |" not in text and "| s | v |" not in text
    assert "1 files read" in text
    assert "| s | u |" in out(tmp_path, arm="other")


def test_min_runs(tmp_path: Path) -> None:
    rnd(tmp_path / "a", {"few": (2, 3), "enough": (3, 3)})
    text = out(tmp_path)
    assert "few" not in text and "1 of 1 tasks" in text
    assert "few" in out(tmp_path, min_runs=5)


def test_no_meta_skipped_and_counted(tmp_path: Path) -> None:
    rnd(tmp_path / "a", {"t": (3, 3)}, meta=False)
    rnd(tmp_path / "b", {"t": (3, 3)})
    assert "| s | t | 6 | 3 | 0.500 |" in out(tmp_path)
    assert "1 files read, 1 without meta.json" in out(tmp_path)


def test_meta_in_ancestor_and_pooling_across_files(tmp_path: Path) -> None:
    d = rnd(tmp_path / "a", {"t": (1, 2)})
    sub = d / "ext"
    sub.mkdir()
    own = (d / "runs.jsonl").read_text().replace('"round": "a"', '"round": "ext"')
    (sub / "runs.jsonl").write_text(own)
    assert "| s | t | 6 | 2 | 0.333 |" in out(tmp_path)


def test_copied_round_counts_once(tmp_path: Path) -> None:
    """U14B-019: bench worktrees keep committed copies of old rounds; the same run lines are one run, not two."""
    d = rnd(tmp_path / "a", {"t": (3, 3)})
    copy = tmp_path / "wt" / "a"
    copy.mkdir(parents=True)
    (copy / "meta.json").write_text((d / "meta.json").read_text())
    (copy / "runs.jsonl").write_text((d / "runs.jsonl").read_text())
    text = out(tmp_path)
    assert "| s | t | 6 | 3 | 0.500 |" in text and "2 files read" in text


def test_glob_and_file_input(tmp_path: Path) -> None:
    a = rnd(tmp_path / "r1", {"t": (3, 3)})
    rnd(tmp_path / "r2", {"t": (3, 3)})
    assert "| s | t | 12 | 6 |" in midrange.run(
        [str(tmp_path / "r*")], "nycode", "m", 0.3, 0.7, 6
    )
    assert "| s | t | 6 | 3 |" in midrange.run(
        [str(a / "runs.jsonl")], "nycode", "m", 0.3, 0.7, 6
    )


def test_suggestion_line_at_eight(tmp_path: Path) -> None:
    rnd(tmp_path / "a", {f"t{i}": (3, 3) for i in range(7)})
    assert "[tier.discrim]" not in out(tmp_path)
    rnd(tmp_path / "b", {"t7": (3, 3)})
    text = out(tmp_path)
    assert "8 of 8 tasks" in text and "`[tier.discrim]`" in text and '"s/t7"' in text


def test_cli(tmp_path: Path, capsys: Any) -> None:
    rnd(tmp_path / "a", {"t": (3, 3)}, model="claude-sonnet-5-5")
    assert cli.main(["select-midrange", "--runs", str(tmp_path)]) == 0
    assert "| s | t | 6 | 3 | 0.500 |" in capsys.readouterr().out

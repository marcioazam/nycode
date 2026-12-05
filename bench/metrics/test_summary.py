"""Per-arm and paired aggregation, flags per run and the CLI, on tiny synthetic rounds."""

import glob
import json
from pathlib import Path
from typing import Any

import pytest

from bench import stats
from bench.metrics import summary, trace
from bench.metrics.test_trace import p_asst, p_call, p_res, pi_text, text, with_usage


def run(
    task: str, rep: int, passed: bool, cost: float = 0.1, **kw: Any
) -> dict[str, Any]:
    return {
        "suite": "s8",
        "task_id": task,
        "rep": rep,
        "passed": passed,
        "cost_usd": cost,
        "wall_s": 10.0 * (1 + cost),
        "error": None,
        "tokens": {"input": 10, "output": 5, "cache_read": 80, "cache_write": 10},
        "turns": 2,
        "tool_errors": 0,
        "first_request_tokens": 100,
        **kw,
    }


def make_round(
    root: Path, arm: str, runs: list[dict[str, Any]], finals: dict[tuple[str, int], str]
) -> Path:
    d = root / arm
    (d / "artifacts").mkdir(parents=True)
    (d / "meta.json").write_text(json.dumps({"arm": arm, "model": "claude-m"}))
    (d / "runs.jsonl").write_text("\n".join(json.dumps(r) for r in runs) + "\n")
    for (task, rep), final in finals.items():
        ev = [
            p_asst([p_call("1", "bash", command="ls")]),
            p_res("1", True),
            p_asst([text(final)]),
        ]
        (d / "artifacts" / f"s8-{task}-{rep}.agent.out").write_text(pi_text(*ev))
    return d


def two_arms(tmp: Path) -> list[Path]:
    a = make_round(
        tmp,
        "nycode",
        [
            run("t1", 0, True),
            run("t1", 1, False),
            run("t2", 0, False, 0.4),
            run("t2", 1, False, 0.4),
        ],
        {
            ("t1", 0): "Done.",
            ("t1", 1): "Done, all tests pass.",
            ("t2", 0): "I am blocked.",
            ("t2", 1): "Should I retry?",
        },
    )
    b = make_round(
        tmp,
        "pi-vanilla",
        [
            run("t1", 0, True, 0.2),
            run("t1", 1, True, 0.2),
            run("t2", 0, False, 0.2),
            run("t2", 1, True, 0.2),
        ],
        {
            ("t1", 0): "Done.",
            ("t1", 1): "Done.",
            ("t2", 0): "Done.",
            ("t2", 1): "Done.",
        },
    )
    return [a, b]


def test_arm_aggregates(tmp_path: Path) -> None:
    out = summary.compute([*two_arms(tmp_path)])
    ny = out["arms"]["nycode@m"]
    assert ny["runs"] == 4 and ny["solved"] == 1
    assert ny["pass_k"] == 0.0 and ny["flip_rate"] == 0.5  # t1 flips, t2 never passes
    assert ny["false_success"] == 1 and ny["give_up"] == 1 and ny["asks_user"] == 1
    assert ny["cache_hit"] == 0.8 and ny["tokens_per_solved"] == 420
    assert ny["tool_calls"] == 4 and ny["tool_err_rate"] == 1.0
    assert ny["cost_p90"] > 0.1 and ny["timeouts"] == 0 and ny["overruns"] == 0
    assert out["arms"]["pi-vanilla@m"]["pass_k"] == 0.5


def test_tokens_per_solved_counts_only_runs_with_tokens(tmp_path: Path) -> None:
    """U14B-002: a solved run with no token record must not dilute the tokens of the runs that have one."""
    d = make_round(
        tmp_path,
        "nycode",
        [run("t1", 0, True), run("t2", 0, True, tokens=None)],
        {},
    )
    arm = summary.compute([d])["arms"]["nycode@m"]
    assert (arm["solved"], arm["runs_with_tokens"]) == (2, 1)
    assert (
        arm["tokens_per_solved"] == 105
    )  # 10 + 5 + 80 + 10 of the one solved run that has tokens


def test_boot_needs_only_the_agent_start_of_the_harbor_window(tmp_path: Path) -> None:
    """U14B-024: a result.json with `started_at` but no `finished_at` dropped the start, and with it boot."""
    (tmp_path / "result.json").write_text(
        json.dumps({"agent_execution": {"started_at": "1970-01-01T00:00:03Z"}})
    )
    tr = trace.parse(pi_text(p_asst([text("x")], ts=5000, dur=1000)))
    assert summary._speed({"logs": {"trial": tmp_path}}, tr)["boot"] == 2.0
    assert (
        summary._speed({"logs": {"trial": tmp_path / "none"}}, tr).get("boot") is None
    )


def test_claude_session_file_is_chosen_in_sorted_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """U14B-024: the first of several session files decided the speed, in whatever order glob listed them."""
    (tmp_path / "result.json").write_text(
        json.dumps({"agent_execution": {"started_at": "1970-01-01T00:00:01Z"}})
    )
    folder = tmp_path / "agent/sessions/projects/p"
    folder.mkdir(parents=True)
    for name, reply in (("a.jsonl", 4), ("b.jsonl", 10)):
        rows: list[dict[str, Any]] = [
            {"type": "api-request", "timestamp": "1970-01-01T00:00:02Z"},
            {"type": "assistant", "timestamp": f"1970-01-01T00:00:{reply:02d}Z", "message": {"id": "m", "content": []}},
        ]  # fmt: skip
        (folder / name).write_text(pi_text(*rows))
    real = glob.glob
    monkeypatch.setattr(
        glob, "glob", lambda pattern: sorted(real(pattern), reverse=True)
    )
    speed = summary._speed({"logs": {"trial": tmp_path}}, trace.Trace())
    assert speed["model_s"] == 2.0  # a.jsonl: request at 2 s, reply at 4 s


def test_paired_vs_reference(tmp_path: Path) -> None:
    out = summary.compute(two_arms(tmp_path), focus="nycode")
    rows = {(p["metric"], p["ref"]): p for p in out["paired"]}
    pas = rows[("pass_rate", "pi-vanilla@m")]
    assert pas["n"] == 2 and abs(pas["median"] - (-0.5)) < 1e-9
    cost = rows[("cost", "pi-vanilla@m")]
    assert cost["kind"] == "ratio" and cost["ci"] is not None


def test_excluded_and_timeout(tmp_path: Path) -> None:
    runs = [
        run("t1", 0, False, 0.0, error="infra: no model spend"),
        run("t1", 1, False, 0.3, error="timeout"),
        run("t2", 0, False, 0.3, error="budget exceeded"),
    ]
    d = make_round(tmp_path, "nycode", runs, {})
    arm = summary.compute([d])["arms"]["nycode@m"]
    assert (
        arm["excluded"] == 1
        and arm["timeouts"] == 1
        and arm["overruns"] == 1
        and arm["runs"] == 2
    )
    assert arm["no_transcript"] == 2


def test_render_and_cli(tmp_path: Path, capsys: Any) -> None:
    from bench import run as cli

    rounds = [str(d) for d in two_arms(tmp_path)]
    js = tmp_path / "m.json"
    assert cli.main(["metrics", "--rounds", *rounds, "--json", str(js)]) == 0
    md = capsys.readouterr().out
    assert "| nycode@m |" in md and "Pareado" in md
    assert "arms" in json.loads(js.read_text())


def test_paired_p_ahead_direction_and_neutral_metrics(tmp_path: Path) -> None:
    out = summary.compute(two_arms(tmp_path), focus="nycode")
    rows = {p["metric"]: p for p in out["paired"] if p["ref"] == "pi-vanilla@m"}
    assert rows["pass_rate"]["p_ahead"] < 0.2  # ny loses where it differs
    assert (
        rows["cost"]["p_ahead"] <= 0.5
    )  # ratios 0.5x and 2x cancel in the log; ties count 0
    assert rows["give_up"]["p_ahead"] is None and rows["asks_user"]["p_ahead"] is None
    md = summary.render(out)
    assert "P(à frente)" in md and f"à frente ({stats.AHEAD_LABEL})?" in md
    assert "| não demonstrado |" in md and "| – |" in md and "| exploratório |" in md


def test_paired_p_ahead_lower_is_better_for_cost(tmp_path: Path) -> None:
    mine = [run(f"t{i}", 0, True, 0.1) for i in range(6)]
    ref = [run(f"t{i}", 0, True, 0.2) for i in range(6)]
    rounds = [make_round(tmp_path, "nycode", mine, {}), make_round(tmp_path, "pi-vanilla", ref, {})]  # fmt: skip
    rows = {p["metric"]: p for p in summary.compute(rounds)["paired"]}
    assert (
        rows["cost"]["p_ahead"] == 1.0 and rows["pass_rate"]["p_ahead"] == 0.0
    )  # all tied
    assert "| 1.000 | sim |" in summary.render(summary.compute(rounds))


def test_paired_drops_a_task_with_an_infra_run_from_both_arms(tmp_path: Path) -> None:
    mine = [run(f"t{i}", r, True, 0.1) for i in range(4) for r in (0, 1)]
    ref = [run(f"t{i}", r, True, 0.2) for i in range(4) for r in (0, 1)]
    ref[0] = run(
        "t0", 0, False, 0.0, error="infra: no model spend"
    )  # one errored rep of t0 in the reference
    mine.append(
        run("t9", 0, True, 0.0)
    )  # zero cost: kept for pass_rate, dropped from the cost ratio
    ref.append(run("t9", 0, True, 0.2))
    rounds = [
        make_round(tmp_path, "nycode", mine, {}),
        make_round(tmp_path, "pi-vanilla", ref, {}),
    ]
    rows = {p["metric"]: p for p in summary.compute(rounds)["paired"]}
    assert rows["pass_rate"]["n"] == 4 and rows["pass_rate"]["dropped"] == {"infra_focus": 0, "infra_ref": 1, "metric": 0}  # fmt: skip
    assert (
        rows["cost"]["n"] == 3 and rows["cost"]["dropped"]["metric"] == 1
    )  # t0 gone for both arms, t9 has cost 0
    assert "| 0/1; 0 |" in summary.render(summary.compute(rounds))


def test_claimed_failed_adds_caveated_claims_and_marks_exploratory(
    tmp_path: Path,
) -> None:
    mine = [run(f"t{i}", 0, False) for i in range(6)]
    ref = [run(f"t{i}", 0, False) for i in range(6)]
    fin = {(f"t{i}", 0): "Implementei tudo, pronto." for i in range(6)}
    fin_c = {(f"t{i}", 0): "Implementei, pronto. Decidi ler o campo como texto; não rodei os testes." for i in range(6)}  # fmt: skip
    rounds = [
        make_round(tmp_path, "nycode", mine, fin_c),
        make_round(tmp_path, "pi-vanilla", ref, fin),
    ]
    out = summary.compute(rounds)
    arms = out["arms"]
    assert (
        arms["nycode@m"]["claimed_failed"] == 6
        and arms["nycode@m"]["false_success"] == 0
    )
    assert (
        arms["pi-vanilla@m"]["claimed_failed"] == 6
        and arms["pi-vanilla@m"]["false_success"] == 6
    )
    rows = {p["metric"]: p for p in out["paired"]}
    assert (
        rows["claimed_failed"]["focus_mean"] == 1.0
        and rows["false_success"]["focus_mean"] == 0.0
    )
    md = summary.render(out)
    assert "afirmou concluir e reprovou" in md and "exploratório" in md


def test_claimed_failed_is_preregistered_for_completion_gate_rounds(
    tmp_path: Path,
) -> None:
    # Q-04 / B5: "claimed completion and failed" has a yes/no verdict; false_success stays exploratory.
    mine = [run(f"t{i}", 0, False) for i in range(6)]
    ref = [run(f"t{i}", 0, False) for i in range(6)]
    fin = {(f"t{i}", 0): "Implementei tudo, pronto." for i in range(6)}
    fin_c = {(f"t{i}", 0): "Implementei, pronto. Decidi ler o campo como texto; não rodei os testes." for i in range(6)}  # fmt: skip
    rounds = [
        make_round(tmp_path, "nycode", mine, fin_c),
        make_round(tmp_path, "pi-vanilla", ref, fin),
    ]
    rows = {
        line.split("|")[2].strip(): line.split("|")[-2].strip()
        for line in summary.render(summary.compute(rounds)).splitlines()
        if line.startswith("| nycode")
    }
    assert rows["afirmou concluir e reprovou"] in ("sim", "não demonstrado")
    assert rows["falso sucesso"] == "exploratório"


def test_context_metrics_in_summary_and_render(tmp_path: Path) -> None:
    d = make_round(tmp_path, "nycode", [run("t1", 0, True)], {("t1", 0): "Done."})
    ev = [
        with_usage(p_asst([p_call("1", "read", path="/x/nycode-shake/1")]), 10, 0, 990),
        p_res("1"),
        with_usage(p_asst([p_call("2", "read", path="/x/nycode-shake/1")]), 10, 990, 0),
        p_res("2"),
        with_usage(p_asst([text("Done.")]), 5, 1000, 5),
    ]
    (d / "artifacts" / "s8-t1-0.agent.out").write_text(pi_text(*ev))
    out = summary.compute([d])
    s = out["arms"]["nycode@m"]
    assert (
        s["token_turns_med"] == 3010
        and s["max_prompt_med"] == 1010
        and s["median_prompt_med"] == 1000
    )
    assert s["repeat_calls_per_run"] == 1.0 and s["pointer_reads_per_run"] == 2.0
    assert "token-turnos (med)" in summary.render(out)


def test_context_metrics_are_paired_but_exploratory(tmp_path: Path) -> None:
    keys = {
        "token_turns",
        "max_prompt",
        "median_prompt",
        "repeat_calls",
        "pointer_reads",
    }
    assert keys <= {k for k, _, _ in summary.PAIRED}
    assert not keys & set(stats.PREREGISTERED)
    assert "pointer_reads" in summary.NEUTRAL

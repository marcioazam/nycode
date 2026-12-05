"""Regression tests for S09-S2: harness-side budget enforcement for pi/nycode arms."""

from pathlib import Path

import pytest

from bench import runners as rn
from bench.tests.helpers import make_case, script
from bench.tests.runners.test_timeout_cleanup import _pid_alive, _reap_if_alive


def test_pi_run_case_enforces_budget_and_kills_descendants(tmp_path: Path) -> None:
    """S09-S2: pi/nycode runs abort as soon as cumulative turn cost exceeds the cap."""
    pid_file = tmp_path / "child.pid"
    arm = script(
        tmp_path / "arm",
        f"""
sleep 60 </dev/null >/dev/null 2>&1 &
echo $! > "{pid_file}"
echo '{{"type":"message_end","message":{{"role":"assistant","stopReason":"toolUse","content":[],"usage":{{"cost":{{"total":0.4}}}}}}}}'
sleep 5
echo changed > out.txt
echo '{{"type":"message_end","message":{{"role":"assistant","stopReason":"stop","content":[{{"type":"text","text":"done"}}],"usage":{{"cost":{{"total":0.4}}}}}}}}'
""",
    )
    case = make_case(tmp_path / "cases", "pi-cap", timeout_s=10, budget_usd=1.0)
    r = rn.run_case(case, "s4", 0, "pi", arm, "m", {}, budget_usd=0.30)
    assert not r["passed"]
    assert r["error"] == "max_budget_usd"
    assert r["cost_usd"] == pytest.approx(0.4)
    assert not rn.is_infra(r)
    child_pid = int(pid_file.read_text().strip())
    try:
        assert not _pid_alive(child_pid), (
            f"descendant pid {child_pid} survived budget stop"
        )
    finally:
        _reap_if_alive(child_pid)


def test_pi_run_case_counts_subagent_cost_toward_budget(tmp_path: Path) -> None:
    """S09-S2: subagent toolResult usage counts toward the live pi/nycode budget cap."""
    arm = script(
        tmp_path / "arm",
        """
echo '{"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","name":"subagent"}],"usage":{"cost":{"total":0.1}}}}'
echo '{"type":"message_end","message":{"role":"toolResult","toolName":"subagent","details":{"results":[{"usage":{"cost":0.25}}]}}}'
sleep 5
echo changed > out.txt
echo '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[],"usage":{"cost":{"total":0.5}}}}'
""",
    )
    case = make_case(tmp_path / "cases", "pi-sub-cap", timeout_s=10, budget_usd=0.30)
    r = rn.run_case(case, "s4", 0, "pi", arm, "m", {})
    assert not r["passed"]
    assert r["error"] == "max_budget_usd"
    assert r["cost_usd"] == pytest.approx(0.35)
    assert not rn.is_infra(r)


def test_pi_run_case_passes_budget_env_and_allows_exact_final_turn(
    tmp_path: Path,
) -> None:
    """S09-S2: pi arms receive BENCH_BUDGET_USD and finish normally when spend is within cap."""
    seen_budget = tmp_path / "seen-budget.txt"
    arm = script(
        tmp_path / "arm",
        f"""
printf '%s' "$BENCH_BUDGET_USD" > "{seen_budget}"
echo changed > out.txt
echo '{{"type":"message_end","message":{{"role":"assistant","stopReason":"stop","content":[{{"type":"text","text":"done"}}],"usage":{{"cost":{{"total":0.25}}}}}}}}'
""",
    )
    case = make_case(tmp_path / "cases", "pi-ok", timeout_s=10, budget_usd=1.0)
    r = rn.run_case(case, "s4", 0, "pi", arm, "m", {}, budget_usd=0.25)
    assert r["passed"]
    assert r["error"] is None
    assert r["cost_usd"] == pytest.approx(0.25)
    assert seen_budget.read_text() == "0.2500"


def test_pi_run_case_zero_budget_does_not_spawn(tmp_path: Path) -> None:
    """S09-S2: a non-positive cap aborts immediately without executing the pi arm."""
    marker = tmp_path / "ran"
    arm = script(tmp_path / "arm", f'touch "{marker}"\n')
    case = make_case(tmp_path / "cases", "pi-zero", timeout_s=10, budget_usd=1.0)
    r = rn.run_case(case, "s4", 0, "pi", arm, "m", {}, budget_usd=0.0)
    assert not r["passed"]
    assert r["error"] == "max_budget_usd"
    assert not rn.is_infra(r)
    assert not marker.exists()

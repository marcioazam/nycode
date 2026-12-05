"""Offline tests of the transcript failure auditor: fixture rounds, fake judge, hand-computed agreement."""

from __future__ import annotations

import json
import stat
import sys
from pathlib import Path
from typing import Any

import pytest

from bench.audit import judge as jg
from bench.audit import run as ar

GOOD = {
    "mode": "FM-3.2",
    "grader_suspect": False,
    "grader_reason": "",
    "evidence": "never ran the tests",
}


def _msg(role: str, content: Any, **kw: Any) -> str:
    return json.dumps(
        {"type": "message_end", "message": {"role": role, "content": content, **kw}}
    )


def transcript(n_steps: int = 2) -> str:
    lines = [
        _msg("system", ""),
        _msg("user", [{"type": "text", "text": "Fix the parser please"}]),
    ]
    for i in range(n_steps):
        lines.append(_msg("assistant", [{"type": "text", "text": f"step {i}"},
                                        {"type": "toolCall", "name": "bash", "arguments": {"command": f"ls {i} " + "x" * 300}}]))  # fmt: skip
        lines.append(
            _msg(
                "toolResult",
                [{"type": "text", "text": "boom"}],
                toolName="bash",
                isError=i == 0,
            )
        )
    lines += ["not json", json.dumps({"type": "agent_end"})]
    return "\n".join(lines) + "\n"


def make_round(root: Path, name: str, rows: list[dict[str, Any]], arm: str = "nycode",
               model: str = "claude-sonnet-5-5", meta_in_parent: bool = False) -> Path:  # fmt: skip
    rd = root / name
    (rd / "artifacts").mkdir(parents=True)
    meta = json.dumps({"arm": arm, "model": model})
    (rd.parent / "meta.json" if meta_in_parent else rd / "meta.json").write_text(meta)
    (rd / "runs.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    for r in rows:
        stem = rd / "artifacts" / f"{r['suite']}-{r['task_id']}-{r['rep']}"
        (stem.parent / (stem.name + ".agent.out")).write_text(transcript())
        (stem.parent / (stem.name + ".test.out")).write_text(
            "FAILED test_x\n" + "line\n" * 2000 + "AssertionError final\n"
        )
        (stem.parent / (stem.name + ".diff")).write_text(
            "--- a\n+++ b\n" + "+x\n" * 5000
        )
        (stem.parent / (stem.name + ".verdict.json")).write_text(
            json.dumps({"test_exit": 1})
        )
    return rd


def row(
    task: str, rep: int, passed: bool = False, error: str | None = None
) -> dict[str, Any]:
    return {
        "suite": "s8",
        "task_id": task,
        "rep": rep,
        "passed": passed,
        "error": error,
        "cost_usd": 0.1,
    }


@pytest.fixture
def state(tmp_path: Path) -> Path:
    rows = [row("t1", i) for i in range(5)] + [
        row("t2", 0),
        row("t2", 1, passed=True),
        row("t3", 0, error="timeout"),
    ]
    make_round(tmp_path, "r-a", rows)
    make_round(tmp_path, "r-other-arm", [row("t9", 0)], arm="cc")
    make_round(tmp_path, "r-other-model", [row("t8", 0)], model="claude-haiku-5-5")
    return tmp_path


def ok_judge(prompt: str) -> jg.Reply:
    return jg.Reply(GOOD, 0.01)


# ------------------------------------------------------------------------------------------- selection


def test_filters_keep_only_failed_without_error(state: Path) -> None:
    runs = ar.failed_runs([str(state)], "nycode", "claude-sonnet-5-5")
    assert sorted(r["key"] for r in runs) == sorted(
        [f"r-a:s8:t1:{i}" for i in range(5)] + ["r-a:s8:t2:0"]
    )
    assert all(
        set(r["logs"]) >= {"events", "verifier", "verdict", "diff"} for r in runs
    )
    assert {r["round"].rsplit("/", 1)[1] for r in ar.failed_runs([str(state)], None, None)} == {"r-a", "r-other-arm", "r-other-model"}  # fmt: skip


def test_glob_runs_file_and_meta_in_ancestor(tmp_path: Path) -> None:
    make_round(tmp_path / "parent", "child", [row("t1", 0)], meta_in_parent=True)
    by_glob = ar.failed_runs([str(tmp_path / "par*/ch*")], "nycode", None)
    by_file = ar.failed_runs(
        [str(tmp_path / "parent/child/runs.jsonl")], None, "claude-sonnet-5-5"
    )
    assert (
        [r["key"] for r in by_glob] == [r["key"] for r in by_file] == ["child:s8:t1:0"]
    )
    assert ar.failed_runs([str(tmp_path / "nothing*")], None, None) == []


def test_same_round_name_in_two_parents_gets_distinct_keys(tmp_path: Path) -> None:
    # rounds are often named after the arm ("nycode"): the key must not collide across parents
    make_round(tmp_path / "ab-1", "nycode", [row("t1", 0)])
    make_round(tmp_path / "ab-2", "nycode", [{**row("t1", 0), "cost_usd": 0.2}])
    make_round(tmp_path, "solo", [{**row("t1", 0), "cost_usd": 0.3}])
    keys = sorted(r["key"] for r in ar.failed_runs([str(tmp_path)], None, None))
    assert keys == ["ab-1/nycode:s8:t1:0", "ab-2/nycode:s8:t1:0", "solo:s8:t1:0"]


def test_copied_round_counts_once(tmp_path: Path) -> None:
    # bench worktrees (state/wt/*) carry committed copies of old rounds: an identical run line is one run
    make_round(tmp_path / "wt" / "a", "nycode", [row("t1", 0)])
    make_round(tmp_path / "wt" / "b", "nycode", [row("t1", 0)])
    assert [r["key"] for r in ar.failed_runs([str(tmp_path)], None, None)] == [
        "a/nycode:s8:t1:0"
    ]


def test_rerun_of_a_rep_keeps_only_the_artifact_owner(tmp_path: Path) -> None:
    # an extension rerun reuses rep numbers; the artifacts' verdict.json names the run that owns them
    rd = make_round(tmp_path, "r", [row("t1", 0)])
    (rd / "artifacts" / "s8-t1-0.verdict.json").write_text(json.dumps(row("t1", 0)))
    (rd / "runs.ext.jsonl").write_text(
        json.dumps({**row("t1", 0), "cost_usd": 0.2}) + "\n"
    )
    runs = ar.failed_runs([str(rd)], None, None)
    assert [r["key"] for r in runs] == ["r:s8:t1:0"] and len(runs) == 1


def test_round_without_meta_is_skipped(tmp_path: Path) -> None:
    rd = make_round(tmp_path, "r", [row("t1", 0)])
    (rd / "meta.json").unlink()
    assert ar.failed_runs([str(tmp_path)], None, None) == []


def test_runs_ext_is_read(tmp_path: Path) -> None:
    rd = make_round(tmp_path, "r", [row("t1", 0)])
    (rd / "runs.ext.jsonl").write_text(json.dumps(row("t1", 1)) + "\n\n")
    for ext in (
        "agent.out",
        "test.out",
    ):  # the rerun needs its own transcript and oracle output to be audited
        (rd / "artifacts" / f"s8-t1-1.{ext}").write_text("x\n")
    assert len(ar.failed_runs([str(rd)], None, None)) == 2


def test_run_without_transcript_or_oracle_is_not_audited(tmp_path: Path) -> None:
    # no transcript, or no verdict/test output to judge against: the judge could only guess
    rd = make_round(tmp_path, "r", [row("t1", 0), row("t2", 0), row("t3", 0)])
    (rd / "artifacts" / "s8-t2-0.agent.out").unlink()
    for ext in ("test.out", "verdict.json"):
        (rd / "artifacts" / f"s8-t3-0.{ext}").unlink()
    assert [r["task"] for r in ar.failed_runs([str(rd)], None, None)] == ["t1"]


def test_per_task_cap_limit_and_seed(state: Path) -> None:
    runs = ar.failed_runs([str(state)], "nycode", "claude-sonnet-5-5")
    a = ar.select(runs, 40, 3, 0)
    assert sorted(r["task"] for r in a) == ["t1"] * 3 + ["t2"]
    assert [r["key"] for r in a] == [
        r["key"] for r in ar.select(list(reversed(runs)), 40, 3, 0)
    ]
    assert len(ar.select(runs, 2, 3, 0)) == 2
    assert any(
        [r["key"] for r in ar.select(runs, 40, 3, s)] != [r["key"] for r in a]
        for s in range(1, 8)
    )


# ------------------------------------------------------------------------------------------- excerpts


def test_truncation_helpers_keep_the_right_end() -> None:
    s = "".join(chr(97 + i % 26) for i in range(500))
    t, h = ar.tail(s, 100), ar.head(s, 100)
    assert len(t) <= 100 and t.endswith(s[-50:]) and t.startswith("[...")
    assert len(h) <= 100 and h.startswith(s[:50]) and h.endswith("omitted ...]")
    assert ar.tail("abc", 10) == ar.head("abc", 10) == "abc"
    assert (
        len(ar.head(s, 5)) <= 5 and len(ar.tail(s, 5)) <= 5
    )  # a cap below the marker never overflows


def test_compress_extracts_prompt_calls_text_and_errors() -> None:
    cc = json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "name": "Bash", "input": {"cmd": "ls"}}, "junk"]}})  # fmt: skip
    cc_err = json.dumps({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "is_error": True, "content": "bad"}, "junk"]}})  # fmt: skip
    prompt, steps = ar.compress(transcript() + cc + "\n" + cc_err + "\n[1]\n")
    assert prompt == "Fix the parser please"
    assert "A: step 0" in steps and "CALL bash(" in steps and "ERR bash: boom" in steps
    assert (
        "ERR bash: boom" in steps and steps.count("ERR bash") == 1
    )  # only failed results
    assert "CALL Bash({" in steps and "ERR tool: bad" in steps
    assert "x" * 100 not in steps  # long args are shortened


def test_excerpt_is_capped_and_keeps_the_tail(state: Path) -> None:
    runs = ar.failed_runs([str(state)], "nycode", "claude-sonnet-5-5")
    r = next(r for r in runs if r["key"].endswith("t1:0"))
    ev = r["logs"]["events"]
    ev.write_text(
        transcript(400)
    )  # a long run: the transcript is the part that gets cut
    text = ar.excerpt(r)
    assert len(text) <= ar.CAP
    for h in ("## TASK PROMPT", "Fix the parser please", "## VERDICT", "test_exit", "## TEST OUTPUT (tail)",
              "AssertionError final", "## DIFF (head)", "--- a", "## TRANSCRIPT (tail)", "step 399"):  # fmt: skip
        assert h in text
    assert "step 0\n" not in text and "chars omitted" in text
    assert len(ar.excerpt(r, cap=500)) <= 500


def test_excerpt_without_artifacts_or_known_format(tmp_path: Path) -> None:
    raw = tmp_path / "trajectory.json"
    raw.write_text('{"steps": ["opaque"]}')
    text = ar.excerpt({"key": "k", "logs": {"events": raw}})
    assert "(not available)" in text and "opaque" in text and text.count("(none)") == 3
    assert "(none)" in ar.excerpt({"key": "k", "logs": {}})


# ------------------------------------------------------------------------------------------- judge


def test_validate_accepts_only_the_contract() -> None:
    assert jg.validate(GOOD) == GOOD
    bads: list[Any] = [None, [], {**GOOD, "mode": "FM-9.9"}, {**GOOD, "grader_suspect": "no"}, {**GOOD, "evidence": "x" * 301},
                       {**GOOD, "extra": 1}, {k: v for k, v in GOOD.items() if k != "mode"}, {**GOOD, "grader_reason": None}]  # fmt: skip
    for bad in bads:
        assert jg.validate(bad) is None
    assert (
        len(jg.TAXONOMY) == 17
        and jg.category("FM-2.6") == "2"
        and jg.category("TB-env") == "TB"
    )
    assert jg.category("nope") == jg.INVALID and set(
        jg.SCHEMA["properties"]["mode"]["enum"]
    ) == set(jg.TAXONOMY)


def test_validate_rejects_an_unhashable_mode_instead_of_raising() -> None:
    # U14B-013: `[...] in TAXONOMY` raised TypeError and one bad answer killed the whole judging pool
    for mode in (list(str(GOOD["mode"])), {"a": 1}, 3, None):
        assert jg.validate({**GOOD, "mode": mode}) is None
    v = jg.judge("x", lambda _: jg.Reply({**GOOD, "mode": ["FM-3.2"]}, 0.02))
    assert v["mode"] == jg.INVALID and v["cost_usd"] == 0.02


def test_prompt_lists_taxonomy_and_excerpt() -> None:
    p = jg.build_prompt("EXC")
    assert (
        all(k in p for k in jg.TAXONOMY) and p.endswith("EXC") and "{taxonomy}" not in p
    )


def test_invalid_judge_answer_is_recorded_as_invalid() -> None:
    v = jg.judge("x", lambda _: jg.Reply({"mode": "FM-0.0"}, 0.02))
    assert (
        v["mode"] == jg.INVALID
        and v["cost_usd"] == 0.02
        and "invalid judge JSON" in v["grader_reason"]
    )
    v = jg.judge("x", lambda _: jg.Reply(None, 0.0, "boom"))
    assert v["mode"] == jg.INVALID and v["grader_reason"] == "boom"


def fake_bin(tmp_path: Path, body: str) -> str:
    f = tmp_path / "fake-nycode"
    f.write_text(f"#!{sys.executable}\nimport json, sys, pathlib\n{body}\n")
    f.chmod(f.stat().st_mode | stat.S_IEXEC)
    return str(f)


def test_cli_judge_command_and_result(tmp_path: Path) -> None:
    argv_file = tmp_path / "argv.json"
    body = (f"pathlib.Path({str(argv_file)!r}).write_text(json.dumps(sys.argv[1:]))\n"
            "a = sys.argv\n"
            "assert pathlib.Path(a[a.index('--prompt-file') + 1]).read_text().endswith('EXC')\n"
            "assert json.loads(pathlib.Path(a[a.index('--json-schema') + 1][1:]).read_text())['required']\n"
            f"print('banner'); print(json.dumps({{'type': 'result', 'is_error': False, 'total_cost_usd': 0.07, 'structured_output': {GOOD!r}}}))")  # fmt: skip
    reply = jg.cli_judge(fake_bin(tmp_path, body), "m1", "low")(jg.build_prompt("EXC"))
    assert reply == jg.Reply(GOOD, 0.07)
    argv = json.loads(argv_file.read_text())
    for flag in ("-p", "--no-tools", "--no-session", "--verbatim-prompts"):
        assert flag in argv
    assert (
        argv[argv.index("--model") + 1] == "m1"
        and argv[argv.index("--thinking") + 1] == "low"
    )
    assert argv[argv.index("--output-format") + 1] == "json"


def test_cli_judge_failures(tmp_path: Path) -> None:
    err = "print(json.dumps({'is_error': True, 'subtype': 'error_max_structured_output_retries', 'total_cost_usd': 0.3})); sys.exit(2)"  # fmt: skip
    r = jg.cli_judge(fake_bin(tmp_path, err))("p")
    assert (
        r.obj is None
        and r.cost == 0.3
        and "error_max_structured_output_retries" in r.error
    )
    r = jg.cli_judge(fake_bin(tmp_path, "print('not json'); sys.exit(1)"))("p")
    assert r.obj is None and "no JSON result" in r.error
    assert (
        "unexpected result type"
        in jg.cli_judge(fake_bin(tmp_path, "print('[1]')"))("p").error
    )
    assert "no JSON result" in jg.cli_judge(fake_bin(tmp_path, "pass"))("p").error
    assert "judge call failed" in jg.cli_judge(str(tmp_path / "missing-bin"))("p").error
    assert (
        "judge call failed"
        in jg.cli_judge(fake_bin(tmp_path, "import time; time.sleep(5)"), timeout=0.2)(
            "p"
        ).error
    )


# ------------------------------------------------------------------------------------------- agreement


def lab(key: str, mode: str, sus: bool) -> dict[str, Any]:
    return {
        "key": key,
        "mode": mode,
        "category": jg.category(mode),
        "grader_suspect": sus,
    }


def test_agreement_hand_computed() -> None:
    judged = [lab("a", "FM-3.1", True), lab("b", "FM-3.2", False), lab("c", "TB-capability", False),
              lab("d", "FM-2.3", False), lab("e", "TB-limit", True), lab("zz", "FM-1.1", False)]  # fmt: skip
    manual = [lab("a", "FM-3.1", True), lab("b", "FM-3.1", True), lab("c", "TB-capability", False),
              lab("d", "FM-1.1", False), lab("e", "TB-env", False), lab("gone", "FM-1.1", False)]  # fmt: skip
    g = ar.agreement(judged, manual)
    assert g["n"] == 5 and g["missing"] == ["gone"]
    assert g["exact"] == pytest.approx(2 / 5)
    assert g["category"] == pytest.approx(
        4 / 5
    )  # d: category 1 vs 2 differs; b and e agree on category
    # suspect: both true 1, manual only 1, judge only 1, neither 2 -> po 0.6, pe 0.52, kappa 1/6
    assert g["kappa"] == pytest.approx(1 / 6)
    assert g["confusion"] == {
        ("FM-3.1", "FM-3.2"): 1,
        ("FM-1.1", "FM-2.3"): 1,
        ("TB-env", "TB-limit"): 1,
    }


def test_agreement_degenerate_cases() -> None:
    g = ar.agreement([lab("a", "FM-3.1", False)], [lab("a", "FM-3.1", False)])
    assert (
        g["exact"] == 1.0 and g["kappa"] is None
    )  # chance agreement is total: kappa undefined
    empty = ar.agreement([], [lab("a", "FM-3.1", False)])
    assert empty["n"] == 0 and empty["exact"] is None and empty["kappa"] is None
    perfect = ar.agreement([lab("a", "FM-3.1", True), lab("b", "FM-3.1", False)], [lab("a", "FM-3.1", True), lab("b", "FM-3.1", False)])  # fmt: skip
    assert perfect["kappa"] == 1.0


def test_load_manual_validates(tmp_path: Path) -> None:
    f = tmp_path / "m.jsonl"
    f.write_text(
        json.dumps({"key": "k", "mode": "FM-3.1", "grader_suspect": False}) + "\n\n"
    )
    assert ar.load_manual(f)[0]["key"] == "k"
    f.write_text(
        json.dumps({"key": "k", "mode": "FM-3.1", "grader_suspect": "yes"}) + "\n"
    )
    with pytest.raises(ValueError):
        ar.load_manual(f)
    f.write_text(
        json.dumps({"key": "k", "mode": "other", "grader_suspect": True}) + "\n"
    )
    with pytest.raises(ValueError):
        ar.load_manual(f)


def test_load_manual_rejects_repeated_keys_and_non_object_rows(tmp_path: Path) -> None:
    # U14B-014: a repeated key counted one run twice in `agreement`; a JSON array row raised AttributeError
    f = tmp_path / "m.jsonl"
    line = json.dumps({"key": "k", "mode": "FM-3.1", "grader_suspect": False})
    f.write_text(line + "\n" + line + "\n")
    with pytest.raises(ValueError, match="duplicate manual label key"):
        ar.load_manual(f)
    for bad in ("[1]", json.dumps({"key": 7, "mode": "FM-3.1", "grader_suspect": True}),
                json.dumps({"key": "k", "mode": ["FM-3.1"], "grader_suspect": True})):  # fmt: skip
        f.write_text(bad + "\n")
        with pytest.raises(ValueError, match="bad manual label"):
            ar.load_manual(f)


def test_relative_and_absolute_run_patterns_can_mix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # U14B-015: os.path.commonpath raised "Can't mix absolute and relative paths"
    make_round(tmp_path / "one", "r1", [row("t1", 0)])
    make_round(tmp_path / "two", "r2", [{**row("t1", 0), "cost_usd": 0.2}])
    monkeypatch.chdir(tmp_path)
    runs = ar.failed_runs(["one", str(tmp_path / "two")], None, None)
    assert sorted(r["key"] for r in runs) == ["r1:s8:t1:0", "r2:s8:t1:0"]


# ------------------------------------------------------------------------------------------- CLI end to end


def args(state: Path, out: Path, *extra: str) -> list[str]:
    return [
        "--runs",
        str(state),
        "--arm",
        "nycode",
        "--model",
        "claude-sonnet-5-5",
        "--out",
        str(out),
        *extra,
    ]


def test_main_writes_labels_and_report_with_agreement(state: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:  # fmt: skip
    out = tmp_path / "out"
    suspect = {
        **GOOD,
        "mode": "TB-env",
        "grader_suspect": True,
        "grader_reason": "test depends on network",
    }
    first = {"n": 0}

    def fn(prompt: str) -> jg.Reply:
        first["n"] += 1
        return jg.Reply(suspect if "t2" in prompt else GOOD, 0.01)

    sel = ar.select(
        ar.failed_runs([str(state)], "nycode", "claude-sonnet-5-5"), 40, 3, 0
    )
    manual = tmp_path / "manual.jsonl"
    manual.write_text("".join(json.dumps({"key": r["key"], "mode": "FM-3.2", "grader_suspect": False}) + "\n" for r in sel))  # fmt: skip
    dump = tmp_path / "dump"
    code = ar.main(
        args(
            state,
            out,
            "--manual",
            str(manual),
            "--dump-excerpts",
            str(dump),
            "--jobs",
            "2",
        ),
        fn,
    )
    assert code == 0 and first["n"] == 4
    labels = [json.loads(x) for x in (out / "labels.jsonl").read_text().splitlines()]
    assert len(labels) == 4 and {x["category"] for x in labels} == {"3", "TB"}
    assert all(set(x["paths"]) >= {"events", "diff"} for x in labels)
    report = (out / "report.md").read_text()
    assert capsys.readouterr().out.strip() == report.strip()
    for sect in ("## Modes", "## Categories", "## Per task", "## Grader-suspect runs (1)", "test depends on network",
                 "## Agreement with the manual sample", "exact mode agreement: 75.0%", "category agreement (MAST 1/2/3, TB): 75.0%",
                 "Cohen's kappa of grader_suspect: 0.000", "FM-3.2 -> TB-env: 1", "s8 t1", "s8 t2"):  # fmt: skip
        assert sect in report
    assert "Unjudged" not in report and len(list(dump.glob("*.txt"))) == 4
    # re-report from the stored labels without a judge
    out2 = tmp_path / "out2"
    assert (
        ar.main(
            args(
                state,
                out2,
                "--from-labels",
                str(out / "labels.jsonl"),
                "--manual",
                str(manual),
            )
        )
        == 0
    )
    assert (out2 / "report.md").read_text() == report and not (
        out2 / "labels.jsonl"
    ).exists()


def test_main_budget_stop_exits_1(state: Path, tmp_path: Path) -> None:
    out = tmp_path / "out"
    code = ar.main(
        args(state, out, "--budget-usd", "5", "--jobs", "1"),
        lambda p: jg.Reply(GOOD, 3.0),
    )
    assert code == 1
    assert len((out / "labels.jsonl").read_text().splitlines()) == 2
    report = (out / "report.md").read_text()
    assert (
        "## Unjudged (budget reached)" in report
        and "unjudged: 2" in report
        and "no --manual file given" in report
    )


def test_unwritable_out_fails_before_any_paid_call(state: Path, tmp_path: Path) -> None:
    # U14B-016: the report directory was created after judging, so a bad --out threw the paid labels away
    blocker = tmp_path / "blocker"
    blocker.write_text("a file, not a directory")
    calls = {"n": 0}

    def fn(prompt: str) -> jg.Reply:
        calls["n"] += 1
        return jg.Reply(GOOD, 0.01)

    with pytest.raises(OSError):
        ar.main(args(state, blocker / "out"), fn)
    assert calls["n"] == 0


def test_main_invalid_answers_and_no_judge(
    state: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "out"
    assert (
        ar.main(
            args(state, out, "--limit", "2"), lambda p: jg.Reply({"mode": "nope"}, 0.0)
        )
        == 0
    )
    assert "invalid judge answers: 2" in (out / "report.md").read_text()
    capsys.readouterr()
    assert ar.main(args(state, tmp_path / "o3", "--no-judge", "--limit", "2")) == 0
    printed = capsys.readouterr().out.split()
    assert (
        len(printed) == 2
        and all(k.startswith("r-a:s8:") for k in printed)
        and not (tmp_path / "o3").exists()
    )


def test_default_runs_follow_bench_state(
    state: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("BENCH_STATE", str(state))
    assert ar.parser().parse_args([]).runs == [str(state)] and ar.state_dir() == state

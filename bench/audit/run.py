"""Transcript failure auditor CLI: select stored failed runs, build excerpts, label them, report, measure agreement.

    python3 -m bench.audit.run --arm nycode --model claude-sonnet-5-5 --limit 40 --out ~/.local/state/bench/audit

Output carries transcript excerpts and local paths: keep --out and --dump-excerpts outside the repository (local
state), the same rule as bench/evidence.py. Round layout and log lookup are bench.evidence's (`logs_of`,
`harbor_trials`); the event shapes are the ones bench/events/parse.py reads (pi `message_end`, Claude stream-json).
"""

from __future__ import annotations

import argparse
import collections
import glob
import hashlib
import json
import os
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from bench import evidence
from bench.audit import judge as jg

Run = dict[str, Any]
CAP = 24_000  # characters of one excerpt
PROMPT_CAP, VERDICT_CAP, TEST_CAP, DIFF_CAP = 3000, 1000, 4000, 3000
TEXT_CAP, ARG_CAP, ERR_CAP = 600, 200, 150


def state_dir() -> Path:
    return Path(os.environ.get("BENCH_STATE", Path.home() / ".local/state/bench"))


# --------------------------------------------------------------------------------------------- selection


def find_rounds(patterns: list[str]) -> list[Path]:
    """Round directories (holding runs.jsonl) under each directory or glob."""
    found: set[Path] = set()
    for pat in patterns:
        for m in glob.glob(os.path.expanduser(pat)):
            p = Path(
                os.path.abspath(m)
            )  # relative and absolute patterns may mix: commonpath needs one kind
            if p.name == "runs.jsonl":
                found.add(p.parent)
            elif p.is_dir():
                found |= {f.parent for f in p.rglob("runs.jsonl")}
    return sorted(found)


def nearest_meta(round_dir: Path) -> dict[str, Any] | None:
    for d in (round_dir, *round_dir.parents):
        if (d / "meta.json").is_file():
            meta: dict[str, Any] = json.loads((d / "meta.json").read_text())
            return meta
    return None


def failed_runs(patterns: list[str], arm: str | None, model: str | None) -> list[Run]:
    """Runs with passed == false and no error, whose nearest meta.json matches arm and model."""
    out: list[Run] = []
    rounds = find_rounds(patterns)
    names = collections.Counter(rd.name for rd in rounds)
    seen: set[str] = (
        set()
    )  # bench worktrees (state/wt/*) hold committed copies of old rounds: one run per line
    common = os.path.commonpath(rounds) if len(rounds) > 1 else None
    for rd in rounds:
        # rounds are often named after the arm: a repeated name keys by its path under the common root
        label = (
            os.path.relpath(rd, common) if common and names[rd.name] > 1 else rd.name
        )
        meta = nearest_meta(rd)
        if (
            meta is None
            or (arm and meta.get("arm") != arm)
            or (model and meta.get("model") != model)
        ):
            continue
        trials = evidence.harbor_trials(rd)
        for name in ("runs.jsonl", "runs.ext.jsonl"):
            f = rd / name
            for line in f.read_text().splitlines() if f.is_file() else []:
                r = json.loads(line) if line.strip() else {}
                if not r or r.get("passed") or r.get("error") or line in seen:
                    continue
                seen.add(line)
                task = str(r["task_id"]).split("/")[-1]
                key = f"{label}:{r['suite']}:{task}:{r['rep']}"
                logs = evidence.logs_of(rd, str(meta["arm"]), r, trials)
                if "events" not in logs or not {"verdict", "verifier"} & logs.keys():
                    continue  # no transcript, or no oracle output to judge against (s1 and committed rounds keep none)
                owner = (
                    json.loads(logs["verdict"].read_text()).get("cost_usd")
                    if "verdict" in logs
                    else None
                )
                if owner is not None and owner != r.get("cost_usd"):
                    continue  # an extension rerun reused this rep: the artifacts belong to the other run
                out.append({"key": key, "round": str(rd), "suite": r["suite"], "task": task, "rep": int(r["rep"]),
                            "kind": "cc" if str(meta["arm"]).startswith("cc") or r["suite"] == "s1" else "pi",
                            "logs": logs})  # fmt: skip
    return out


def select(runs: list[Run], limit: int, per_task: int, seed: int) -> list[Run]:
    """Seeded, stable order (sha256 of seed and key), at most per_task runs of one task, at most limit runs."""
    order = sorted(
        runs, key=lambda r: hashlib.sha256(f"{seed}:{r['key']}".encode()).hexdigest()
    )
    taken: collections.Counter[tuple[str, str]] = collections.Counter()
    out: list[Run] = []
    for r in order:
        t = (r["suite"], r["task"])
        if len(out) < limit and taken[t] < per_task:
            taken[t] += 1
            out.append(r)
    return out


# --------------------------------------------------------------------------------------------- excerpts


def head(s: str, n: int) -> str:
    if len(s) <= n:
        return s
    mark = f"\n[... {len(s) - n} chars omitted ...]"
    return s[:n] if n <= len(mark) else s[: n - len(mark)] + mark


def tail(s: str, n: int) -> str:
    """Keep the end of s within n characters (the last steps decide the outcome)."""
    if len(s) <= n:
        return s
    mark = f"[... {len(s) - n} chars omitted ...]\n"
    return s[len(s) - n :] if n <= len(mark) else mark + s[len(s) - (n - len(mark)) :]


def _short_args(args: Any) -> str:
    if isinstance(args, dict):
        args = {
            k: (v if not isinstance(v, str) or len(v) <= 80 else v[:80] + "…")
            for k, v in args.items()
        }
    return head(
        " ".join(json.dumps(args, ensure_ascii=False, default=str).split()), ARG_CAP
    )


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    blocks = content if isinstance(content, list) else []
    return "".join(
        b.get("text", "")
        for b in blocks
        if isinstance(b, dict) and b.get("type") == "text"
    )


def compress(text: str) -> tuple[str, str]:
    """(first user message, transcript lines): tool calls as name(args), assistant text, failed tool results."""
    prompt, lines = "", []
    for raw in text.splitlines():
        try:
            ev = json.loads(raw)
        except ValueError:
            continue
        msg = ev.get("message") if isinstance(ev, dict) and ev.get("type") in ("message_end", "assistant", "user") else None  # fmt: skip
        if not isinstance(msg, dict):
            continue
        role, content = msg.get("role"), msg.get("content")
        if role == "user" and not prompt:
            prompt = _text(content)
        blocks = content if isinstance(content, list) else []
        if role == "assistant":
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text" and b.get("text"):
                    lines.append("A: " + head(b["text"], TEXT_CAP))
                elif b.get("type") in ("toolCall", "tool_use"):
                    lines.append(
                        f"CALL {b.get('name')}({_short_args(b.get('arguments', b.get('input')))})"
                    )
        elif role == "toolResult" and msg.get("isError"):
            lines.append(
                f"ERR {msg.get('toolName')}: "
                + head(" ".join(_text(content).split()), ERR_CAP)
            )
        for b in (
            blocks if role == "user" else []
        ):  # Claude stream-json tool results ride in user messages
            if (
                isinstance(b, dict)
                and b.get("type") == "tool_result"
                and b.get("is_error")
            ):
                lines.append(
                    "ERR tool: "
                    + head(" ".join(_text(b.get("content")).split()), ERR_CAP)
                )
    return prompt, "\n".join(lines)


def _read(path: Path | None) -> str:
    return path.read_text(errors="replace") if path and path.is_file() else ""


def excerpt(run: Run, cap: int = CAP) -> str:
    """One run as text within cap characters; the transcript gets what the other parts leave and keeps its end."""
    logs = run["logs"]
    prompt, steps = compress(_read(logs.get("events")))
    if (
        not steps
    ):  # Harbor trajectory or an unknown format: the raw end is still evidence
        steps = _read(logs.get("events"))
    parts = [
        f"RUN {run['key']}",
        "## TASK PROMPT\n" + (head(prompt, PROMPT_CAP) or "(not available)"),
        "## VERDICT\n" + (head(_read(logs.get("verdict")), VERDICT_CAP) or "(none)"),
        "## TEST OUTPUT (tail)\n"
        + (tail(_read(logs.get("verifier")), TEST_CAP) or "(none)"),
        "## DIFF (head)\n" + (head(_read(logs.get("diff")), DIFF_CAP) or "(none)"),
    ]
    room = cap - sum(len(p) + 2 for p in parts) - len("## TRANSCRIPT (tail)\n")
    parts.append(
        "## TRANSCRIPT (tail)\n" + (tail(steps, room) if room > 0 else "(omitted)")
    )
    return tail("\n\n".join(parts), cap)


# --------------------------------------------------------------------------------------------- judging


def judge_all(runs: list[Run], excerpts: dict[str, str], fn: jg.JudgeFn, jobs: int, budget: float) -> list[Run | None]:  # fmt: skip
    """A label record per run, None for runs not launched because spent >= budget (jobs in flight may overshoot)."""
    spent, lock = 0.0, threading.Lock()

    def one(r: Run) -> Run | None:
        nonlocal spent
        with lock:
            if spent >= budget:
                return None
        v = jg.judge(excerpts[r["key"]], fn)
        with lock:
            spent += v["cost_usd"]
        return {"key": r["key"], "round": r["round"], "suite": r["suite"], "task": r["task"], "rep": r["rep"],
                **v, "category": jg.category(v["mode"]), "paths": {k: str(p) for k, p in r["logs"].items()}}  # fmt: skip

    with ThreadPoolExecutor(max(jobs, 1)) as ex:
        return list(ex.map(one, runs))


# --------------------------------------------------------------------------------------------- agreement


def load_manual(path: Path) -> list[Run]:
    rows = [json.loads(x) for x in path.read_text().splitlines() if x.strip()]
    keys: set[str] = set()
    for r in rows:
        if (
            not isinstance(r, dict)
            or not isinstance(r.get("mode"), str)
            or r["mode"] not in jg.TAXONOMY
            or not isinstance(r.get("grader_suspect"), bool)
            or not isinstance(r.get("key"), str)
        ):
            raise ValueError(
                f"bad manual label (key, mode in taxonomy, grader_suspect bool): {r}"
            )
        # a repeated key would count one run twice in `agreement`
        if r["key"] in keys:
            raise ValueError(f"duplicate manual label key: {r['key']}")
        keys.add(r["key"])
    return rows


def agreement(labels: list[Run], manual: list[Run]) -> dict[str, Any]:
    """Exact-mode %, category %, Cohen's kappa of grader_suspect and the confusion pairs, over matched keys."""
    by = {x["key"]: x for x in labels}
    pairs = [(m, by[m["key"]]) for m in manual if m["key"] in by]
    n = len(pairs)
    a = sum(m["grader_suspect"] and j["grader_suspect"] for m, j in pairs)
    b = sum(m["grader_suspect"] and not j["grader_suspect"] for m, j in pairs)
    c = sum(not m["grader_suspect"] and j["grader_suspect"] for m, j in pairs)
    d = n - a - b - c
    pe = ((a + b) * (a + c) + (c + d) * (b + d)) / n**2 if n else 1.0
    return {
        "n": n,
        "missing": [m["key"] for m in manual if m["key"] not in by],
        "exact": sum(m["mode"] == j["mode"] for m, j in pairs) / n if n else None,
        "category": sum(jg.category(m["mode"]) == j["category"] for m, j in pairs) / n
        if n
        else None,
        "kappa": None
        if pe == 1.0
        else ((a + d) / n - pe) / (1 - pe),  # undefined when chance agreement is total
        "confusion": collections.Counter(
            (m["mode"], j["mode"]) for m, j in pairs if m["mode"] != j["mode"]
        ),
    }


# --------------------------------------------------------------------------------------------- report


def _pct(x: float | None) -> str:
    return "n/a" if x is None else f"{100 * x:.1f}%"


def render_report(
    labels: list[Run], unjudged: list[str], spent: float, agree: dict[str, Any] | None
) -> str:
    out = ["# Transcript failure audit", "", f"- judged: {len(labels)}, unjudged: {len(unjudged)}, spent: US${spent:.4f}",
           f"- invalid judge answers: {sum(x['mode'] == jg.INVALID for x in labels)}", ""]  # fmt: skip
    modes = collections.Counter(x["mode"] for x in labels)
    out += [
        "## Modes",
        "",
        "| mode | category | count | definition |",
        "|---|---|---|---|",
    ]
    out += [f"| {m} | {jg.category(m)} | {n} | {jg.TAXONOMY[m][1] if m in jg.TAXONOMY else '-'} |" for m, n in modes.most_common()]  # fmt: skip
    out += ["", "## Categories", "", "| category | count |", "|---|---|"]
    out += [
        f"| {c} | {n} |"
        for c, n in collections.Counter(x["category"] for x in labels).most_common()
    ]
    per: dict[str, collections.Counter[str]] = collections.defaultdict(
        collections.Counter
    )
    for x in labels:
        per[f"{x['suite']} {x['task']}"][x["mode"]] += 1
    out += ["", "## Per task", "", "| task | runs | modes |", "|---|---|---|"]
    out += [f"| {t} | {sum(c.values())} | {', '.join(f'{m}×{n}' for m, n in c.most_common())} |" for t, c in sorted(per.items())]  # fmt: skip
    sus = [x for x in labels if x["grader_suspect"]]
    out += ["", f"## Grader-suspect runs ({len(sus)})", ""]
    for x in sus:
        out += [f"- `{x['key']}` ({x['mode']}): {x['grader_reason']}"] + [
            f"  - {k}: `{v}`" for k, v in x["paths"].items()
        ]
    if not sus:
        out.append("none")
    out += ["", "## Agreement with the manual sample", ""]
    if agree is None:
        out.append("no --manual file given")
    else:
        out += [f"- matched runs: {agree['n']} (manual keys with no label: {len(agree['missing'])})",
                f"- exact mode agreement: {_pct(agree['exact'])}", f"- category agreement (MAST 1/2/3, TB): {_pct(agree['category'])}",
                "- Cohen's kappa of grader_suspect: " + ("n/a (undefined)" if agree["kappa"] is None else f"{agree['kappa']:.3f}"),
                "- confusion pairs (manual -> judge):"]  # fmt: skip
        out += [
            f"  - {m} -> {j}: {n}" for (m, j), n in agree["confusion"].most_common()
        ] or ["  - none"]
        out += [f"  - no label for manual key `{k}`" for k in agree["missing"]]
    if unjudged:
        out += ["", "## Unjudged (budget reached)", ""] + [f"- `{k}`" for k in unjudged]
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------------------------- CLI


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="python3 -m bench.audit.run", description=(__doc__ or "").split("\n")[0]
    )
    p.add_argument(
        "--runs",
        nargs="+",
        default=[str(state_dir())],
        help="round dirs or globs (default $BENCH_STATE)",
    )
    p.add_argument("--arm", help="meta.json arm filter, e.g. Nycode")
    p.add_argument("--model", help="meta.json model filter, e.g. claude-sonnet-5-5")
    p.add_argument("--limit", type=int, default=40)
    p.add_argument("--per-task", type=int, default=3)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument(
        "--out",
        type=Path,
        default=state_dir() / "audit",
        help="labels.jsonl and report.md (local state)",
    )
    p.add_argument(
        "--dump-excerpts",
        type=Path,
        metavar="DIR",
        help="write one excerpt file per run for manual labels",
    )
    p.add_argument(
        "--no-judge",
        action="store_true",
        help="select and dump excerpts only; no model call",
    )
    p.add_argument(
        "--from-labels",
        type=Path,
        metavar="FILE",
        help="re-report an earlier labels.jsonl (no model call)",
    )
    p.add_argument(
        "--manual",
        type=Path,
        help="JSONL {key, mode, grader_suspect} for the agreement section",
    )
    p.add_argument("--judge-model", default=jg.DEFAULT_MODEL)
    p.add_argument("--thinking", default="medium")
    p.add_argument(
        "--bin", default="nycode", help="Nycode executable for the judge call"
    )
    p.add_argument("--budget-usd", type=float, default=5.0)
    p.add_argument("--jobs", type=int, default=4)
    return p


def main(argv: list[str] | None = None, judge_fn: jg.JudgeFn | None = None) -> int:
    """0 when every selected run was judged (or nothing needed a model), 1 when the budget left some unjudged."""
    a = parser().parse_args(argv)
    labels: list[Run] = []
    unjudged: list[str] = []
    if a.from_labels:
        labels = [
            json.loads(x) for x in a.from_labels.read_text().splitlines() if x.strip()
        ]
    else:
        runs = select(failed_runs(a.runs, a.arm, a.model), a.limit, a.per_task, a.seed)
        excerpts = {r["key"]: excerpt(r) for r in runs}
        if a.dump_excerpts:
            a.dump_excerpts.mkdir(parents=True, exist_ok=True)
            for k, text in excerpts.items():
                (a.dump_excerpts / (re.sub(r"[^\w.-]+", "_", k) + ".txt")).write_text(
                    text
                )
        if a.no_judge:
            print("\n".join(r["key"] for r in runs))
            return 0
        fn = judge_fn or jg.cli_judge(a.bin, a.judge_model, a.thinking)
        a.out.mkdir(
            parents=True, exist_ok=True
        )  # before the paid calls: an unwritable --out must not waste them
        done = judge_all(runs, excerpts, fn, a.jobs, a.budget_usd)
        labels = [x for x in done if x is not None]
        unjudged = [r["key"] for r, x in zip(runs, done) if x is None]
    spent = sum(x["cost_usd"] for x in labels)
    agree = agreement(labels, load_manual(a.manual)) if a.manual else None
    report = render_report(labels, unjudged, spent, agree)
    a.out.mkdir(parents=True, exist_ok=True)
    if not a.from_labels:
        (a.out / "labels.jsonl").write_text(
            "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in labels)
        )
    (a.out / "report.md").write_text(report)
    print(report)
    return 1 if unjudged else 0


if __name__ == "__main__":
    sys.exit(main())

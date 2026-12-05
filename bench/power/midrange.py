"""Mid-difficulty task filter (arXiv 2603.23749): tasks whose pooled pass rate over stored rounds is in [lo, hi].

Such tasks discriminate between arms. It ranks arms only and never gates a change (docs/bench/RUNBOOK.md).
Reads stored runs.jsonl files; no API call. Which runs count follows the gate (bench/stats.py): an errored run that
says nothing about the agent is left out, and an agent timeout that spent money is a failure."""

import collections
import glob
import json
import os
from pathlib import Path
from typing import Any, NamedTuple

from bench import stats

SUGGEST_MIN = 8  # tasks in range before a dedicated tier is worth suggesting


class Pool(NamedTuple):
    tasks: dict[tuple[str, str], tuple[int, int]]  # (suite, task_id) -> (runs, passes)
    files: int  # runs.jsonl files read
    skipped: int  # runs.jsonl files with no meta.json in an ancestor


def default_runs() -> Path:
    return Path(os.environ.get("BENCH_STATE", Path.home() / ".local/state/bench"))


def runs_files(paths: list[str]) -> list[Path]:
    """Files, directories (walked for runs.jsonl) and globs, de-duplicated, in sorted order."""
    found: set[Path] = set()
    for pat in paths:
        for x in glob.glob(str(Path(pat).expanduser())) or [
            str(Path(pat).expanduser())
        ]:
            p = Path(x)
            found.update(p.rglob("runs.jsonl") if p.is_dir() else [p])
    return sorted(f for f in found if f.is_file())


def _meta(f: Path) -> dict[str, Any] | None:
    for d in f.parents:
        m = d / "meta.json"
        if m.is_file():
            data = json.loads(m.read_text())
            return data if isinstance(data, dict) else None
    return None


def pool(files: list[Path], arm: str, model: str) -> Pool:
    """Runs and passes per task over the files of this arm and model.

    A run line that several files repeat counts once: bench worktrees keep committed copies of old rounds, so a
    pool of the whole state directory would count those runs twice. Lines are compared whole (a run line carries
    its rep, cost and wall time); one file may still hold equal lines, and then the file with the most copies wins."""
    tasks: dict[tuple[str, str], tuple[int, int]] = {}
    read = skipped = 0
    counted: collections.Counter[str] = collections.Counter()
    for f in files:
        meta = _meta(f)
        if meta is None:
            skipped += 1
            continue
        if meta.get("arm") != arm or meta.get("model") != model:
            continue
        read += 1
        here = collections.Counter(x for x in f.read_text().splitlines() if x.strip())
        for line, copies in here.items():
            new = copies - counted[line]
            if new <= 0:
                continue
            counted[line] = copies
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(r, dict) or stats.excluded_run(r):
                continue
            key = (str(r.get("suite")), str(r.get("task_id")))
            n, p = tasks.get(key, (0, 0))
            passed = bool(r.get("passed")) and not stats.agent_timeout(r)
            tasks[key] = (n + new, p + new * passed)
    return Pool(tasks, read, skipped)


def render(po: Pool, lo: float, hi: float, min_runs: int) -> str:
    eligible = {k: v for k, v in sorted(po.tasks.items()) if v[0] >= min_runs}
    hits = {k: v for k, v in eligible.items() if lo <= v[1] / v[0] <= hi}
    out = ["| suite | task | runs | passes | rate |", "|---|---|---|---|---|"]
    out += [
        f"| {s} | {t} | {n} | {p} | {p / n:.3f} |" for (s, t), (n, p) in hits.items()
    ]
    out.append(
        f"{len(hits)} of {len(eligible)} tasks (≥ {min_runs} runs) in [{lo}, {hi}]; "
        f"{po.files} files read, {po.skipped} without meta.json"
    )
    if len(hits) >= SUGGEST_MIN:
        names = ", ".join(f'"{s}/{t}"' for s, t in hits)
        out.append(
            f"Consider a `[tier.discrim]` entry in bench/suites.toml listing: {names}"
        )
    return "\n".join(out)


def run(
    paths: list[str], arm: str, model: str, lo: float, hi: float, min_runs: int
) -> str:
    return render(pool(runs_files(paths), arm, model), lo, hi, min_runs)

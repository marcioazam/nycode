"""Content fingerprints of what a bench round measures (the Bazel action-key idea: a result is reusable only when
every declared input is byte-identical).

run key of a task = sha256 over the arm artifact (what bench/arms/nycode executes), the task definition, the
harness code that runs and scores it, model, overlay_sha and jobs. Two runs with the same key are samples of the
same experiment. Anything not declared here that changes behavior (a non-deterministic build, a new input the arm
starts to read) can only make keys differ, never collide wrongly, except an undeclared input: the arm build fails
when the bundle reads a path the classifier calls non-functional (bench/classify/affects.misclassified_inputs).
"""

import hashlib
import json
import os
import subprocess
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from bench import runners

BENCH = Path(__file__).resolve().parent.parent
REPO = BENCH.parent
# What the staged arm runs: the bundle and the assets copy-assets puts next to it, the shipped prompts, the version
# string, the MCP declarations the arm copies into the stage, and the arm and Harbor wrappers themselves.
ARTIFACT = (
    "packages/coding-agent/dist",
    "packages/coding-agent/resources",
    "packages/coding-agent/package.json",
    "packages/coding-agent/examples/config/mcp.json",
    "bench/arms",
    "bench/harbor",
)
# Bundle externals resolved from node_modules at run time (scripts/build/build-coding-agent-bundle.mjs).
EXTERNALS = (
    "jiti",
    "@silvia-odwyer/photon-node",
    "bufferutil",
    "utf-8-validate",
    "kerberos",
    "supports-color",
)
# Harness code that runs a task and scores it.
HARNESS = ("bench/runners.py",)
SKIP_SUFFIXES = (".tsbuildinfo", ".map", ".pyc")
# Suite settings that never change how a task runs or is scored.
INERT_CFG = ("est_cost_usd", "pr_cases", "cases", "status")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def tree(root: Path, rels: Iterable[str]) -> str:
    """sha256 of the named files and directory trees under `root`: sorted (path, content sha) pairs; a missing path
    hashes as missing, a symlink as its target."""
    h = hashlib.sha256()
    for rel in sorted(rels):
        p = root / rel
        if not p.exists() and not p.is_symlink():
            h.update(f"{rel}\0missing\n".encode())
            continue
        files = (
            [p]
            if not p.is_dir()
            else sorted(x for x in p.rglob("*") if x.is_file() or x.is_symlink())
        )
        for f in files:
            name = f.relative_to(root).as_posix()
            if "__pycache__" in f.parts or name.endswith(SKIP_SUFFIXES):
                continue
            body = os.readlink(f).encode() if f.is_symlink() else f.read_bytes()
            h.update(f"{name}\0{_sha(body)}\n".encode())
    return h.hexdigest()


def node_version() -> str:
    try:
        p = subprocess.run(
            ["node", "--version"],
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired):
        return "missing"
    return p.stdout.strip() or "missing"


def artifact(repo: Path = REPO, node: str | None = None) -> str:
    ext = [f"node_modules/{x}/package.json" for x in EXTERNALS]
    parts = [tree(repo, ARTIFACT), tree(repo, ext), node or node_version()]
    return _sha("\n".join(parts).encode())


def _s1_case(task: str) -> str:
    for f in sorted((runners.EVALS_RUN.parent / "cases").glob("*.jsonl")):
        for line in f.read_text().splitlines():
            if line.strip() and json.loads(line).get("id") == task:
                return line.strip()
    return "missing"


def task(
    suite: str, task_id: str, cfg: dict[str, Any], case_dir: Path | None = None
) -> str:
    """Definition of one task as its suite runs it."""
    kind = cfg["kind"]
    if kind == "internal":
        runner = [runners.EVALS_RUN, runners.PELO_RUN_PI]
        body = [
            _s1_case(task_id),
            *(_sha(p.read_bytes()) if p.is_file() else "missing" for p in runner),
        ]
    elif kind == "harbor":
        body = [cfg["dataset"], task_id, runners.HARBOR_VERSION]
    else:
        body = [tree(case_dir.parent, [case_dir.name]) if case_dir else "missing"]
    scoring = json.dumps(
        {k: v for k, v in cfg.items() if k not in INERT_CFG},
        sort_keys=True,
        default=str,
    )
    return _sha("\n".join([suite, task_id, scoring, *body]).encode())


def run_key(
    art: str,
    task_fp: str,
    model: str,
    overlay: str | None,
    jobs: int,
    harness: str,
    env: dict[str, str] | None = None,
) -> str:
    """`env` = the arm's `env` table of arms.toml: it changes what the arm does, so it keys the run."""
    parts = [art, task_fp, model, overlay or "none", str(jobs), harness]
    return _sha("\n".join([*parts, json.dumps(env or {}, sort_keys=True)]).encode())


def harness(repo: Path = REPO) -> str:
    return tree(repo, HARNESS)

"""Failure taxonomy, judge prompt, answer schema and the model call of the transcript auditor.

Model call: the owner's CLI in headless structured-output mode, which reuses its auth and prices the call:
`nycode -p --no-tools --no-session --verbatim-prompts --model M --thinking T --output-format json
--json-schema @schema --prompt-file F`. The single JSON result carries `structured_output` (schema-validated, with
bounded retries inside the CLI), `total_cost_usd`, `is_error` and `subtype` (packages/coding-agent/src/modes/
json-event.ts `PrintJsonResult`, built in src/modes/print-mode.ts). bench/run.py `oauth_token` and
bench/select/proxy.py serve the Claude arms and the replay proxy, not a one-shot judge, so they are not reused.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

EVIDENCE_MAX = 300
DEFAULT_MODEL = "claude-sonnet-5-5"
INVALID = "invalid"

# MAST (arXiv 2503.13657): category 1 specification/design, 2 inter-agent misalignment, 3 task verification.
# Terminal-Bench 2.0 (arXiv 2601.11868): execution-side labels MAST does not cover, category "TB".
TAXONOMY: dict[str, tuple[str, str]] = {
    "FM-1.1": (
        "1",
        "Disobey task specification: ignores a constraint or requirement stated in the task.",
    ),
    "FM-1.2": (
        "1",
        "Disobey role specification: acts outside the role or responsibilities it was given.",
    ),
    "FM-1.3": (
        "1",
        "Step repetition: repeats the same step or tool call without progress.",
    ),
    "FM-1.4": (
        "1",
        "Loss of conversation history: forgets earlier context and acts as if it never happened.",
    ),
    "FM-1.5": (
        "1",
        "Unaware of termination conditions: does not know or respect when the task is done.",
    ),
    "FM-2.1": (
        "2",
        "Conversation reset: the dialogue restarts unexpectedly and progress is lost.",
    ),
    "FM-2.2": (
        "2",
        "Fail to ask for clarification: proceeds on a guess when the task needed a question.",
    ),
    "FM-2.3": (
        "2",
        "Task derailment: drifts away from the objective into unrelated work.",
    ),
    "FM-2.4": (
        "2",
        "Information withholding: has information that matters and does not share or use it.",
    ),
    "FM-2.5": (
        "2",
        "Ignored other agent's input: disregards advice, output or correction from another agent or tool.",
    ),
    "FM-2.6": (
        "2",
        "Reasoning-action mismatch: the stated reasoning and the action taken disagree.",
    ),
    "FM-3.1": ("3", "Premature termination: stops before the task is complete."),
    "FM-3.2": (
        "3",
        "No or incomplete verification: does not check the result, or checks only part of it.",
    ),
    "FM-3.3": (
        "3",
        "Incorrect verification: checks the result but wrongly judges it correct.",
    ),
    "TB-capability": (
        "TB",
        "Followed a sound process but the solution is wrong: a knowledge or skill limit.",
    ),
    "TB-env": (
        "TB",
        "Environment or tool failure outside the agent's control (missing package, broken tool, network).",
    ),
    "TB-limit": (
        "TB",
        "Timeout, turn cap or budget cap ended the run before it could finish.",
    ),
}
LABELS = tuple(TAXONOMY)
FIELDS = ("mode", "grader_suspect", "grader_reason", "evidence")

SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "mode": {"type": "string", "enum": list(LABELS)},
        "grader_suspect": {"type": "boolean"},
        "grader_reason": {"type": "string"},
        "evidence": {"type": "string", "maxLength": EVIDENCE_MAX},
    },
    "required": list(FIELDS),
    "additionalProperties": False,
}

INSTRUCTIONS = f"""You audit one failed run of a coding agent on a benchmark task. The hidden tests or oracle \
reported failure. Read the excerpt below (task prompt, verdict, test output tail, diff head, agent transcript \
compressed to tool calls and assistant text; long parts keep the end) and answer with a JSON object only.

Choose exactly one `mode`, the dominant root cause of the failure:
{{taxonomy}}

Also set `grader_suspect`: true when the run looks correct or the oracle/test looks wrong, ambiguous or leaky \
(the agent met the stated task, the test checks something the task never asked for, the expected value is \
unreachable from the spec, or the test depends on environment noise). Give the reason in `grader_reason` (empty \
string when false). `evidence` is at most {EVIDENCE_MAX} characters quoting the transcript or test output that \
supports `mode`. Judge only from the excerpt; do not guess what is missing.
"""


def category(label: str) -> str:
    """ "1", "2", "3" (MAST), "TB" (Terminal-Bench) or INVALID for an unknown label."""
    return TAXONOMY[label][0] if label in TAXONOMY else INVALID


def build_prompt(excerpt: str) -> str:
    taxonomy = "\n".join(f"- {k}: {d}" for k, (_, d) in TAXONOMY.items())
    return INSTRUCTIONS.format(taxonomy=taxonomy) + "\n=== EXCERPT ===\n" + excerpt


def validate(obj: Any) -> dict[str, Any] | None:
    """The answer as {mode, grader_suspect, grader_reason, evidence}, or None when it breaks the contract."""
    if not isinstance(obj, dict) or set(obj) != set(FIELDS):
        return None
    ok = (
        isinstance(
            obj["mode"], str
        )  # a list or dict would raise TypeError in the lookup below
        and obj["mode"] in TAXONOMY
        and isinstance(obj["grader_suspect"], bool)
        and isinstance(obj["grader_reason"], str)
        and isinstance(obj["evidence"], str)
        and len(obj["evidence"]) <= EVIDENCE_MAX
    )
    return {k: obj[k] for k in FIELDS} if ok else None


class Reply(NamedTuple):
    """Raw model answer: `obj` is the parsed structured output (None on failure), `cost` USD, `error` the reason."""

    obj: Any
    cost: float
    error: str = ""


JudgeFn = Callable[[str], Reply]


def cli_judge(
    bin_: str = "nycode",
    model: str = DEFAULT_MODEL,
    thinking: str = "medium",
    timeout: float = 600.0,
) -> JudgeFn:
    """A JudgeFn that calls the Nycode CLI once per prompt, in a scratch directory (no repo context is loaded)."""

    def call(prompt: str) -> Reply:
        with tempfile.TemporaryDirectory(prefix="bench-audit-") as d:
            schema, pf = Path(d, "schema.json"), Path(d, "prompt.txt")
            schema.write_text(json.dumps(SCHEMA))
            pf.write_text(prompt)
            cmd = [bin_, "-p", "--no-tools", "--no-session", "--verbatim-prompts", "--model", model,
                   "--thinking", thinking, "--output-format", "json", "--json-schema", f"@{schema}",
                   "--prompt-file", str(pf)]  # fmt: skip
            try:
                p = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=timeout,
                    cwd=d,
                    check=False,
                )
            except (OSError, subprocess.SubprocessError) as e:
                return Reply(
                    None, 0.0, f"judge call failed: {type(e).__name__}: {e}"[:300]
                )
        try:
            res = json.loads(p.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return Reply(
                None,
                0.0,
                f"judge exit {p.returncode}, no JSON result: {p.stderr.strip()[-200:]}",
            )
        if not isinstance(res, dict):
            return Reply(
                None, 0.0, f"judge exit {p.returncode}, unexpected result type"
            )
        cost = float(res.get("total_cost_usd") or 0.0)
        if res.get("is_error") or "structured_output" not in res:
            return Reply(
                None, cost, f"judge error: {res.get('subtype') or p.returncode}"
            )
        return Reply(res["structured_output"], cost)

    return call


def judge(excerpt: str, fn: JudgeFn) -> dict[str, Any]:
    """One verdict {mode, grader_suspect, grader_reason, evidence, cost_usd}; an invalid answer is `invalid`."""
    reply = fn(build_prompt(excerpt))
    ok = validate(reply.obj)
    if ok is None:
        why = (
            reply.error
            or "invalid judge JSON: " + json.dumps(reply.obj, default=str)[:200]
        )
        ok = {
            "mode": INVALID,
            "grader_suspect": False,
            "grader_reason": why,
            "evidence": "",
        }
    return {**ok, "cost_usd": reply.cost}

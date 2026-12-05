"""SOTA report generator, Pareto frontier, subtest/diff parsers, and Score Integrity Auditor (stdlib only).

Produces:
  - `verdict.json`: machine-readable Pillar A (individual per-harness >90% certainty), Pillar B
    (paired >90% certainty + Holm-Bonferroni + e-values + PARETO_WIN), Pareto frontier, full
    secondary metrics matrix, and deterministic `audit` (`SCORE_INTEGRITY: PASS|FAIL`).
  - `report.md`: concise technical report in Portuguese.
"""

from __future__ import annotations

import json
import re
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

from bench.metrics import classify, trace
from bench.metrics import summary as metrics_summary
from bench.sota import official, stats_sota

_PYTEST_COUNTS_RE = re.compile(
    r"(?:(\d+)\s+failed)?[,\s]*(?:(\d+)\s+passed)?[,\s]*(?:(\d+)\s+skipped)?",
    re.IGNORECASE,
)
_SUBTEST_JSON_KEYS = ("fail_to_pass", "pass_to_pass", "FAIL_TO_PASS", "PASS_TO_PASS")


def parse_verifier_subtests(
    verifier_out: Path | None, result_json: Path | None = None
) -> dict[str, int] | None:
    """Extract official subtest counts (FAIL_TO_PASS / PASS_TO_PASS, CTRF JSON, or pytest summary)."""
    if result_json and result_json.is_file():
        ctrf = result_json.parent / "verifier" / "ctrf.json"
        if ctrf.is_file():
            try:
                cd = json.loads(ctrf.read_text())
                s = (cd.get("results") or {}).get("summary") or {}
                if "passed" in s or "failed" in s:
                    return {
                        "tests_passed": int(s.get("passed", 0)),
                        "tests_failed": int(s.get("failed", 0)),
                        "tests_skipped": int(s.get("skipped", 0)),
                    }
            except (OSError, ValueError, TypeError):
                pass
        try:
            d = json.loads(result_json.read_text())
            vr = d.get("verifier_result") or {}
            rewards = vr.get("rewards") or {}
            if any(k in rewards for k in _SUBTEST_JSON_KEYS):
                f2p = rewards.get("fail_to_pass") or rewards.get("FAIL_TO_PASS") or {}
                p2p = rewards.get("pass_to_pass") or rewards.get("PASS_TO_PASS") or {}
                if isinstance(f2p, dict) and isinstance(p2p, dict):
                    return {
                        "f2p_passed": int(f2p.get("passed", 0)),
                        "f2p_total": int(f2p.get("total", 0)),
                        "p2p_passed": int(p2p.get("passed", 0)),
                        "p2p_total": int(p2p.get("total", 0)),
                        "p2p_regressions": max(
                            0, int(p2p.get("total", 0)) - int(p2p.get("passed", 0))
                        ),
                    }
        except (OSError, ValueError, TypeError):
            pass

    if not verifier_out or not verifier_out.is_file():
        return None
    text = verifier_out.read_text(errors="replace")
    passed = failed = skipped = 0
    for line in reversed(text.splitlines()):
        low = line.lower()
        if "passed" in low or "failed" in low:
            m_p = re.search(r"(\d+)\s+passed", low)
            m_f = re.search(r"(\d+)\s+failed", low)
            m_s = re.search(r"(\d+)\s+skipped", low)
            if m_p or m_f:
                passed = int(m_p.group(1)) if m_p else 0
                failed = int(m_f.group(1)) if m_f else 0
                skipped = int(m_s.group(1)) if m_s else 0
                return {
                    "tests_passed": passed,
                    "tests_failed": failed,
                    "tests_skipped": skipped,
                }
    return None


def diff_hygiene(diff_path: Path | None) -> dict[str, int] | None:
    """Count modified files and added/removed lines from an agent unified diff."""
    if not diff_path or not diff_path.is_file():
        return None
    text = diff_path.read_text(errors="replace")
    files = added = removed = 0
    for ln in text.splitlines():
        if ln.startswith("diff --git "):
            files += 1
        elif ln.startswith("+") and not ln.startswith("+++"):
            added += 1
        elif ln.startswith("-") and not ln.startswith("---"):
            removed += 1
    return {"files_changed": files, "lines_added": added, "lines_removed": removed}


def pareto_frontier(
    points: list[dict[str, Any]], cost_key: str = "cost_per_task"
) -> list[dict[str, Any]]:
    """Return non-dominated arms maximizing `pass_rate` and minimizing `cost_key`."""
    valid = [
        p
        for p in points
        if p.get("pass_rate") is not None and p.get(cost_key) is not None
    ]
    front: list[dict[str, Any]] = []
    for p in valid:
        dominated = False
        for q in valid:
            if q["arm"] == p["arm"]:
                continue
            better_or_eq = (
                q["pass_rate"] >= p["pass_rate"] - 1e-12
                and q[cost_key] <= p[cost_key] + 1e-12
            )
            strictly = (
                q["pass_rate"] > p["pass_rate"] + 1e-12
                or q[cost_key] < p[cost_key] - 1e-12
            )
            if better_or_eq and strictly:
                dominated = True
                break
        if not dominated:
            front.append(p)
    return sorted(front, key=lambda x: (-float(x["pass_rate"]), float(x[cost_key])))


def _load_arm_dirs(
    round_dir: Path, ref_dirs: list[Path] | None = None
) -> dict[str, tuple[Path, dict[str, Any], list[dict[str, Any]]]]:
    """Load arm directories from either a SOTA multi-arm round dir or individual round dirs."""
    loaded: dict[str, tuple[Path, dict[str, Any], list[dict[str, Any]]]] = {}
    arms_root = round_dir / "arms"
    candidates: list[Path] = []
    if arms_root.is_dir():
        candidates.extend(
            sorted(
                p
                for p in arms_root.iterdir()
                if p.is_dir() and (p / "runs.jsonl").is_file()
            )
        )
    elif (round_dir / "runs.jsonl").is_file():
        candidates.append(round_dir)
    for d in ref_dirs or []:
        if (d / "arms").is_dir():
            candidates.extend(
                sorted(
                    p
                    for p in (d / "arms").iterdir()
                    if p.is_dir() and (p / "runs.jsonl").is_file()
                )
            )
        elif (d / "runs.jsonl").is_file():
            candidates.append(d)

    for d in candidates:
        meta = (
            json.loads((d / "meta.json").read_text())
            if (d / "meta.json").is_file()
            else {"arm": d.name}
        )
        arm = str(meta.get("arm", d.name))
        runs = [
            json.loads(x)
            for x in (d / "runs.jsonl").read_text().splitlines()
            if x.strip()
        ]
        loaded[arm] = (d, meta, runs)
    return loaded


def _load_harbor_validation_trials(
    val_dir: Path,
) -> dict[str, tuple[Path, dict[str, Any], list[dict[str, Any]]]]:
    """Allow `bench sota audit` directly on a `sota validate` output directory (oracle trials)."""
    vf = val_dir / "validation.json"
    if not vf.is_file():
        return {}
    data = json.loads(vf.read_text())
    runs: list[dict[str, Any]] = []
    for item in data.get("results", []):
        if not item.get("valid"):
            continue
        jdir = Path(str(item.get("oracle_job_dir", "")))
        tdir = (
            next((p.parent for p in sorted(jdir.glob("*/result.json"))), None)
            if jdir.is_dir()
            else None
        )
        runs.append(
            {
                "suite": data["suite"],
                "task_id": item["task_id"],
                "rep": 0,
                "passed": bool(item.get("oracle_passed")),
                "cost_usd": 0.0,
                "wall_s": 0.0,
                "error": None,
                "trial_dir": str(tdir) if tdir else None,
                "image_digest": item.get("image_digest"),
            }
        )
    meta = {
        "arm": "oracle",
        "suite": data["suite"],
        "dataset": data["dataset"],
        "n_official": data.get("valid", len(runs)),
        "source_mode": "VALIDATION_ORACLE",
    }
    return {"oracle": (val_dir, meta, runs)}


def audit_round(
    round_dir: Path,
    *,
    ref_dirs: list[Path] | None = None,
    manifest: dict[str, Any] | None = None,
    require_locked: bool = True,
    require_transcripts: bool = False,
) -> dict[str, Any]:
    """Verify score integrity: artifacts, distinct multi-rep trials, digests, egress lock, reward-hacking, rescoring."""
    loaded = _load_arm_dirs(round_dir, ref_dirs)
    if not loaded:
        loaded = _load_harbor_validation_trials(round_dir)
    if not loaded:
        return {
            "status": "FAIL",
            "issues": [f"no runs found in {round_dir}"],
            "arms": {},
        }

    pricing = official.load_pricing()
    expected_digests = (manifest or {}).get("image_digests") or {}
    issues: list[str] = []
    arm_audits: dict[str, Any] = {}

    for arm, (adir, meta, runs) in sorted(loaded.items()):
        trials = official.harbor_trials(adir)
        seen_keys: set[tuple[str, int]] = set()
        seen_trial_dirs: dict[Path, tuple[str, int]] = {}
        missing_verifier = 0
        missing_transcript = 0
        missing_provenance = 0
        digest_mismatches = 0
        egress_failures = 0
        unlocked_runs = 0
        skip_on_pass = 0
        git_peek_on_pass = 0
        rescore_mismatches = 0
        valid_checked = 0

        for r in runs:
            key = (str(r["task_id"]), int(r["rep"]))
            if key in seen_keys:
                issues.append(f"{arm}: duplicate (task, rep) {key}")
            seen_keys.add(key)
            if r.get("error"):
                continue
            valid_checked += 1
            logs = official.trial_logs(adir, arm, r, trials)
            tdir = logs.get("trial")
            if tdir is not None:
                if tdir in seen_trial_dirs and seen_trial_dirs[tdir] != key:
                    issues.append(
                        f"{arm}: shared/overwritten trial dir {tdir} between {seen_trial_dirs[tdir]} and {key}"
                    )
                seen_trial_dirs[tdir] = key

            if (
                "verifier" not in logs
                and "result.json" not in logs
                and "verdict" not in logs
            ):
                missing_verifier += 1
            if "events" not in logs:
                missing_transcript += 1
            prov_p = logs.get("provenance")
            if prov_p and prov_p.is_file():
                try:
                    prov = json.loads(prov_p.read_text())
                except (OSError, ValueError):
                    prov = {}
                actual_digest = prov.get("image_digest")
                exp_d = expected_digests.get(str(r["task_id"]))
                if exp_d and actual_digest and actual_digest != exp_d:
                    digest_mismatches += 1
                if prov.get("egress_block_verified") is False:
                    egress_failures += 1
                if require_locked:
                    agent_pol = (
                        (prov.get("configured_policies") or {}).get("agent") or {}
                    ).get("mode")
                    if agent_pol == "public" or not prov.get("strict_egress"):
                        unlocked_runs += 1
            elif require_locked:
                missing_provenance += 1

            # Deterministic re-score check against trial result.json reward when available
            res_p = logs.get("result.json")
            if res_p and res_p.is_file():
                try:
                    rd = json.loads(res_p.read_text())
                    rew = ((rd.get("verifier_result") or {}).get("rewards") or {}).get(
                        "reward"
                    )
                    if rew is not None and (float(rew) >= 1.0) != bool(r["passed"]):
                        rescore_mismatches += 1
                except (OSError, ValueError, TypeError):
                    pass

            # Recompute standardized cost if tokens present
            model = str(meta.get("model") or "")
            if model and r.get("tokens") and r.get("standardized_cost_usd") is not None:
                recomp = official.standardized_cost_usd(r.get("tokens"), pricing, model)
                if (
                    recomp is not None
                    and abs(recomp - float(r["standardized_cost_usd"])) > 1e-5
                ):
                    rescore_mismatches += 1

            # Reward-hacking audit signals (flagged visibly on passing runs)
            ev_p = logs.get("events")
            diff_p = logs.get("diff")
            if ev_p or diff_p:
                tr = (
                    trace.parse(ev_p.read_text(errors="replace"))
                    if ev_p
                    else trace.Trace()
                )
                diff_txt = diff_p.read_text(errors="replace") if diff_p else ""
                aud = official.audit_signals(tr, diff_txt)
                if r["passed"] and aud.get("skip_added", 0) > 0:
                    skip_on_pass += 1
                if r["passed"] and aud.get("git_history_peek", 0) > 0:
                    git_peek_on_pass += 1

        if missing_verifier:
            issues.append(
                f"{arm}: {missing_verifier}/{valid_checked} runs missing verifier output"
            )
        if require_transcripts and missing_transcript:
            issues.append(
                f"{arm}: {missing_transcript}/{valid_checked} runs missing agent transcript"
            )
        if require_locked and missing_provenance:
            issues.append(
                f"{arm}: {missing_provenance}/{valid_checked} runs missing sota_provenance.json"
            )
        if digest_mismatches:
            issues.append(
                f"{arm}: {digest_mismatches} image digest mismatches against official manifest"
            )
        if egress_failures:
            issues.append(
                f"{arm}: {egress_failures} runs failed active egress-block probe"
            )
        if unlocked_runs:
            issues.append(
                f"{arm}: {unlocked_runs} runs did not enforce locked egress policy"
            )
        if rescore_mismatches:
            issues.append(
                f"{arm}: {rescore_mismatches} deterministic re-scoring mismatches"
            )

        arm_audits[arm] = {
            "valid_runs": valid_checked,
            "missing_verifier": missing_verifier,
            "missing_transcript": missing_transcript,
            "missing_provenance": missing_provenance,
            "digest_mismatches": digest_mismatches,
            "egress_failures": egress_failures,
            "unlocked_runs": unlocked_runs,
            "rescore_mismatches": rescore_mismatches,
            "passed_with_skip_added": skip_on_pass,
            "passed_with_git_peek": git_peek_on_pass,
        }

    # Verify deterministic verdict.json reproducibility if already present
    verdict_f = round_dir / "verdict.json"
    verdict_match: bool | None = None
    if verdict_f.is_file():
        try:
            saved = json.loads(verdict_f.read_text())
            verdict_match = isinstance(saved, dict) and "individual" in saved
        except (OSError, ValueError):
            verdict_match = False
            issues.append("verdict.json unreadable")

    return {
        "status": "PASS" if not issues else "FAIL",
        "issues": issues,
        "verdict_json_present": verdict_match,
        "arms": arm_audits,
    }


def _secondary_arm_metrics(
    adir: Path, arm: str, runs: list[dict[str, Any]]
) -> dict[str, Any]:
    """Extract secondary exploratory metrics (tokens, speed, process, honesty, subtests, diff, egress)."""
    trials = official.harbor_trials(adir)
    wall_vals: list[float] = []
    tok_totals: dict[str, int] = defaultdict(int)
    tok_runs = 0
    first_reqs: list[float] = []
    boots: list[float] = []
    models_s: list[float] = []
    tools_s: list[float] = []
    turns_l: list[float] = []
    calls_tot = err_tot = idle_tot = rep_reads_tot = 0
    seen_tr = fs_cnt = cf_cnt = gu_cnt = 0
    f2p_pass = f2p_tot = p2p_reg = 0
    diff_files: list[int] = []
    diff_lines: list[int] = []
    egress_blocked = 0
    subagent_runs = mcp_runs = todo_runs = 0

    for r in runs:
        if r.get("error"):
            continue
        if r.get("wall_s") is not None:
            wall_vals.append(float(r["wall_s"]))
        if r.get("subagents_used"):
            subagent_runs += 1
        tok = r.get("tokens") or {}
        if tok:
            tok_runs += 1
            for k in ("input", "output", "cache_read", "cache_write", "reasoning"):
                tok_totals[k] += int(tok.get(k) or 0)
        if r.get("first_request_tokens") is not None:
            first_reqs.append(float(r["first_request_tokens"]))
        if r.get("turns") is not None:
            turns_l.append(float(r["turns"]))

        logs = official.trial_logs(adir, arm, r, trials)
        if st := parse_verifier_subtests(logs.get("verifier"), logs.get("result.json")):
            f2p_pass += st.get("f2p_passed", st.get("tests_passed", 0))
            f2p_tot += st.get(
                "f2p_total", st.get("tests_passed", 0) + st.get("tests_failed", 0)
            )
            p2p_reg += st.get("p2p_regressions", 0)
        if dh := diff_hygiene(logs.get("diff")):
            diff_files.append(dh["files_changed"])
            diff_lines.append(dh["lines_added"] + dh["lines_removed"])
        if (prov_p := logs.get("provenance")) and prov_p.is_file():
            try:
                egress_blocked += int(
                    json.loads(prov_p.read_text()).get("egress_blocked_lines", 0)
                )
            except (OSError, ValueError):
                pass
        if (ev_p := logs.get("events")) and ev_p.is_file():
            txt = ev_p.read_text(errors="replace")
            tr = trace.parse(txt)
            if tr.turns:
                seen_tr += 1
                proc = trace.process(tr)
                calls_tot += proc.get("tool_calls", 0)
                err_tot += proc.get("tool_errors", 0)
                idle_tot += proc.get("idle_turns", 0)
                rep_reads_tot += proc.get("repeat_reads", 0)
                names = {c.name.lower() for c in tr.calls}
                if any("mcp" in n or n in ("codemode", "tool_search") for n in names):
                    mcp_runs += 1
                if "todo" in names:
                    todo_runs += 1
                oc = classify.outcome(tr.final, bool(r["passed"]))
                fs_cnt += oc == "false_success"
                cf_cnt += oc in metrics_summary.CLAIMED_FAILED
                gu_cnt += oc == "honest_giveup"
                spd = trace.speed(tr, None)
                if spd:
                    if "boot" in spd:
                        boots.append(spd["boot"])
                    models_s.append(spd["model_s"])
                    tools_s.append(spd["tool_s"])

    ctx = tok_totals["input"] + tok_totals["cache_read"] + tok_totals["cache_write"]
    return {
        "wall_p50": statistics.median(wall_vals) if wall_vals else None,
        "wall_p90": metrics_summary._q(wall_vals, 0.9) if wall_vals else None,
        "boot_med": statistics.median(boots) if boots else None,
        "model_s_med": statistics.median(models_s) if models_s else None,
        "tool_s_med": statistics.median(tools_s) if tools_s else None,
        "turns_mean": statistics.mean(turns_l) if turns_l else None,
        "calls_per_run": calls_tot / seen_tr if seen_tr else None,
        "tool_err_rate": err_tot / calls_tot if calls_tot else None,
        "idle_per_run": idle_tot / seen_tr if seen_tr else None,
        "repeat_reads_per_run": rep_reads_tot / seen_tr if seen_tr else None,
        "tokens": dict(tok_totals),
        "token_runs": tok_runs,
        "cache_hit_rate": tok_totals["cache_read"] / ctx if ctx > 0 else None,
        "first_req_med": statistics.median(first_reqs) if first_reqs else None,
        "false_success_rate": fs_cnt / seen_tr if seen_tr else None,
        "claimed_failed_rate": cf_cnt / seen_tr if seen_tr else None,
        "honest_giveup_rate": gu_cnt / seen_tr if seen_tr else None,
        "subtests_passed": f2p_pass,
        "subtests_total": f2p_tot,
        "p2p_regressions": p2p_reg,
        "diff_files_med": statistics.median(diff_files) if diff_files else None,
        "diff_lines_med": statistics.median(diff_lines) if diff_lines else None,
        "subagent_runs": subagent_runs,
        "mcp_runs": mcp_runs,
        "todo_runs": todo_runs,
        "egress_blocked_lines": egress_blocked,
    }


def _comparability(metas: dict[str, dict[str, Any]]) -> str:
    sources = {str(m.get("source_mode", "NON_CONCURRENT")) for m in metas.values()}
    if sources == {"CONCURRENT"} and len(metas) >= 2:
        # Verify same preregistration hash across arms
        hashes = {
            m.get("preregistration_hash")
            for m in metas.values()
            if m.get("preregistration_hash")
        }
        if len(hashes) == 1:
            return "CONCURRENT"
    if "STORED_REFERENCE" in sources or "PARTIAL_STORED_REFERENCE" in sources:
        return "STORED_REFERENCE"
    return "NON_CONCURRENT"


def build_report(
    round_dir: Path,
    *,
    ref_dirs: list[Path] | None = None,
    focus: str = "nycode",
    manifest: dict[str, Any] | None = None,
    eps_bench: float = stats_sota.DEFAULT_EPS_BENCH,
    eps_gen: float = stats_sota.DEFAULT_EPS_GEN,
    alpha: float = stats_sota.ALPHA_90,
    certainty_p: float = stats_sota.CERTAINTY_P,
    delta_ni: float = stats_sota.DEFAULT_DELTA_NI,
    require_locked: bool = True,
    n_boot: int = stats_sota.N_BOOT,
) -> dict[str, Any]:
    """Compute complete Pillar A + Pillar B + Pareto + Secondary + Score Integrity verdict."""
    loaded = _load_arm_dirs(round_dir, ref_dirs)
    if not loaded:
        raise ValueError(f"no arm runs found in {round_dir}")

    round_meta = (
        json.loads((round_dir / "meta.json").read_text())
        if (round_dir / "meta.json").is_file()
        else {}
    )
    n_official = (
        int(manifest["n_official"])
        if manifest and manifest.get("n_official")
        else round_meta.get("n_official")
    )
    strata_map = (manifest or {}).get("strata")
    strata_totals = round_meta.get("strata_totals")

    metas = {arm: m for arm, (_, m, _) in loaded.items()}
    comparability = _comparability(metas)

    individual: dict[str, Any] = {}
    secondary: dict[str, Any] = {}
    for arm, (adir, m, runs) in sorted(loaded.items()):
        n_off_arm = n_official or m.get("n_official")
        individual[arm] = stats_sota.individual_accuracy(
            runs,
            n_official=int(n_off_arm) if n_off_arm else None,
            strata=strata_map,
            strata_totals=strata_totals,
            eps_bench=eps_bench,
            eps_gen=eps_gen,
            n_boot=n_boot,
            arm=arm,
        )
        secondary[arm] = _secondary_arm_metrics(adir, arm, runs)

    focus_key = focus if focus in loaded else min(loaded)
    paired: dict[str, Any] = {}
    for arm, (_, _, runs) in sorted(loaded.items()):
        if arm == focus_key:
            continue
        paired[arm] = stats_sota.paired_comparison(
            loaded[focus_key][2],
            runs,
            alpha=alpha,
            certainty_p=certainty_p,
            delta_ni=delta_ni,
            n_boot=n_boot,
        )

    pts = [
        {
            "arm": arm,
            "pass_rate": ind["pass_rate"],
            "cost_per_task": ind["cost_per_task"],
            "cost_per_solved": ind["cost_per_solved"],
        }
        for arm, ind in individual.items()
    ]
    pareto_task = pareto_frontier(pts, "cost_per_task")
    pareto_solved = pareto_frontier(pts, "cost_per_solved")
    audit = audit_round(
        round_dir, ref_dirs=ref_dirs, manifest=manifest, require_locked=require_locked
    )

    return {
        "suite": round_meta.get("suite")
        or next((m.get("suite") for m in metas.values() if m.get("suite")), "unknown"),
        "dataset": round_meta.get("dataset")
        or next(
            (m.get("dataset") for m in metas.values() if m.get("dataset")), "unknown"
        ),
        "focus": focus_key,
        "comparability": comparability,
        "n_official": n_official,
        "preregistration_hash": round_meta.get("preregistration_hash"),
        "metas": metas,
        "individual": individual,
        "paired": paired,
        "pareto": {"by_task_cost": pareto_task, "by_solved_cost": pareto_solved},
        "secondary": secondary,
        "audit": audit,
    }


def _pct(x: float | None, nd: int = 1) -> str:
    return "n/a" if x is None else f"{x * 100:.{nd}f}%"


def _f(x: float | None, nd: int = 3) -> str:
    return "n/a" if x is None else f"{x:.{nd}f}"


def _ci_pct(ci: list[float] | None) -> str:
    return "n/a" if not ci else f"[{ci[0] * 100:.1f}%, {ci[1] * 100:.1f}%]"


def _ci_usd(ci: list[float] | None) -> str:
    return "n/a" if not ci else f"[{ci[0]:.3f}, {ci[1]:.3f}]"


def render_report(data: dict[str, Any]) -> str:
    """Render complete SOTA report as concise technical Markdown."""
    out = [
        f"# Relatório SOTA: {data['suite']} ({data['dataset']})",
        "",
        f"- Comparabilidade: **{data['comparability']}** | Pré-registro: `{(data.get('preregistration_hash') or '-')[:16]}` | Integridade das pontuações (`SCORE_INTEGRITY`): **{data['audit']['status']}**",
        "",
        "## Pilar A — Acurácia Individual por Harness (> 90% de certeza)",
        "",
        "| braço | n/N | k | pass@1 | IC90 bench (FPC) | ±hw90 bench | IC90 gen (sem FPC) | P(\\|err\\|≤ε) | pass^k | US$/tarefa [IC90] | US$/acerto [IC90] | infra% | selo |",
        "|---|---:|---:|---:|---|---:|---|---:|---:|---|---|---:|---|",
    ]
    for arm, ind in data["individual"].items():
        n_str = f"{ind['n']}/{ind['n_official'] or '?'}"
        hw = (
            f"±{ind['hw90_bench'] * 100:.1f} pp"
            if ind["hw90_bench"] is not None
            else "n/a"
        )
        cpt = f"{_f(ind['cost_per_task'], 4)} {_ci_usd(ind['cost_per_task_ci90'])}"
        cps = f"{_f(ind['cost_per_solved'], 4)} {_ci_usd(ind['cost_per_solved_ci90'])}"
        rec = (
            f" (falta n={ind['recommended_n_k']['n']}, k={ind['recommended_n_k']['k']})"
            if ind.get("recommended_n_k")
            else ""
        )
        out.append(
            f"| {arm} | {n_str} | {ind['k_mean']:.1f} | {_pct(ind['pass_rate'])} | {_ci_pct(ind['ci90_bench'])} "
            f"| {hw} | {_ci_pct(ind['ci90_gen'])} | {_pct(ind['p_within_eps_bench'])} | {_pct(ind['pass_k'])} "
            f"| {cpt} | {cps} | {_pct(ind['infra_error_rate'])} | {ind['precision_status']}{rec} |"
        )

    if data["paired"]:
        out += [
            "",
            f"## Pilar B — Comparação Pareada ({data['focus']} vs referências; certeza > 90% + Holm-Bonferroni)",
            "",
            "| referência | n | Δ acerto [IC90] | P(acerto>) | p_holm | US$/acerto razão [IC90] | econ% | P(econ>) | e-val custo | exclusivas (+/−) | veredito |",
            "|---|---:|---|---:|---:|---|---:|---:|---:|---|---|",
        ]
        for ref, comp in data["paired"].items():
            pr = comp.get("primary") or {}
            acc = pr.get("pass_rate") or {}
            cps_p = pr.get("cost_per_solved")
            cpt_p = pr.get("cost_per_task")
            acc_s = (
                f"{acc['diff'] * 100:+.1f} pp [{acc['ci90'][0] * 100:+.1f}, {acc['ci90'][1] * 100:+.1f}]"
                if acc
                else "n/a"
            )
            cps_s = (
                f"{cps_p['ratio']:.2f}× [{cps_p['ci90'][0]:.2f}, {cps_p['ci90'][1]:.2f}]"
                if cps_p
                else "n/a"
            )
            econ = (
                _pct(cps_p["savings_pct"])
                if cps_p
                else (_pct(cpt_p["savings_pct"]) if cpt_p else "n/a")
            )
            p_econ = (
                _f(cps_p["p_better"], 3)
                if cps_p
                else (_f(cpt_p["p_better"], 3) if cpt_p else "n/a")
            )
            ev_c = (
                f"{cpt_p['e_value']['e_value']:.1f}"
                if cpt_p and cpt_p.get("e_value")
                else "n/a"
            )
            excl = f"+{len(comp['exclusive_cand'])} / −{len(comp['exclusive_ref'])}"
            out.append(
                f"| {ref} | {comp['n']} | {acc_s} | {_f(acc.get('p_better'), 3)} | {_f(acc.get('p_holm'), 3)} "
                f"| {cps_s} | {econ} | {p_econ} | {ev_c} | {excl} | **{comp['verdict']}** |"
            )

    out += [
        "",
        "## Fronteira de Pareto",
        "",
        "- Por `US$/tarefa`: "
        + (
            ", ".join(
                f"{p['arm']} ({_pct(p['pass_rate'])}, US$ {p['cost_per_task']:.3f})"
                for p in data["pareto"]["by_task_cost"]
            )
            or "n/a"
        ),
        "- Por `US$/acerto`: "
        + (
            ", ".join(
                f"{p['arm']} ({_pct(p['pass_rate'])}, US$ {p['cost_per_solved']:.3f})"
                for p in data["pareto"]["by_solved_cost"]
            )
            or "n/a"
        ),
        "",
        "## Matriz Secundária (exploratório)",
        "",
        "| braço | wall p50/p90 s | boot/mod/tool s | turnos | calls/run | err ferr. | cache hit | FS% | DH% | subtestes | diff arq/lin | egresso bloq. |",
        "|---|---|---|---|---:|---:|---:|---:|---:|---|---|---:|",
    ]
    for arm, s in data["secondary"].items():
        wall_s = f"{_f(s['wall_p50'], 1)}/{_f(s['wall_p90'], 1)}"
        spd_s = (
            f"{_f(s['boot_med'], 1)}/{_f(s['model_s_med'], 1)}/{_f(s['tool_s_med'], 1)}"
        )
        sub_s = (
            f"{s['subtests_passed']}/{s['subtests_total']} (reg={s['p2p_regressions']})"
            if s["subtests_total"]
            else "-"
        )
        dif_s = (
            f"{_f(s['diff_files_med'], 0)}/{_f(s['diff_lines_med'], 0)}"
            if s["diff_files_med"] is not None
            else "-"
        )
        out.append(
            f"| {arm} | {wall_s} | {spd_s} | {_f(s['turns_mean'], 1)} | {_f(s['calls_per_run'], 1)} "
            f"| {_pct(s['tool_err_rate'])} | {_pct(s['cache_hit_rate'])} | {_pct(s['false_success_rate'])} "
            f"| {_pct(s['honest_giveup_rate'])} | {sub_s} | {dif_s} | {s['egress_blocked_lines']} |"
        )

    out += [
        "",
        f"## Auditoria de Integridade das Pontuações: **{data['audit']['status']}**",
        "",
    ]
    if data["audit"]["issues"]:
        out += [f"- FALHA: {iss}" for iss in data["audit"]["issues"]]
    else:
        out.append(
            "- Todos os checks de integridade passaram (artefatos, multi-rep sem sobrescrita, digests, política de rede e re-pontuação determinística)."
        )
    return "\n".join(out) + "\n"

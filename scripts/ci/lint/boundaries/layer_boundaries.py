#!/usr/bin/env python3
"""Declarative architectural boundary and pure-core determinism linter.

Enforces:
1. Strict acyclic package dependency rules across `packages/*` (`PACKAGE_REQUIRES`).
2. Core isolation in `packages/coding-agent/src/core` and in the low-level areas beside it
   (`LOW_LEVEL_AREAS`): no upward imports into `extensions/*` or `modes/*` outside
   `extensions/_shared/` and explicit seams.
3. Extension isolation in `packages/coding-agent/src/extensions/<ext>/` (cross-extension
   value imports must be declared in `EXTENSION_REQUIRES`; prefer `extensions/_shared/`).
4. Pure-core determinism in `packages/schema/src/` (no `eval`, `new Function`, `fetch`,
   `Math.random`, or dynamic `import()`).

Type-only imports (`import type` / `export type`) are ignored because Node erases them.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

SPEC_RE = re.compile(
    r"""(?:^|\n)\s*(?:import|export)\s+(?!type\s)(?:[^;]*?\sfrom\s*)?["']([^"']+)["']"""
)
PURE_FORBIDDEN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("eval()", re.compile(r"(?<![.\w$])eval\s*\(")),
    ("new Function()", re.compile(r"\bnew\s+Function\s*\(")),
    ("fetch()", re.compile(r"(?<![.\w$])fetch\s*\(")),
    ("Math.random()", re.compile(r"\bMath\.random\s*\(")),
    ("dynamic import()", re.compile(r"(?<![.\w$])import\s*\(")),
)

PACKAGE_REQUIRES: dict[str, frozenset[str]] = {
    "schema": frozenset(),
    "telemetry": frozenset(),
    "ai": frozenset({"schema", "telemetry"}),
    "tui": frozenset({"schema", "telemetry"}),
    "mcp": frozenset({"schema", "telemetry"}),
    "codemode": frozenset({"schema", "telemetry"}),
    "chord": frozenset({"schema", "telemetry"}),
    "agent": frozenset({"ai", "schema", "telemetry"}),
    "durable": frozenset({"ai", "chord", "codemode", "schema", "telemetry"}),
    "env": frozenset({"durable", "chord", "ai", "schema", "telemetry"}),
    "coding-agent": frozenset(
        {"agent", "ai", "codemode", "mcp", "tui", "schema", "telemetry"}
    ),
    "evals": frozenset({"coding-agent", "ai", "agent", "schema", "telemetry"}),
}

CORE_ALLOWED_EXTENSION_SEAMS: frozenset[tuple[str, str]] = frozenset(
    {
        (
            "packages/coding-agent/src/core/permissions/bypass-command.ts",
            "packages/coding-agent/src/extensions/transcript-rendering/icons.ts",
        ),
        (
            "packages/coding-agent/src/core/permissions/gate.ts",
            "packages/coding-agent/src/extensions/claude-hooks/claude-tools.ts",
        ),
        (
            "packages/coding-agent/src/core/providers/radius/radius-mcp.ts",
            "packages/coding-agent/src/extensions/mcp/config.ts",
        ),
    }
)

# The areas of `packages/coding-agent/src/` below `core`, `extensions` and `modes` (the former
# `src/utils`). The rule sees only the directories listed here: add a new low-level one.
LOW_LEVEL_AREAS: frozenset[str] = frozenset(
    {
        "async",
        "browser",
        "clipboard",
        "fs",
        "git",
        "image",
        "management-http",
        "process",
        "self-update",
        "syntax-highlight",
        "terminal",
        "text",
    }
)

EXTENSION_REQUIRES: dict[str, frozenset[str]] = {
    "auto-resume": frozenset({"transcript-rendering"}),
    "claude-compat": frozenset({"subagent", "transcript-rendering"}),
    "claude-hooks": frozenset({"claude-compat", "env-settings"}),
    "claude-rules": frozenset({"context-file-imports"}),
    "claude-skills": frozenset({"claude-commands"}),
    "code-blocks": frozenset({"ui"}),
    "codemode": frozenset({"tool-search"}),
    "command-palette": frozenset(
        {"claude-compat", "dev-commands", "sheet-dialogs", "transcript-rendering"}
    ),
    "diagnostics": frozenset({"sheet-dialogs", "transcript-rendering"}),
    "effort-sandwich": frozenset({"headless-lean"}),
    "footer": frozenset({"transcript-rendering", "ui"}),
    "goal": frozenset({"claude-hooks", "plan-mode"}),
    "hook-message-view": frozenset({"transcript-rendering", "ui"}),
    "image-open": frozenset({"transcript-rendering"}),
    "mcp": frozenset({"codemode", "run", "tool-search"}),
    "model-lock": frozenset({"subagent"}),
    "monitor": frozenset({"run"}),
    "notify": frozenset({"sheet-dialogs", "todo", "ui"}),
    "plan-gate": frozenset({"completion-gate", "plan-mode", "transcript-rendering"}),
    "plan-mode": frozenset({"goal", "subagent"}),
    "queued-messages": frozenset({"transcript-rendering"}),
    "run": frozenset({"subagent", "todo"}),
    "sheet-dialogs": frozenset({"ui"}),
    "status-line": frozenset(
        {"claude-compat", "claude-hooks", "output-styles", "subagent"}
    ),
    "subagent": frozenset(
        {"claude-skills", "memory", "prefix-cache-1h", "todo", "transcript-rendering"}
    ),
    "transcript-rendering": frozenset({"status-line", "todo", "ui"}),
    "ui": frozenset({"claude-compat", "sheet-dialogs", "transcript-rendering"}),
}


def strip_comments_and_strings(source: str) -> str:
    """Blank out JS/TS comments and string literals while keeping line structure."""
    out: list[str] = []
    i = 0
    n = len(source)
    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            while i < n and source[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                if source[i] == "\n":
                    out.append("\n")
                i += 1
            i += 2
        elif ch in ("'", '"', "`"):
            quote = ch
            out.append(" ")
            i += 1
            while i < n and source[i] != quote:
                if source[i] == "\\":
                    i += 2
                    continue
                if source[i] == "\n":
                    out.append("\n")
                i += 1
            i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def resolve_relative_target(from_file: Path, spec: str) -> Path | None:
    base = (from_file.parent / spec).resolve()
    for candidate in (base, base.with_suffix(".ts"), base / "index.ts"):
        if candidate.is_file():
            return candidate
    return None


def iter_source_files(root: Path, only_files: set[str] | None = None) -> list[Path]:
    pkg_root = root / "packages"
    if not pkg_root.is_dir():
        return []
    result: list[Path] = []
    for ts in sorted(pkg_root.rglob("*.ts")):
        if ts.name.endswith(".d.ts"):
            continue
        rel = ts.relative_to(root).as_posix()
        parts = rel.split("/")
        if any(seg in ("node_modules", "dist", "test", "examples") for seg in parts):
            continue
        if only_files is not None and rel not in only_files:
            continue
        result.append(ts)
    return result


def check_file(root: Path, ts: Path) -> list[str]:
    errors: list[str] = []
    rel = ts.relative_to(root).as_posix()
    parts = rel.split("/")
    if len(parts) < 3 or parts[0] != "packages":
        return errors
    pkg = parts[1]
    allowed_pkgs = PACKAGE_REQUIRES.get(pkg)
    text = ts.read_text(encoding="utf-8", errors="replace")

    if rel.startswith("packages/schema/src/"):
        stripped = strip_comments_and_strings(text)
        for label, rx in PURE_FORBIDDEN_PATTERNS:
            if rx.search(stripped):
                errors.append(
                    f"{rel}: pure-core module must not use non-deterministic or dynamic `{label}`"
                )

    for match in SPEC_RE.finditer(text):
        spec = match.group(1)
        if spec.startswith("@nycode/"):
            target_pkg = spec.split("/")[1]
            if target_pkg == "agent-core":
                target_pkg = "agent"
            if (
                target_pkg != pkg
                and allowed_pkgs is not None
                and target_pkg not in allowed_pkgs
            ):
                errors.append(
                    f"{rel}: package `{pkg}` cannot import `@nycode/{spec.split('/')[1]}` "
                    f"(allowed: {sorted(allowed_pkgs)})"
                )
            continue

        if not spec.startswith("."):
            continue

        resolved = resolve_relative_target(ts, spec)
        if resolved is None:
            continue
        try:
            trel = resolved.relative_to(root).as_posix()
        except ValueError:
            continue
        tparts = trel.split("/")
        if (
            tparts[0] == "packages"
            and tparts[1] != pkg
            and allowed_pkgs is not None
            and tparts[1] not in allowed_pkgs
        ):
            errors.append(
                f"{rel}: package `{pkg}` cannot import `{trel}` across package boundary"
            )
            continue

        if (
            pkg == "coding-agent"
            and len(parts) >= 4
            and len(tparts) >= 4
            and parts[2] == "src"
            and tparts[2] == "src"
        ):
            src_area = parts[3]
            dst_area = tparts[3]
            if src_area in LOW_LEVEL_AREAS and dst_area in ("extensions", "modes"):
                errors.append(
                    f"{rel}: `src/{src_area}/` cannot import upward from `src/{dst_area}/` (`{trel}`)"
                )
            elif src_area == "core" and dst_area == "extensions":
                if (
                    len(tparts) >= 5
                    and tparts[4] != "_shared"
                    and (rel, trel) not in CORE_ALLOWED_EXTENSION_SEAMS
                ):
                    errors.append(
                        f"{rel}: `src/core/` cannot import private extension `{trel}` "
                        "(extract shared contract into `src/extensions/_shared/`)"
                    )
            elif (
                src_area == "extensions"
                and dst_area == "extensions"
                and len(parts) >= 5
                and len(tparts) >= 5
            ):
                ext_a = parts[4]
                ext_b = tparts[4]
                if ext_a not in ("_shared", "index.ts") and ext_b not in (
                    "_shared",
                    ext_a,
                ):
                    allowed_exts = EXTENSION_REQUIRES.get(ext_a, frozenset())
                    if ext_b not in allowed_exts:
                        errors.append(
                            f"{rel}: extension `{ext_a}` cannot import sibling extension `{ext_b}` (`{trel}`); "
                            "move shared code to `extensions/_shared/`"
                        )
    return errors


def check_repository(root: Path, only_files: set[str] | None = None) -> list[str]:
    files = iter_source_files(root, only_files)
    errors: list[str] = []
    for ts in files:
        errors.extend(check_file(root, ts))
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=".", help="Repository root directory")
    parser.add_argument(
        "--stdin-files",
        action="store_true",
        help="Read newline-delimited changed file paths from stdin",
    )
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    only: set[str] | None = None
    if args.stdin_files:
        only = {line.strip() for line in sys.stdin if line.strip()}
    errors = check_repository(root, only)
    for err in errors:
        print(err)
    checked = len(iter_source_files(root, only))
    print(f"layer-boundaries: {checked} files checked, {len(errors)} violation(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

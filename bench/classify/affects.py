"""Does a PR change the Nycode product's FUNCTIONAL behavior? Decides whether bench-pr spends a benchmark round.

Fail closed: any path not proven non-functional is functional. The lists are the owner's proposal of
docs/migration/nycode-core/09 §3.2 (D-21); the rule record is docs/bench/RUNBOOK.md.

non-functional = docs, repo tooling (CI, hooks, release checks), the benchmark's own infra, tests, licence and dotfiles,
`apps/**` (outside the gates, D-23), pure-UI paths (themes, statusline, the TUI package, interactive mode, HTML
export, visual extensions; D-64) and developer tooling the arm never loads (`DEV`, checked against the esbuild
metafile of every arm build by `misclassified_inputs`).
functional on purpose = `packages/*/src/**` of any extension, markdown included (copy-assets copies src/**/*.md
prompts into dist and config.ts reads them at run time), minus tests and the UI extensions, everything under
`packages/*/resources/{agents,skills,commands,rules,instructions,hooks}/` (prompts, even markdown), package.json and
the lockfile (dependencies). A package.json diff that only adds or removes `files` entries is non-functional when
every touched entry is (the `files` field replaces the old publish.list).
"""

import fnmatch
import json
import posixpath
import re
import shlex
import subprocess
from pathlib import Path, PurePosixPath
from typing import Any

PROMPT_DIRS = ("agents", "skills", "commands", "rules", "instructions", "hooks")
PROMPTS = tuple(f"packages/*/resources/{d}/*" for d in PROMPT_DIRS)
# Pure UI: what the user sees, never what the agent is told or can do, nor what it sends to the model (D-64: the
# benchmark runs on prompts, model communication and agent behavior only). `session-title` stays functional: it calls
# the model.
UI_EXTENSIONS = (
    "ui",
    "transcript-rendering",
    "footer",
    "sticky-prompt",
    "chat-margin",
    "code-blocks",
    "status-line",
    "image-open",
    "hook-message-view",
    "sound-notify",
    "notify",
    "avisos",
    "dev-commands",
)
UI = (
    "packages/*/resources/themes/*",
    "packages/*/resources/statusline/*",
    "packages/tui/*",
    "packages/coding-agent/src/modes/interactive/*",
    "packages/coding-agent/src/core/export-html/*",
    *(f"packages/*/src/extensions/{d}/*" for d in UI_EXTENSIONS),
)
DOCS = ("docs/*", "packages/*/docs/*")
REPO = (
    ".github/*",
    ".husky/*",
    ".githooks/*",
    "scripts/ci/*",
    "scripts/check-*",
    "scripts/*/check-*",
    "bench/*",
    ".pre-commit-config.yaml",
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".leak-allow",
    ".gitleaks.toml",
    ".gitleaksignore",
    "LICENSE",
    "NOTICE",
)
APPS = ("apps/*",)  # D-23: outside the gates
SRC = ("packages/*/src/*",)
TESTS = ("packages/*/test/*",)
TEST_NAMES = ("*.test.ts", "*.test.mjs", "test_*.py", "*_test.py", "test_*.sh")
# Developer tooling the benchmarked arm never loads: not a bundle input (bench/arms/nycode fails the build when one
# is, see `misclassified_inputs`), not copied into dist, not read from the stage.
DEV = (
    "scripts/fork/*",
    "scripts/harness/*",
    "scripts/build-binaries.sh",
    "packages/*/examples/*",
    "packages/*/schemas/*",
    "packages/*/vitest.config.ts",
    "packages/*/vitest.*.config.ts",
    "vitest.base.ts",
    "vitest.config.ts",
    "biome.json",
    ".claude/*",
    ".nycode/*",
    "packages/evals/*",
    "packages/env/daemon/*",
)
# Read by bench/arms/nycode at run time although its directory is DEV.
ARM_INPUTS = ("packages/coding-agent/examples/config/mcp.json",)


def _any(p: str, globs: tuple[str, ...]) -> bool:
    return any(fnmatch.fnmatchcase(p, g) for g in globs)


def _seg_any(p: str, globs: tuple[str, ...]) -> bool:
    """Segment-wise match: `*` stays inside one path segment, a trailing `/*` takes the whole subtree. So
    `packages/*/schemas/*` never matches `packages/x/src/schemas/y.ts`."""
    parts = p.split("/")
    for g in globs:
        segs = g.split("/")
        subtree = segs[-1] == "*" and len(segs) > 1
        head = segs[:-1] if subtree else segs
        if (len(parts) > len(head) if subtree else len(parts) == len(head)) and all(
            fnmatch.fnmatchcase(x, s) for x, s in zip(parts, head, strict=False)
        ):
            return True
    return False


def classify_path(p: str) -> tuple[bool, str]:
    """(is_functional, reason). `*` in the globs crosses `/`, so `docs/*` is the whole tree."""
    pp = PurePosixPath(p)
    if _any(p, PROMPTS):
        return True, "prompt shipped with the agent"
    if p in ARM_INPUTS:
        return True, "read by the benchmark arm"
    if _any(p, UI):
        return False, "ui"
    if _any(p, TESTS) or _any(pp.name, TEST_NAMES) or "tests" in pp.parts[:-1]:
        return False, "test"
    if _seg_any(p, DOCS):  # segment-based: packages/x/src/docs/a.ts is source, not docs
        return False, "docs"
    if _any(p, REPO):
        return False, "repo tooling"
    if _any(p, APPS):
        return False, "apps outside the gates"
    if _seg_any(p, DEV):
        return False, "developer tooling outside the arm"
    if _any(
        p, SRC
    ):  # any extension: copy-assets ships src/**/*.md prompts into dist, config.ts reads them
        return True, "package source or runtime asset"
    if p.endswith(".md"):
        return False, "docs"
    if pp.name in ("package.json", "package-lock.json"):
        return True, "dependencies and package contents"
    return True, "not proven non-functional"


_COPY = re.compile(r"package-files\.mjs copy (.+?)(?= && |$)")


def copy_asset_sources(repo: Path) -> list[str]:
    """Repo-relative files the `copy-assets` script of every packages/*/package.json copies into dist (all but the
    last argument of each `package-files.mjs copy`, globs expanded; a script that does not parse raises). They are read at run time but are not bundle
    inputs, so bundle-guard checks them too."""
    out: list[str] = []
    for pkg in sorted(repo.glob("packages/*/package.json")):
        script = json.loads(pkg.read_text()).get("scripts", {}).get("copy-assets", "")
        matches = list(_COPY.finditer(script))
        if (
            script and not matches
        ):  # fail closed: an unparsed script could ship unchecked files
            raise ValueError(f"{pkg}: copy-assets script not understood: {script!r}")
        for m in matches:
            for src in shlex.split(m.group(1))[:-1]:
                out += [
                    f.relative_to(repo).as_posix()
                    for f in sorted(pkg.parent.glob(src))
                    if f.is_file()
                ]
    return out


def _sources(inp: str) -> list[str]:
    """A bundle input and, for compiled workspace output, the source it comes from (packages/x/dist/a.js ->
    packages/x/src/a.ts)."""
    parts = inp.split("/")
    if len(parts) > 3 and parts[0] == "packages" and parts[2] == "dist":
        src = "/".join([*parts[:2], "src", *parts[3:]])
        return [inp, src.removesuffix(".js") + ".ts"]
    return [inp]


def misclassified_inputs(inputs: list[str]) -> list[str]:
    """Bundle inputs (esbuild metafile keys, repo-relative) that the path rules call non-functional for a reason
    other than UI. Non-empty means a PR could change the arm and skip its round."""
    bad = []
    for inp in inputs:
        for p in _sources(inp.replace("\\", "/")):
            fn, why = classify_path(p)
            if not fn and why != "ui":
                bad.append(f"{p}: {why}")
    return sorted(set(bad))


def _entry_inert(path: str) -> bool:
    """A `files` entry (repo-relative) is inert when the file, or anything under it, is non-functional."""
    return not classify_path(path)[0] or not classify_path(path + "/_")[0]


def classify(
    files: list[str], files_changes: dict[str, list[str]]
) -> tuple[bool, list[tuple[str, bool, str]]]:
    """files_changes: package.json path -> repo-relative `files` entries the PR added or removed, present only when
    nothing else in that package.json changed. Such a change is non-functional only when every entry is."""
    rows: list[tuple[str, bool, str]] = []
    for f in files:
        if f in files_changes:
            inert = bool(files_changes[f]) and all(
                _entry_inert(e) for e in files_changes[f]
            )
            why = (
                "files field: only non-functional entries"
                if inert
                else "files field ships functional paths"
            )
            rows.append((f, not inert, why))
        else:
            fn, why = classify_path(f)
            rows.append((f, fn, why))
    return (any(r[1] for r in rows) or not rows), rows


def _git(*a: str) -> str:
    return subprocess.run(
        ["git", *a], check=True, capture_output=True, text=True
    ).stdout


def _files_entries(pkg: dict[str, Any]) -> set[str] | None:
    files = pkg.get("files", [])
    if not isinstance(files, list) or not all(isinstance(e, str) for e in files):
        return None
    return set(files)


def _without_files(pkg: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in pkg.items() if k != "files"}


def _files_change(cwd: list[str], base: str, head: str, path: str) -> list[str] | None:
    """Repo-relative `files` entries added or removed in `path`, or None when anything else changed or the file
    cannot be read on both sides (added, deleted, not JSON): the caller then counts it as functional."""
    try:
        old = json.loads(_git(*cwd, "show", f"{base}:{path}"))
        new = json.loads(_git(*cwd, "show", f"{head}:{path}"))
    except (subprocess.CalledProcessError, json.JSONDecodeError):
        return None
    if not isinstance(old, dict) or not isinstance(new, dict):
        return None
    a, b = _files_entries(old), _files_entries(new)
    if _without_files(old) != _without_files(new) or a is None or b is None:
        return None
    pkg_dir = posixpath.dirname(path)
    return sorted(posixpath.normpath(posixpath.join(pkg_dir, e)) for e in a ^ b)


def evaluate(
    base: str, head: str, repo: Path | None = None
) -> tuple[bool, list[tuple[str, bool, str]]]:
    """Diff merge-base(base, head)..head. Any git failure raises: the caller must treat that as functional."""
    cwd = ["-C", str(repo)] if repo else []
    files = _git(*cwd, "diff", "--name-only", f"{base}...{head}").splitlines()
    mb = _git(*cwd, "merge-base", base, head).strip()
    changes: dict[str, list[str]] = {}
    for f in files:
        if PurePosixPath(f).name == "package.json":
            c = _files_change(cwd, mb, head, f)
            if c is not None:
                changes[f] = c
    return classify(files, changes)


def render(functional: bool, rows: list[tuple[str, bool, str]]) -> str:
    head = "functional" if functional else "non-functional"
    return "\n".join(
        [head, *(f"{'F' if fn else '-'} {p}: {why}" for p, fn, why in rows)]
    )

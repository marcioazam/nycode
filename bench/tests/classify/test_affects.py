"""bench-pr gate for the nycode monorepo: only PRs that change functional behavior spend a benchmark round (fail
closed). Non-functional list: docs/migration/nycode-core/09 §3.2 (D-21)."""

import json
import subprocess
from pathlib import Path

import pytest

from bench import run as rb
from bench.classify import affects


def verdict(*files: str, files_changes: dict[str, list[str]] | None = None) -> bool:
    return affects.classify(list(files), files_changes or {})[0]


@pytest.mark.parametrize(
    "files",
    [
        ("docs/a.md", "docs/specs/x.txt", "README.md", "AGENTS.md", "CHANGELOG.md"),
        ("packages/coding-agent/docs/usage.md", "packages/tui/README.md"),
        (".github/workflows/ci.yml", ".husky/pre-commit", "scripts/ci/run-static.sh"),
        ("scripts/check-leaks.sh", "scripts/dependencies/check-pinned-deps.mjs"),
        ("bench/run.py", "bench/tests/test_x.py", "bench/arms/nycode"),
        ("LICENSE", "NOTICE", ".gitignore", ".gitattributes", ".editorconfig"),
        (".gitleaks.toml", ".leak-allow", ".gitleaksignore", ".pre-commit-config.yaml"),
        (
            "packages/ai/test/provider-conformance/stream-lifecycle/stream.test.ts",
            "packages/coding-agent/test/suite/x.ts",
            "scripts/dependencies/check-runtime-deps.test.mjs",
            "bench/tests/test_y.py",
            "tools/test_z.py",
        ),
        ("apps/p2-mac/Sources/P2Mac/Brain.swift", "apps/p2-mac/Package.swift"),  # D-23
        (
            "packages/coding-agent/resources/themes/dark.json",
            "packages/coding-agent/resources/statusline/a.json",
            "packages/coding-agent/src/extensions/ui/diff.ts",
            "packages/coding-agent/src/extensions/transcript-rendering/tools.ts",
            "packages/coding-agent/src/extensions/hook-message-view/index.ts",
            "packages/coding-agent/src/extensions/footer/a.ts",
            "packages/coding-agent/src/extensions/sticky-prompt/a.ts",
        ),
        # D-64 (owner, 2026-11-24): UI is never benchmarked, wherever it lives
        (
            "packages/tui/src/a.ts",
            "packages/coding-agent/src/modes/interactive/interactive-mode.ts",
            "packages/coding-agent/src/core/export-html/template.css",
            "packages/coding-agent/src/extensions/sound-notify/a.ts",
            "packages/coding-agent/src/extensions/dev-commands/a.ts",
            "packages/coding-agent/src/extensions/status-line/index.ts",
            "packages/coding-agent/src/extensions/code-blocks/a.ts",
            "packages/coding-agent/src/extensions/avisos/index.ts",
        ),
    ],
)
def test_non_functional(files: tuple[str, ...]) -> None:
    assert verdict(*files) is False


@pytest.mark.parametrize(
    "files",
    [
        ("docs/a.md", "packages/coding-agent/src/core/x.ts"),
        (
            "packages/coding-agent/src/modes/print-mode.ts",
        ),  # the mode the benchmark runs
        (
            "packages/coding-agent/src/extensions/session-title/index.ts",
        ),  # calls the model
        ("packages/coding-agent/src/extensions/mcp/a.ts",),  # not a UI extension
        ("packages/coding-agent/src/extensions/queued-messages/a.ts",),
        ("packages/coding-agent/src/extensions/import-claude-session/a.ts",),
        (
            "packages/coding-agent/src/extensions/ui-extra/a.ts",
        ),  # prefix is not the dir
        ("packages/coding-agent/resources/agents/a.md",),
        ("packages/coding-agent/resources/skills/x/SKILL.md",),
        ("packages/coding-agent/resources/commands/c.md",),
        ("packages/coding-agent/resources/rules/r.md",),
        ("packages/coding-agent/resources/instructions/i.md",),
        ("packages/coding-agent/resources/hooks/guard.py",),
        (
            "packages/coding-agent/resources/skills/x/test_a.py",
        ),  # prompts win over test names
        ("package.json",),
        ("packages/ai/package.json",),
        ("package-lock.json",),
        ("scripts/build/build-coding-agent-bundle.mjs",),
        ("something/unknown.bin",),
        (),  # empty diff: nothing proven
    ],
)
def test_functional(files: tuple[str, ...]) -> None:
    assert verdict(*files) is True


# The 13 of the last 120 main commits that paid a full round only through these paths (RUNBOOK, 2026-12-01).
@pytest.mark.parametrize(
    "path",
    [
        "scripts/fork/post.sh",
        "scripts/harness/port-agents.py",
        "scripts/build-binaries.sh",
        "packages/coding-agent/examples/extensions/hello.ts",
        "packages/coding-agent/schemas/settings.schema.json",
        "packages/coding-agent/vitest.config.ts",
        "packages/evals/vitest.evals.config.ts",
        "vitest.base.ts",
        "biome.json",
        ".claude/settings.json",
        ".nycode/agents/reviewer.md",
        "packages/evals/src/run.ts",
        "packages/env/daemon/src/main.rs",
    ],
)
def test_developer_tooling_is_non_functional(path: str) -> None:
    assert affects.classify_path(path) == (False, "developer tooling outside the arm")


@pytest.mark.parametrize(
    "path",
    [
        "packages/coding-agent/examples/config/mcp.json",  # bench/arms/nycode copies it into the stage
        "packages/coding-agent/src/core/schemas/tool.ts",  # `*` does not cross a segment
        "packages/coding-agent/src/examples/a.ts",
        "packages/env/src/index.ts",
        "scripts/build/build-coding-agent-bundle.mjs",
        "tsconfig.base.json",
    ],
)
def test_developer_tooling_globs_stay_narrow(path: str) -> None:
    assert affects.classify_path(path)[0] is True


def test_misclassified_inputs_maps_dist_to_source() -> None:
    ok = [
        "packages/coding-agent/dist/core/agent.js",
        "node_modules/undici/index.js",
        "packages/tui/dist/tui.js",  # UI: deliberately not benchmarked (D-64)
    ]
    assert affects.misclassified_inputs(ok) == []
    bad = ["packages/evals/dist/run.js", "packages/coding-agent/examples/a.js"]
    assert affects.misclassified_inputs(bad) == [
        "packages/coding-agent/examples/a.js: developer tooling outside the arm",
        "packages/evals/dist/run.js: developer tooling outside the arm",
        "packages/evals/src/run.ts: developer tooling outside the arm",
    ]


def test_package_json_files_field_replaces_publish_list() -> None:
    pj = "packages/coding-agent/package.json"
    assert verdict(pj, files_changes={pj: ["packages/coding-agent/docs"]}) is False
    assert (
        verdict(
            pj,
            files_changes={
                pj: ["packages/coding-agent/CHANGELOG.md", "packages/coding-agent/docs"]
            },
        )
        is False
    )
    assert verdict(pj, files_changes={pj: ["packages/coding-agent/dist"]}) is True
    assert (
        verdict(
            pj,
            files_changes={
                pj: ["packages/coding-agent/docs", "packages/coding-agent/dist"]
            },
        )
        is True
    )
    assert verdict(pj) is True  # other keys changed (or unreadable): functional
    assert verdict(pj, files_changes={pj: []}) is True


def git(repo: Path, *a: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), "-c", "user.email=t@t", "-c", "user.name=t", *a],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def commit(repo: Path, msg: str) -> None:
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", msg)


def write_pkg(repo: Path, files: list[str], deps: dict[str, str] | None = None) -> None:
    d = repo / "packages/x"
    d.mkdir(parents=True, exist_ok=True)
    (d / "package.json").write_text(
        json.dumps({"name": "x", "files": files, "dependencies": deps or {}})
    )


def test_evaluate_reads_files_field_from_git(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    write_pkg(tmp_path, ["dist"])
    commit(tmp_path, "base")
    git(tmp_path, "checkout", "-qb", "pr")
    write_pkg(tmp_path, ["dist", "docs", "CHANGELOG.md"])
    commit(tmp_path, "docs in files")
    assert affects.evaluate("main", "pr", tmp_path)[0] is False
    write_pkg(tmp_path, ["dist", "docs", "CHANGELOG.md", "lib"])
    commit(tmp_path, "lib shipped")
    assert affects.evaluate("main", "pr", tmp_path)[0] is True
    git(tmp_path, "checkout", "-q", "main")
    git(tmp_path, "checkout", "-qb", "dep")
    write_pkg(tmp_path, ["dist"], {"left-pad": "1.0.0"})
    commit(tmp_path, "dependency")
    assert affects.evaluate("main", "dep", tmp_path)[0] is True


def test_evaluate_added_package_json_is_functional(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "README.md").write_text("x")
    commit(tmp_path, "base")
    git(tmp_path, "checkout", "-qb", "pr")
    write_pkg(tmp_path, ["docs"])
    commit(tmp_path, "new package")
    assert affects.evaluate("main", "pr", tmp_path)[0] is True


def test_render_lists_decision() -> None:
    f, rows = affects.classify(["docs/a.md"], {})
    assert affects.render(f, rows).splitlines() == [
        "non-functional",
        "- docs/a.md: docs",
    ]


def test_cli_against_real_git(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "README.md").write_text("a")
    commit(tmp_path, "base")
    git(tmp_path, "checkout", "-qb", "pr")
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/a.md").write_text("x")
    commit(tmp_path, "doc")
    args = ["affects", "--repo", str(tmp_path), "--base", "main", "--head", "pr"]
    assert rb.main(args) == 0
    assert capsys.readouterr().out.splitlines()[0] == "non-functional"
    (tmp_path / "x.ts").write_text("x")
    commit(tmp_path, "code")
    assert rb.main(args) == 0
    assert capsys.readouterr().out.splitlines()[0] == "functional"
    # bad ref: fail closed
    bad = ["affects", "--repo", str(tmp_path), "--base", "nope", "--head", "pr"]
    assert rb.main(bad) == 0
    assert capsys.readouterr().out.splitlines()[0] == "functional"


@pytest.mark.parametrize(
    "path",
    [
        "packages/coding-agent/src/extensions/subagent/agents/worker.md",
        "packages/coding-agent/src/extensions/_shared/builtin-styles/terse.md",
        "packages/ai/src/prompts/x.txt",
    ],
)
def test_src_assets_of_any_extension_are_functional(path: str) -> None:
    assert affects.classify_path(path)[0] is True


def test_src_tests_and_ui_stay_non_functional() -> None:
    assert affects.classify_path("packages/ai/src/x.test.ts")[0] is False
    assert (
        affects.classify_path("packages/coding-agent/src/extensions/ui/a.md")[0]
        is False
    )


def test_copy_asset_sources_follow_the_package_script(tmp_path: Path) -> None:
    pkg = tmp_path / "packages/p"
    (pkg / "src/a").mkdir(parents=True)
    (pkg / "src/a/x.md").write_text("x")
    (pkg / "src/a/y.txt").write_text("y")
    (pkg / "package.json").write_text(
        json.dumps(
            {
                "scripts": {
                    "copy-assets": 'node s/package-files.mjs copy "src/a/*.md" dist/a && node s/package-files.mjs copy src/a/y.txt dist/a'
                }
            }
        )
    )
    assert affects.copy_asset_sources(tmp_path) == [
        "packages/p/src/a/x.md",
        "packages/p/src/a/y.txt",
    ]


def test_copy_asset_sources_of_this_repo_are_all_functional() -> None:
    srcs = affects.copy_asset_sources(rb.REPO)
    assert any(s.endswith("subagent/agents/" + Path(s).name) for s in srcs)
    assert affects.misclassified_inputs(srcs) == []


def test_docs_are_only_the_package_docs_tree() -> None:
    assert affects.classify_path("packages/x/src/docs/a.ts") == (
        True,
        "package source or runtime asset",
    )
    assert affects.classify_path("packages/x/docs/a.md") == (False, "docs")


def test_copy_asset_sources_fail_closed_on_an_unparsed_script(tmp_path: Path) -> None:
    pkg = tmp_path / "packages/p"
    pkg.mkdir(parents=True)
    (pkg / "package.json").write_text(
        json.dumps({"scripts": {"copy-assets": "cp -r src/a dist/a"}})
    )
    with pytest.raises(ValueError, match="copy-assets"):
        affects.copy_asset_sources(tmp_path)
    (pkg / "package.json").write_text(
        json.dumps({"scripts": {"copy-assets": "node s/package-files.mjs copy 'a b"}})
    )
    with pytest.raises(ValueError):
        affects.copy_asset_sources(tmp_path)

"""Regression tests for S09R1-011: nycode-ui-final-gate tree_digest detects edits to already-dirty files."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

GATE_DIR = Path(__file__).resolve().parent
LIB_SH = GATE_DIR / "lib.sh"
GATE_SH = GATE_DIR / "nycode-ui-final-gate.sh"
E2E_SH = GATE_DIR / "terminal-sota/e2e.sh"


def git(repo: Path, *args: str) -> str:
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    out = subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", *args],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    return out.stdout.strip()


def digest(repo: Path) -> str:
    cmd = f'ROOT="$1"; W="$2"; FAIL=0; . "{LIB_SH}"; tree_digest "$ROOT"'
    out = subprocess.run(
        ["bash", "-euo", "pipefail", "-c", cmd, "_", str(repo), str(repo)],
        check=True,
        capture_output=True,
        text=True,
    )
    return out.stdout.strip()


def init_repo(repo: Path) -> None:
    git(repo, "init", "-q", "-b", "main")
    (repo / "tracked.txt").write_text("v1\n")
    git(repo, "add", "tracked.txt")
    git(repo, "commit", "-q", "-m", "init")


def test_tree_digest_detects_edit_to_already_dirty_tracked_file(tmp_path: Path) -> None:
    init_repo(tmp_path)
    (tmp_path / "tracked.txt").write_text("dirty-before\n")
    status_before = git(tmp_path, "status", "--porcelain")
    before = digest(tmp_path)

    (tmp_path / "tracked.txt").write_text("dirty-after\n")
    status_after = git(tmp_path, "status", "--porcelain")
    after = digest(tmp_path)

    assert status_before == status_after
    assert before != after


def test_tree_digest_detects_edit_to_already_untracked_file(tmp_path: Path) -> None:
    init_repo(tmp_path)
    untracked_dir = tmp_path / "notes"
    untracked_dir.mkdir()
    untracked_file = untracked_dir / "scratch.txt"
    untracked_file.write_text("before\n")
    status_before = git(tmp_path, "status", "--porcelain")
    before = digest(tmp_path)

    untracked_file.write_text("after\n")
    status_after = git(tmp_path, "status", "--porcelain")
    after = digest(tmp_path)

    assert status_before == status_after
    assert before != after


def test_tree_digest_is_stable_when_dirty_tree_is_untouched(tmp_path: Path) -> None:
    init_repo(tmp_path)
    (tmp_path / "tracked.txt").write_text("dirty\n")
    (tmp_path / "untracked.txt").write_text("hello\n")
    assert digest(tmp_path) == digest(tmp_path)


def test_structure_detects_oversized_harness_file_with_newline_in_name(
    tmp_path: Path,
) -> None:
    """The gate uses the same NUL-delimited contract as run-static for filenames git would C-quote."""
    init_repo(tmp_path)
    checker = tmp_path / "scripts/ci/lint/structure_changed.py"
    checker.parent.mkdir(parents=True)
    shutil.copyfile(
        Path(__file__).resolve().parents[2] / "ci/lint/structure_changed.py",
        checker,
    )
    oversized = tmp_path / "scripts/harness/bad\nname.py"
    oversized.parent.mkdir(parents=True)
    oversized.write_text("x = 1\n" * 801)
    git(tmp_path, "add", ".")

    cmd = f'ROOT="$1"; W="$2"; FAIL=0; . "{LIB_SH}"; structure'
    out = subprocess.run(
        ["bash", "-euo", "pipefail", "-c", cmd, "_", str(tmp_path), str(tmp_path)],
        check=False,
        capture_output=True,
        text=True,
    )
    assert out.returncode == 1
    assert "801 lines > 800" in out.stdout


def test_e2e_shell_quotes_paths_and_model_in_the_tmux_command() -> None:
    text = E2E_SH.read_text()
    assert "printf -v cli_q" in text
    assert "printf -v model_q" in text
    assert "node $cli_q --model $model_q" in text


def test_final_gate_uses_tree_digest_before_and_after() -> None:
    text = GATE_SH.read_text()
    assert 'B=$(tree_digest "$ROOT")' in text
    assert 'D=$(tree_digest "$ROOT")' in text
    assert "git status --porcelain | sha256sum" not in text

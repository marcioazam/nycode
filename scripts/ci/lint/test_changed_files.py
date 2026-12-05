"""changed-files.sh: NUL-delimited changed paths; upstream sync files equal to the rename image are skipped."""

import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "changed-files.sh"
RUN_STATIC = Path(__file__).resolve().parent.parent / "run-static.sh"
STRUCTURE_CHANGED = Path(__file__).resolve().parent / "structure_changed.py"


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


def changed(repo: Path, base: str) -> list[str]:
    out = subprocess.run(
        ["bash", str(SCRIPT)],
        cwd=repo,
        env={**os.environ, "BASE_SHA": base},
        check=True,
        capture_output=True,
    )
    raw = out.stdout
    if not raw:
        return []
    assert raw.endswith(b"\0"), f"expected NUL-delimited output, got {raw!r}"
    return [entry.decode("utf-8") for entry in raw[:-1].split(b"\0")]


def changed_auto(repo: Path) -> tuple[int, bytes, bytes]:
    env = {k: v for k, v in os.environ.items() if k != "BASE_SHA"}
    out = subprocess.run(
        ["bash", str(SCRIPT)], cwd=repo, env=env, check=False, capture_output=True
    )
    return out.returncode, out.stdout, out.stderr


def commit(repo: Path, files: dict[str, str], message: str) -> str:
    for name, text in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", message)
    return git(repo, "rev-parse", "HEAD")


def test_single_commit_repo_falls_back_to_the_empty_tree(tmp_path: Path) -> None:
    """The empty-tree fallback must not concatenate the failed HEAD~1 parse with the tree id."""
    git(tmp_path, "init", "-q", "-b", "main")
    commit(tmp_path, {"a.py": "x = 1\n"}, "initial")
    code, out, err = changed_auto(tmp_path)
    assert code == 0, err.decode()
    assert out == b"a.py\0"


def test_sync_skips_files_equal_to_the_image(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    base = commit(tmp_path, {"up.md": "old\n", "fork.md": "old\n"}, "base")
    commit(
        tmp_path,
        {"up.md": "new\n", "fork.md": "new\n"},
        "image\n\nUpstream-Commit: " + "a" * 40,
    )
    commit(tmp_path, {"fork.md": "resolved by the fork\n"}, "resolve")
    assert changed(tmp_path, base) == ["fork.md"]


def test_without_an_image_every_change_is_listed(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    base = commit(tmp_path, {"up.md": "old\n", "fork.md": "old\n"}, "base")
    commit(tmp_path, {"up.md": "new\n", "fork.md": "new\n"}, "ordinary change")
    assert changed(tmp_path, base) == ["fork.md", "up.md"]


def test_newline_filename_is_emitted_unquoted_and_nul_delimited(tmp_path: Path) -> None:
    """s09-004: paths git would C-quote (e.g. containing newline) are emitted verbatim, NUL-delimited."""
    git(tmp_path, "init", "-q", "-b", "main")
    base = commit(tmp_path, {"seed.txt": "seed\n"}, "base")
    commit(tmp_path, {"bad\nname.py": "x = 1\n", "ok.py": "y = 2\n"}, "add")
    assert changed(tmp_path, base) == ["bad\nname.py", "ok.py"]


def test_sync_image_handles_newline_filename(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q", "-b", "main")
    base = commit(tmp_path, {"seed.txt": "seed\n"}, "base")
    commit(
        tmp_path,
        {"up\nfile.py": "v1\n", "fork\nfile.py": "v1\n"},
        "image\n\nUpstream-Commit: " + "b" * 40,
    )
    commit(tmp_path, {"fork\nfile.py": "v2\n"}, "fork edit")
    assert changed(tmp_path, base) == ["fork\nfile.py"]


def test_run_static_selects_real_newline_files_for_lint_and_structure(
    tmp_path: Path,
) -> None:
    """s09-004: run-static selection and structure_changed.py handle NUL-delimited newline paths end to end."""
    git(tmp_path, "init", "-q", "-b", "main")
    base = commit(tmp_path, {"seed.txt": "seed\n"}, "base")
    py_name = "scripts/ci/bad\nname.py"
    sh_name = "scripts/ci/bad\nscript.sh"
    commit(
        tmp_path,
        {
            py_name: "x = 1\n" * 805,
            sh_name: "#!/usr/bin/env bash\necho ok\n",
            "node_modules/ignored.py": "x = 1\n",
        },
        "add newline code files",
    )

    # Extract run-static.sh's selection block (from CHANGED loading through MD selection) and evaluate in fixture repo.
    run_static_lines = RUN_STATIC.read_text().splitlines()
    start = next(
        i for i, ln in enumerate(run_static_lines) if "CIDIR/changed-files.sh" in ln
    )
    end = next(i for i, ln in enumerate(run_static_lines) if "pick '\\.md$'" in ln) + 1
    selection_snippet = "\n".join(run_static_lines[start:end])

    stub_ci = tmp_path / ".stub-ci"
    (stub_ci / "seams").mkdir(parents=True)
    (stub_ci / "changed-files.sh").symlink_to(SCRIPT)
    (stub_ci / "seams/seam-files.sh").write_text("#!/usr/bin/env bash\n")

    probe = f"""
set -uo pipefail
CIDIR="{stub_ci}"
BASE_SHA="{base}"
export BASE_SHA
{selection_snippet}
printf '::PY:'
for f in "${{PY[@]}}"; do printf '%s\\0' "$f"; done
printf '::SH:'
for f in "${{SH[@]}}"; do printf '%s\\0' "$f"; done
"""

    res = subprocess.run(
        ["bash", "-c", probe],
        cwd=tmp_path,
        check=True,
        capture_output=True,
    )
    _, after_py = res.stdout.split(b"::PY:", 1)
    py_part, sh_part = after_py.split(b"::SH:", 1)
    py_files = [p.decode("utf-8") for p in py_part.split(b"\0") if p]
    sh_files = [p.decode("utf-8") for p in sh_part.split(b"\0") if p]
    assert py_files == [py_name]
    assert sh_files == [sh_name]

    # Verify structure_changed.py -z inspects the real file (805 lines > 800).
    struct_res = subprocess.run(
        ["python3", str(STRUCTURE_CHANGED), "--root", str(tmp_path), "-z"],
        input=f"{py_name}\0{sh_name}\0".encode(),
        capture_output=True,
        check=False,
    )
    assert struct_res.returncode == 1
    assert "805 lines > 800" in struct_res.stdout.decode("utf-8")

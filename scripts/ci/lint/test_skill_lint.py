"""Self-test of skill_lint.py; run before the linter is trusted on the repo."""

import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent))
import skill_lint
import structure_changed

GOOD_DESC = "Does something useful for tests in a bounded way."


def make(
    root: Path, dirname: str, name: str | None, desc: str | None, body: str = "# x\n"
) -> Path:
    d = root / dirname
    d.mkdir(parents=True)
    fm = []
    if name is not None:
        fm.append(f"name: {name}")
    if desc is not None:
        fm.append(f"description: {desc}")
    p = d / "SKILL.md"
    p.write_text("---\n" + "\n".join(fm) + "\n---\n" + body, encoding="utf-8")
    return p


class SkillLintTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def problems(self, **kw: Any) -> list[str]:
        p = make(self.root, kw.pop("dirname", "my-skill"), **kw)
        return skill_lint.lint_skill(p)

    def test_valid_skill_passes(self) -> None:
        self.assertEqual(self.problems(name="my-skill", desc=GOOD_DESC), [])

    def test_name_must_match_directory(self) -> None:
        self.assertTrue(
            any("differs" in m for m in self.problems(name="other", desc=GOOD_DESC))
        )

    def test_name_must_be_kebab(self) -> None:
        out = self.problems(dirname="My_Skill", name="My_Skill", desc=GOOD_DESC)
        self.assertTrue(any("kebab" in m for m in out))

    def test_name_longer_than_64_fails(self) -> None:
        n = "a" * 65
        self.assertTrue(
            any("kebab" in m for m in self.problems(dirname=n, name=n, desc=GOOD_DESC))
        )

    def test_name_of_64_passes(self) -> None:
        n = "a" * 64
        self.assertEqual(self.problems(dirname=n, name=n, desc=GOOD_DESC), [])

    def test_description_bounds(self) -> None:
        self.assertTrue(self.problems(name="my-skill", desc="too short"))
        self.assertEqual(self.problems(dirname="a-1", name="a-1", desc="x" * 20), [])
        self.assertEqual(self.problems(dirname="a-2", name="a-2", desc="x" * 1024), [])
        self.assertTrue(self.problems(dirname="a-3", name="a-3", desc="x" * 1025))

    def test_missing_fields_fail(self) -> None:
        self.assertTrue(self.problems(name=None, desc=GOOD_DESC))
        self.assertTrue(self.problems(dirname="b-1", name="b-1", desc=None))

    def test_line_limit(self) -> None:
        ok = self.problems(dirname="c-1", name="c-1", desc=GOOD_DESC, body="x\n" * 495)
        self.assertEqual(ok, [])
        bad = self.problems(dirname="c-2", name="c-2", desc=GOOD_DESC, body="x\n" * 600)
        self.assertTrue(any("lines" in m for m in bad))

    def test_secret_detected(self) -> None:
        out = self.problems(
            dirname="d-1",
            name="d-1",
            desc=GOOD_DESC,
            body="key " + "AKIA" + "ABCDEFGHIJKLMNOP" + "\n",
        )
        self.assertTrue(any("secret" in m for m in out))

    def test_missing_frontmatter(self) -> None:
        d = self.root / "e-1"
        d.mkdir()
        (d / "SKILL.md").write_text("# no frontmatter\n", encoding="utf-8")
        self.assertEqual(skill_lint.lint_skill(d / "SKILL.md"), ["missing frontmatter"])

    def test_zero_skills_fails(self) -> None:
        self.assertEqual(skill_lint.main([str(self.root)]), 1)

    def test_allow_missing_dir_passes_only_when_absent(self) -> None:
        gone = str(self.root / "not-yet")
        self.assertEqual(skill_lint.main(["--allow-missing", gone]), 0)
        self.assertEqual(skill_lint.main([gone]), 1)
        self.assertEqual(skill_lint.main(["--allow-missing", str(self.root)]), 1)

    def test_existing_empty_root_fails_even_when_another_root_has_skills(self) -> None:
        full = self.root / "full"
        empty = self.root / "empty"
        empty.mkdir()
        make(full, "ok-skill", "ok-skill", GOOD_DESC)
        self.assertEqual(skill_lint.main([str(full), str(empty)]), 1)

    def test_missing_root_fails_even_when_another_root_has_skills(self) -> None:
        full = self.root / "full"
        make(full, "ok-skill", "ok-skill", GOOD_DESC)
        missing = self.root / "missing"
        self.assertEqual(skill_lint.main([str(full), str(missing)]), 1)
        self.assertEqual(
            skill_lint.main(["--allow-missing", str(full), str(missing)]), 0
        )

    def test_main_exit_codes(self) -> None:
        make(self.root, "ok-skill", "ok-skill", GOOD_DESC)
        self.assertEqual(skill_lint.main([str(self.root)]), 0)
        make(self.root, "bad-skill", "other", GOOD_DESC)
        self.assertEqual(skill_lint.main([str(self.root)]), 1)


class StructureChangedTest(unittest.TestCase):
    """structure_changed.py shares this module so scripts/ci stays within 7 code files."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)
        self.suffixes = frozenset({".py", ".sh"})

    def write(self, rel: str, lines: int) -> None:
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("x = 1\n" * lines, encoding="utf-8")

    def test_file_over_800_lines_fails_and_800_passes(self) -> None:
        self.write("a/big.py", 801)
        self.write("a/edge.py", 800)
        out = structure_changed.check(
            self.root, ["a/big.py", "a/edge.py"], self.suffixes
        )
        self.assertEqual(len(out), 1)
        self.assertIn("a/big.py", out[0])

    def test_untouched_legacy_never_blocks(self) -> None:
        self.write("legacy/big.py", 900)
        self.assertEqual(
            structure_changed.check(self.root, ["docs/readme.md"], self.suffixes), []
        )

    def test_directory_over_7_code_files_fails_only_when_touched(self) -> None:
        for i in range(8):
            self.write(f"d/f{i}.py", 1)
        self.write("ok/f.py", 1)
        out = structure_changed.check(self.root, ["d/f0.py"], self.suffixes)
        self.assertTrue(any("d/: 8 code files" in m for m in out))
        self.assertEqual(
            structure_changed.check(self.root, ["ok/f.py"], self.suffixes), []
        )

    def test_seven_files_pass_and_non_code_ignored(self) -> None:
        for i in range(7):
            self.write(f"d/f{i}.py", 1)
        (self.root / "d/notes.md").write_text("n\n", encoding="utf-8")
        self.assertEqual(
            structure_changed.check(self.root, ["d/f0.py"], self.suffixes), []
        )

    def test_upstream_derived_file_over_the_limit_is_reported(self) -> None:
        """Owner decision 2026-12-01: the limits bind all first-party code; no upstream exemption."""
        self.write("packages/tui/src/editor/editor.ts", 900)
        self.write("packages/agent/src/agent.ts", 900)
        out = structure_changed.check(
            self.root,
            ["packages/tui/src/editor/editor.ts", "packages/agent/src/agent.ts"],
            frozenset({".ts"}),
        )
        self.assertEqual(
            out,
            [
                "packages/tui/src/editor/editor.ts: 900 lines > 800",
                "packages/agent/src/agent.ts: 900 lines > 800",
            ],
        )

    def test_loose_bench_suites_files_follow_the_normal_limits(self) -> None:
        """Only task payloads under repo/hidden/oracle are data; loose bench/suites code is linted."""
        self.write("bench/suites/loose.py", 801)
        self.write("bench/suites/s1/task/repo/payload.py", 900)
        out = structure_changed.check(
            self.root,
            ["bench/suites/loose.py", "bench/suites/s1/task/repo/payload.py"],
            self.suffixes,
        )
        self.assertEqual(out, ["bench/suites/loose.py: 801 lines > 800"])

    def test_generated_catalog_and_benchmark_data_are_excluded(self) -> None:
        self.write("packages/ai/src/models.generated.ts", 5000)
        for i in range(9):
            self.write(f"bench/suites/s1/task/repo/f{i}.py", 900)
        changed = [
            "packages/ai/src/models.generated.ts",
            "bench/suites/s1/task/repo/f0.py",
        ]
        self.assertEqual(
            structure_changed.check(self.root, changed, frozenset({".ts", ".py"})), []
        )

    def test_the_upstream_exemption_list_is_gone(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        self.assertFalse((repo / "scripts/ci/lint/structure-upstream.txt").exists())

    def test_default_suffixes_without_harness_module(self) -> None:
        self.assertEqual(
            structure_changed.load_suffixes(self.root),
            structure_changed.DEFAULT_SUFFIXES,
        )

    def test_default_suffixes_match_owner(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        self.assertEqual(
            structure_changed.load_suffixes(repo), structure_changed.DEFAULT_SUFFIXES
        )

    def test_suffixes_come_from_harness_module_when_present(self) -> None:
        mod = self.root / structure_changed.HARNESS_STRUCTURE
        mod.parent.mkdir(parents=True)
        mod.write_text('CODE_SUFFIXES = {".zz"}\n', encoding="utf-8")
        self.assertEqual(structure_changed.load_suffixes(self.root), frozenset({".zz"}))

    def test_non_code_and_symlink_are_not_code(self) -> None:
        self.write("a/real.py", 1)
        (self.root / "a/link.py").symlink_to(self.root / "a/real.py")
        (self.root / "a/notes.md").write_text("n\n", encoding="utf-8")
        self.assertTrue(
            structure_changed.is_code(self.root / "a/real.py", self.suffixes)
        )
        self.assertFalse(
            structure_changed.is_code(self.root / "a/link.py", self.suffixes)
        )
        self.assertFalse(
            structure_changed.is_code(self.root / "a/notes.md", self.suffixes)
        )

    def test_main_reads_changed_files_from_stdin(self) -> None:
        self.write("scripts/ci/big.py", 900)
        argv, stdin = sys.argv, sys.stdin
        try:
            sys.argv = ["structure_changed.py", "--root", str(self.root)]
            sys.stdin = io.StringIO("scripts/ci/big.py\n\n")
            with contextlib.redirect_stdout(io.StringIO()) as out:
                code = structure_changed.main()
        finally:
            sys.argv, sys.stdin = argv, stdin
        self.assertEqual(code, 1)
        self.assertIn("scripts/ci/big.py: 900 lines > 800", out.getvalue())
        self.assertIn("1 changed files, 1 problems", out.getvalue())

    def test_deleted_files_are_skipped(self) -> None:
        self.assertEqual(
            structure_changed.check(self.root, ["gone.py"], self.suffixes), []
        )


class TestSkillRelativeLinks(unittest.TestCase):
    def test_valid_broken_traversal_and_fenced_links(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            skill_dir = Path(td) / "demo-skill"
            (skill_dir / "references").mkdir(parents=True)
            (skill_dir / "references" / "ok.md").write_text("# OK\n", encoding="utf-8")
            body = (
                "---\n"
                "name: demo-skill\n"
                "description: Demo skill checking relative markdown link validation.\n"
                "---\n\n"
                "See [ok](references/ok.md#sec), [ext](https://example.com), [hash](#top).\n"
                "Inline `[code](references/inline-ignored.md)` is ignored.\n"
                "```md\n[fenced](references/not-checked.md)\n```\n"
            )
            skill = skill_dir / "SKILL.md"
            skill.write_text(body, encoding="utf-8")
            self.assertEqual(skill_lint.lint_skill(skill), [])

            skill.write_text(
                body + "\n[missing](references/nope.md)\n[escape](../outside.md)\n",
                encoding="utf-8",
            )
            issues = "\n".join(skill_lint.lint_skill(skill))
            self.assertIn("broken relative link: 'references/nope.md'", issues)
            self.assertIn("escapes skill directory: '../outside.md'", issues)


if __name__ == "__main__":
    unittest.main()

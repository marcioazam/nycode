"""Unit tests for scripts/ci/lint/boundaries/layer_boundaries.py."""

from __future__ import annotations

import io
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import layer_boundaries


def _write(root: Path, rel: str, content: str) -> Path:
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return target


def test_clean_workspace_passes(tmp_path: Path) -> None:
    _write(tmp_path, "packages/schema/src/index.ts", "export const VERSION = 1;\n")
    _write(
        tmp_path,
        "packages/ai/src/index.ts",
        'import { VERSION } from "@nycode/schema";\nexport const AI = VERSION;\n',
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/extensions/_shared/bus.ts",
        "export const BUS = 'ok';\n",
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/extensions/alpha/index.ts",
        'import { BUS } from "../_shared/bus.ts";\nimport type { Beta } from "../beta/index.ts";\nexport const A: Beta | string = BUS;\n',
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/extensions/beta/index.ts",
        "export type Beta = string;\n",
    )
    assert layer_boundaries.check_repository(tmp_path) == []
    assert layer_boundaries.main(["--root", str(tmp_path)]) == 0


def test_package_upward_import_blocked(tmp_path: Path) -> None:
    _write(
        tmp_path,
        "packages/agent/src/bad.ts",
        'import { foo } from "@nycode/coding-agent";\nexport const x = foo;\n',
    )
    _write(
        tmp_path,
        "packages/ai/src/rel-bad.ts",
        'import { y } from "../../agent/src/bad.ts";\nexport const z = y;\n',
    )
    errs = layer_boundaries.check_repository(tmp_path)
    assert len(errs) == 2
    assert "package `agent` cannot import `@nycode/coding-agent`" in errs[0]
    assert "package `ai` cannot import `packages/agent/src/bad.ts`" in errs[1]


def test_cross_extension_and_core_upward_imports_blocked(tmp_path: Path) -> None:
    _write(
        tmp_path,
        "packages/coding-agent/src/extensions/beta/secret.ts",
        "export const SECRET = 42;\n",
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/extensions/alpha/index.ts",
        'import { SECRET } from "../beta/secret.ts";\nexport const v = SECRET;\n',
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/core/bad.ts",
        'import { SECRET } from "../extensions/beta/secret.ts";\nexport const c = SECRET;\n',
    )
    _write(
        tmp_path,
        "packages/coding-agent/src/text/bad-util.ts",
        'import { SECRET } from "../extensions/beta/secret.ts";\nexport const u = SECRET;\n',
    )
    errs = layer_boundaries.check_repository(tmp_path)
    assert any("`src/core/` cannot import private extension" in e for e in errs)
    assert any(
        "extension `alpha` cannot import sibling extension `beta`" in e for e in errs
    )
    assert any("`src/text/` cannot import upward" in e for e in errs)


def test_pure_core_blocks_nondeterminism_but_ignores_comments_and_strings(
    tmp_path: Path,
) -> None:
    _write(
        tmp_path,
        "packages/schema/src/safe.ts",
        '// Math.random() and eval("1") in comments\nexport const MSG = "fetch(\'x\') import(\'y\')";\n/* new Function("a") */\n',
    )
    assert layer_boundaries.check_repository(tmp_path) == []

    _write(
        tmp_path,
        "packages/schema/src/impure.ts",
        "export const bad = () => Math.random();\n",
    )
    with patch.object(sys, "stdin", io.StringIO("packages/schema/src/impure.ts\n")):
        rc = layer_boundaries.main(["--root", str(tmp_path), "--stdin-files"])
    assert rc == 1

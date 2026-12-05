"""Tests for trajetorias.py: exact-repetition and A-B-A-B loop counting, polling exclusion and
post-compaction attribution over session JSONL fixtures (U7, gap G8)."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "trajetorias",
    Path(__file__).with_name("trajetorias.py"),
)
assert spec is not None and spec.loader is not None
trajetorias = importlib.util.module_from_spec(spec)
sys.modules["trajetorias"] = trajetorias
spec.loader.exec_module(trajetorias)

SCRIPT = Path(__file__).resolve().parent / "trajetorias.py"


def assistant_entry(idx: int, calls: list[tuple[str, str, dict[str, object]]]) -> str:
    blocks: list[dict[str, object]] = [
        {"type": "toolCall", "id": cid, "name": name, "arguments": args}
        for cid, name, args in calls
    ]
    return json.dumps(
        {
            "type": "message",
            "id": f"a{idx}",
            "timestamp": f"2026-12-01T10:{idx:02d}:00.000Z",
            "message": {"role": "assistant", "content": blocks},
        }
    )


def result_entry(
    idx: int, call_id: str, tool: str, text: str, is_error: bool = False
) -> str:
    return json.dumps(
        {
            "type": "message",
            "id": f"r{idx}",
            "timestamp": f"2026-12-01T10:{idx:02d}:30.000Z",
            "message": {
                "role": "toolResult",
                "toolCallId": call_id,
                "toolName": tool,
                "content": [{"type": "text", "text": text}],
                "isError": is_error,
            },
        }
    )


def compaction_entry(idx: int) -> str:
    return json.dumps(
        {
            "type": "compaction",
            "id": f"c{idx}",
            "timestamp": f"2026-12-01T10:{idx:02d}:15.000Z",
            "summary": "resumo",
            "tokensBefore": 1000,
        }
    )


def write_session(root: Path, name: str, lines: list[str]) -> None:
    proj = root / "proj"
    proj.mkdir(parents=True, exist_ok=True)
    (proj / name).write_text("\n".join(lines) + "\n", encoding="utf-8")


def repetition_lines(
    start: int, n: int, text: str = "mesmo resultado"
) -> tuple[list[str], int]:
    lines: list[str] = []
    idx = start
    for k in range(n):
        lines.append(assistant_entry(idx, [(f"c{idx}", "bash", {"command": "ls"})]))
        idx += 1
        lines.append(result_entry(idx, f"c{idx - 1}", "bash", text))
        idx += 1
    return lines, idx


def build_fixtures(root: Path) -> None:
    # 1. repetição exata: 3x mesma tool, entrada e resultado
    lines, _ = repetition_lines(0, 3)
    write_session(root, "repeticao.jsonl", lines)
    # 2. oscilação A-B-A-B: duas chamadas alternadas, cada uma sempre com o mesmo resultado
    lines = []
    idx = 0
    for k in range(2):
        lines.append(assistant_entry(idx, [(f"x{idx}", "read", {"path": "a"})]))
        idx += 1
        lines.append(result_entry(idx, f"x{idx - 1}", "read", "conteudo a"))
        idx += 1
        lines.append(assistant_entry(idx, [(f"y{idx}", "read", {"path": "b"})]))
        idx += 1
        lines.append(result_entry(idx, f"y{idx - 1}", "read", "conteudo b"))
        idx += 1
    write_session(root, "oscilacao.jsonl", lines)
    # 3. polling: mesma entrada, resultado que muda — nunca é laço
    lines = []
    idx = 0
    for k in range(4):
        lines.append(
            assistant_entry(idx, [(f"p{idx}", "bash", {"command": "gh pr checks"})])
        )
        idx += 1
        lines.append(result_entry(idx, f"p{idx - 1}", "bash", f"pending {k}"))
        idx += 1
    write_session(root, "polling.jsonl", lines)
    # 4. laço após compactação
    lines = [compaction_entry(0)]
    rep, _ = repetition_lines(1, 3)
    lines.extend(rep)
    write_session(root, "pos-compactacao.jsonl", lines)


def test_report_counts_exactly_the_three_loops_and_not_the_polling(
    tmp_path: Path,
) -> None:
    build_fixtures(tmp_path)
    report = trajetorias.mine(tmp_path)
    assert report["total_loops"] == 3
    kinds = sorted(loop["kind"] for loop in report["loops"])
    assert kinds == ["oscilacao", "repeticao", "repeticao"]
    post = [loop for loop in report["loops"] if loop["pos_compactacao"]]
    assert len(post) == 1
    assert report["loops_pos_compactacao"] == 1
    polling = [
        loop for loop in report["loops"] if "gh pr checks" in str(loop.get("tool"))
    ]
    assert polling == []
    assert report["polling_runs"] == 1


def test_repetition_needs_three_in_a_row(tmp_path: Path) -> None:
    lines, _ = repetition_lines(0, 2)
    write_session(tmp_path, "duas.jsonl", lines)
    report = trajetorias.mine(tmp_path)
    assert report["total_loops"] == 0


def test_error_results_with_same_text_still_count_as_loop(tmp_path: Path) -> None:
    lines: list[str] = []
    idx = 0
    for _k in range(3):
        lines.append(assistant_entry(idx, [(f"e{idx}", "bash", {"command": "make"})]))
        idx += 1
        lines.append(result_entry(idx, f"e{idx - 1}", "bash", "falhou", is_error=True))
        idx += 1
    write_session(tmp_path, "erros.jsonl", lines)
    report = trajetorias.mine(tmp_path)
    assert report["total_loops"] == 1


def test_empty_dir_and_malformed_lines(tmp_path: Path) -> None:
    assert trajetorias.mine(tmp_path)["total_loops"] == 0
    proj = tmp_path / "proj"
    proj.mkdir()
    (proj / "s.jsonl").write_text('not json\n{"type":"message"\n\n', encoding="utf-8")
    report = trajetorias.mine(tmp_path)
    assert report["sessions"] == 1
    assert report["total_loops"] == 0


def test_cli_prints_json_report(tmp_path: Path) -> None:
    build_fixtures(tmp_path)
    res = subprocess.run(
        [sys.executable, str(SCRIPT), str(tmp_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr
    report = json.loads(res.stdout)
    assert report["total_loops"] == 3
    assert report["sessions"] == 4

#!/usr/bin/env python3
"""Minerador de trajetorias só-leitura (U7, gap G8): laços de tool calls nas sessões JSONL do nycode.

Conta repetição exata (mesma tool, entrada e resultado 3+ vezes seguidas, a definição de DeLoop) e
oscilação A-B-A-B (duas chamadas alternadas, cada uma com o resultado idêntico). Polling — mesma
entrada com resultado que muda — nunca é laço, mas é relatado à parte. Um laço depois de uma
compactação da sessão é marcado (`pos_compactacao`), porque a compressão do histórico os torna mais
comuns. Nada é escrito: o script só lê as sessões e imprime o relatório JSON no stdout.

Uso: trajetorias.py [raiz das sessões; padrão $NYCODE_CODING_AGENT_DIR/sessions ou ~/.nycode/agent/sessions]
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any

# Mínimo de chamadas seguidas para um laço: o detector online bloqueia em 6, mas a mineração mede a
# prevalência a partir de 3 (Loud failures: repetição ≥3 é o limiar da literatura).
MIN_REPETICAO = 3
MIN_OSCILACAO = 4


def _stable(value: Any) -> str:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str
    )


def _digest(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8", errors="replace")).hexdigest()


def _texto_resultado(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    partes: list[str] = []
    for bloco in content:
        if (
            isinstance(bloco, dict)
            and bloco.get("type") == "text"
            and isinstance(bloco.get("text"), str)
        ):
            partes.append(str(bloco["text"]))
    return "\n".join(partes)


class Evento:
    """Uma chamada de tool completa (call + resultado), na ordem do resultado."""

    def __init__(
        self, pos: int, tool: str, input_key: str, signature: str, is_error: bool
    ) -> None:
        self.pos = pos
        self.tool = tool
        self.input_key = input_key
        self.signature = signature
        self.is_error = is_error


def _eventos_da_sessao(caminho: Path) -> tuple[list[Evento], list[int], int]:
    """Pares call/resultado, posições das compactações e total de chamadas, na ordem do arquivo."""
    pendentes: dict[str, tuple[str, str, str]] = {}
    eventos: list[Evento] = []
    compactacoes: list[int] = []
    total_chamadas = 0
    pos = 0
    try:
        with caminho.open(encoding="utf-8", errors="replace") as fh:
            for linha in fh:
                linha = linha.strip()
                if not linha:
                    continue
                try:
                    entrada: Any = json.loads(linha)
                except json.JSONDecodeError:
                    continue
                if not isinstance(entrada, dict):
                    continue
                pos += 1
                tipo = entrada.get("type")
                if tipo == "compaction":
                    compactacoes.append(pos)
                    continue
                if tipo != "message":
                    continue
                msg = entrada.get("message")
                if not isinstance(msg, dict):
                    continue
                papel = msg.get("role")
                if papel == "assistant":
                    conteudo = msg.get("content")
                    if not isinstance(conteudo, list):
                        continue
                    for bloco in conteudo:
                        if (
                            not isinstance(bloco, dict)
                            or bloco.get("type") != "toolCall"
                        ):
                            continue
                        call_id = bloco.get("id")
                        nome = bloco.get("name")
                        if not isinstance(call_id, str) or not isinstance(nome, str):
                            continue
                        total_chamadas += 1
                        entrada_key = _digest(
                            f"{nome}|{_stable(bloco.get('arguments'))}"
                        )
                        pendentes[call_id] = (
                            nome,
                            entrada_key,
                            _stable(bloco.get("arguments")),
                        )
                elif papel == "toolResult":
                    call_id = msg.get("toolCallId")
                    if not isinstance(call_id, str) or call_id not in pendentes:
                        continue
                    nome, input_key, args_stable = pendentes.pop(call_id)
                    is_error = msg.get("isError") is True
                    resultado = _texto_resultado(msg.get("content"))
                    signature = _digest(
                        f"{nome}|{args_stable}|{resultado}|{1 if is_error else 0}"
                    )
                    eventos.append(Evento(pos, nome, input_key, signature, is_error))
    except OSError:
        return [], [], 0
    return eventos, compactacoes, total_chamadas


def _pos_compactacao(inicio: int, compactacoes: list[int]) -> bool:
    return any(c < inicio for c in compactacoes)


def mine(root: Path) -> dict[str, Any]:
    """Relatório de laços sobre toda sessão *.jsonl abaixo de `root` (recursivo, só leitura)."""
    loops: list[dict[str, Any]] = []
    sessions = 0
    tool_calls = 0
    tool_errors = 0
    polling_runs = 0
    arquivos = sorted(root.rglob("*.jsonl")) if root.is_dir() else []
    for caminho in arquivos:
        eventos, compactacoes, total = _eventos_da_sessao(caminho)
        if not caminho.exists():
            continue
        sessions += 1
        tool_calls += total
        tool_errors += sum(1 for e in eventos if e.is_error)
        sessao = str(caminho)
        n = len(eventos)

        # Repetição exata: corridas maximais de assinatura idêntica (call + resultado, DeLoop).
        i = 0
        while i < n:
            j = i + 1
            while j < n and eventos[j].signature == eventos[i].signature:
                j += 1
            if j - i >= MIN_REPETICAO:
                loops.append(
                    {
                        "session": sessao,
                        "kind": "repeticao",
                        "tool": eventos[i].tool,
                        "occurrences": j - i,
                        "pos_compactacao": _pos_compactacao(
                            eventos[i].pos, compactacoes
                        ),
                    }
                )
            i = j

        # Polling: corridas de entrada idêntica com resultados que variam — informacional, nunca laço.
        i = 0
        while i < n:
            j = i + 1
            while j < n and eventos[j].input_key == eventos[i].input_key:
                j += 1
            if (
                j - i >= MIN_REPETICAO
                and len({eventos[k].signature for k in range(i, j)}) > 1
            ):
                polling_runs += 1
            i = j

        # Oscilação A-B-A-B: duas assinaturas distintas alternando por pelo menos MIN_OSCILACAO chamadas.
        i = 0
        while i + MIN_OSCILACAO <= n:
            if eventos[i].signature == eventos[i + 1].signature:
                i += 1
                continue
            j = i + 2
            while j < n and eventos[j].signature == eventos[j - 2].signature:
                j += 1
            extensao = j - i
            if extensao >= MIN_OSCILACAO:
                loops.append(
                    {
                        "session": sessao,
                        "kind": "oscilacao",
                        "tool": f"{eventos[i].tool}/{eventos[i + 1].tool}",
                        "occurrences": extensao,
                        "pos_compactacao": _pos_compactacao(
                            eventos[i].pos, compactacoes
                        ),
                    }
                )
                i = j
            else:
                i += 1

    return {
        "sessions": sessions,
        "tool_calls": tool_calls,
        "tool_errors": tool_errors,
        "loops": loops,
        "total_loops": len(loops),
        "loops_pos_compactacao": sum(1 for loop in loops if loop["pos_compactacao"]),
        "polling_runs": polling_runs,
    }


def sessions_root(argv: list[str]) -> Path:
    if len(argv) > 1:
        return Path(argv[1])
    agent_dir = os.environ.get("NYCODE_CODING_AGENT_DIR")
    if agent_dir:
        return Path(agent_dir) / "sessions"
    return Path.home() / ".nycode" / "agent" / "sessions"


def main() -> int:
    root = sessions_root(sys.argv)
    json.dump(mine(root), sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import type { Entrada } from "../../../../src/extensions/diagnostics/issue-log.ts";
import {
	criarExportadorSessao,
	registrarEventosTrilha,
	registrarHookNaTrilha,
} from "../../../../src/extensions/diagnostics/observability/otel-config.ts";
import { lerTetoTrilhaBytes } from "../../../../src/extensions/diagnostics/observability/otlp-export.ts";
import { criarTrilha } from "../../../../src/extensions/diagnostics/observability/span-trail.ts";

type OtlpAttr = { key: string; value: Record<string, unknown> };
type OtlpSpan = { name: string; spanId: string; attributes: OtlpAttr[] };
type OtlpBatch = { resourceSpans: Array<{ scopeSpans: Array<{ spans: OtlpSpan[] }> }> };

const entradaHook = (msg: string): Entrada => ({ sev: 9, fonte: "hook", tipo: "hook", msg, quieto: true });

function montarTrilha(dir: string, env: Record<string, string> = {}) {
	let agora = 1_000;
	let seq = 0;
	const arquivo = join(dir, "traces.jsonl");
	const exp = criarExportadorSessao({
		env,
		agentDir: dir,
		caminhoTrilha: arquivo,
		filho: false,
		aoFalhar: (msg) => {
			throw new Error(msg);
		},
	});
	const trilha = criarTrilha({
		agora: () => agora,
		id: (bytes) => (++seq).toString(16).padStart(bytes * 2, "0"),
		aoFechar: (s) => exp.enfileirar(s),
	});
	return {
		arquivo,
		exp,
		trilha,
		avanca: (ms: number) => {
			agora += ms;
		},
	};
}

async function replay(dir: string, antes: boolean) {
	const t = montarTrilha(dir);
	const handlers = new Map<string, (e?: unknown) => void>();
	registrarEventosTrilha(
		{ on: (nome: string, handler: (e?: unknown) => void) => handlers.set(nome, handler) } as unknown as ExtensionAPI,
		t.trilha,
	);
	const attrsHook = (durMs: number) => ({
		"nycode.hook.command": "statusline.js",
		"nycode.hook.exit_code": 0,
		"nycode.hook.duration_ms": durMs,
		"nycode.hook.timed_out": false,
	});
	for (let i = 0; i < 30; i++) {
		if (antes) t.trilha.medido("nycode.hook Status", 100 + i, attrsHook(100 + i));
		else
			registrarHookNaTrilha(t.trilha, entradaHook(`Status · statusline.js · ok · ${100 + i} ms`), {
				evento: "Status",
				comando: "statusline.js",
				code: 0,
				durMs: 100 + i,
				timedOut: false,
			});
		t.avanca(10);
	}
	registrarHookNaTrilha(t.trilha, entradaHook("Status · statusline.js · ok · 2500 ms"), {
		evento: "Status",
		comando: "statusline.js",
		code: 0,
		durMs: 2500,
		timedOut: false,
	});
	handlers.get("session_compact")?.({
		reason: "threshold",
		willRetry: false,
		compactionEntry: { tokensBefore: 12345, summary: "x".repeat(120) },
	});
	t.trilha.fechar(t.trilha.raizId);
	await t.exp.descarregar();
	return t.arquivo;
}

const spansDo = (arquivo: string): OtlpSpan[] =>
	readFileSync(arquivo, "utf8")
		.trim()
		.split("\n")
		.flatMap((linha) =>
			(JSON.parse(linha) as OtlpBatch).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)),
		);
const attr = (s: OtlpSpan | undefined, key: string) => s?.attributes.find((a) => a.key === key)?.value;

test("U1: Status quieto vira contador, Status lento e compactação continuam na trilha e o replay cabe em 75% dos bytes", async () => {
	const base = mkdtempSync(join(tmpdir(), "diag-u1-"));
	const antes = await replay(join(base, "antes"), true);
	const depois = await replay(join(base, "depois"), false);
	const bytesAntes = statSync(antes).size;
	const bytesDepois = statSync(depois).size;
	assert.ok(bytesDepois / bytesAntes <= 0.75, `${bytesDepois}/${bytesAntes} bytes`);

	const spans = spansDo(depois);
	const status = spans.filter((s) => s.name === "nycode.hook Status");
	assert.equal(status.length, 1, "só o Status lento vira span");
	assert.equal(attr(status[0], "nycode.hook.duration_ms")?.intValue, "2500");
	const compact = spans.find((s) => s.name === "session_compact");
	assert.equal(attr(compact, "nycode.compact.tokens_before")?.intValue, "12345");
	assert.equal(attr(compact, "nycode.compact.summary_chars")?.intValue, "120");
	const raiz = spans.find((s) => s.name === "nycode");
	assert.equal(attr(raiz, "nycode.hook.status.quiet.count")?.intValue, "30");
});

test("U1: NYCODE_DIAG_TRACES_MAX_MB limita a rotação e valor inválido cai no padrão", async () => {
	assert.equal(lerTetoTrilhaBytes({ NYCODE_DIAG_TRACES_MAX_MB: "lixo" }), lerTetoTrilhaBytes({}));
	const dir = mkdtempSync(join(tmpdir(), "diag-u1-rot-"));
	const t = montarTrilha(dir, { NYCODE_DIAG_TRACES_MAX_MB: "1" });
	const grande = "x".repeat(200 * 1024);
	for (let i = 0; i < 7; i++) {
		t.exp.enfileirar({
			traceId: t.trilha.traceId,
			spanId: `${i}`.padStart(16, "0"),
			nome: "grande",
			tipo: "evento",
			inicio: 1,
			fim: 1,
			durMs: 0,
			attrs: { grande },
		});
		await t.exp.descarregar();
	}
	assert.ok(existsSync(`${t.arquivo}.1`));
});

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, test, vi } from "vitest";
import {
	criarExportador,
	lerHeaders,
	MAX_OTLP_PAYLOAD_BYTES,
	paraOtlp,
	redigirTextoTelemetria,
} from "../../../../src/extensions/diagnostics/observability/otlp-export.ts";

interface OtlpAttr {
	key: string;
	value: Record<string, unknown>;
}
interface OtlpSpanDto {
	traceId: string;
	spanId: string;
	parentSpanId?: string;
	name: string;
	kind: number;
	startTimeUnixNano: string;
	endTimeUnixNano: string;
	status: { code: number; message?: string };
	attributes: OtlpAttr[];
}
interface OtlpTracePayload {
	resourceSpans: Array<{
		resource: { attributes: OtlpAttr[] };
		scopeSpans: Array<{ scope: { name: string }; spans: OtlpSpanDto[] }>;
	}>;
}

// The rendering reads TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const T = "a".repeat(32);
const span = (extra: object = {}) => ({
	traceId: T,
	spanId: "b".repeat(16),
	nome: "x",
	tipo: "span" as const,
	inicio: 1700000000123,
	fim: 1700000000623,
	durMs: 500,
	attrs: {},
	...extra,
});
const dir = () => mkdtempSync(join(tmpdir(), "diag-exp-"));
const linhas = (f: string): OtlpTracePayload[] =>
	readFileSync(f, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as OtlpTracePayload);
const resp = (status: number) => ({ ok: status >= 200 && status < 300, status }) as Response;

function fakeFetch(status = 200) {
	const chamadas: { url: string; init: RequestInit | undefined }[] = [];
	const f = (async (url: string | URL | Request, init?: RequestInit) => {
		chamadas.push({ url: String(url), init });
		return resp(status);
	}) as typeof fetch;
	return { f, chamadas };
}

test("paraOtlp: forma, ids, nanos via BigInt e status", () => {
	const o = paraOtlp([span({ parentId: "c".repeat(16), attrs: { s: "a", i: 3, d: 1.5, b: true } })], {
		"service.name": "nycode",
	}) as OtlpTracePayload;
	const rs = o.resourceSpans[0];
	assert.ok(rs);
	assert.deepEqual(rs.resource.attributes, [{ key: "service.name", value: { stringValue: "nycode" } }]);
	const ss = rs.scopeSpans[0];
	assert.ok(ss);
	assert.equal(ss.scope.name, "nycode.diagnostico");
	const s = ss.spans[0];
	assert.ok(s);
	assert.equal(s.traceId, T);
	assert.equal(s.parentSpanId, "c".repeat(16));
	assert.equal(s.startTimeUnixNano, "1700000000123000000");
	assert.equal(s.endTimeUnixNano, "1700000000623000000");
	assert.equal(s.kind, 1);
	assert.deepEqual(s.status, { code: 1 });
	assert.deepEqual(s.attributes, [
		{ key: "s", value: { stringValue: "a" } },
		{ key: "i", value: { intValue: "3" } },
		{ key: "d", value: { doubleValue: 1.5 } },
		{ key: "b", value: { boolValue: true } },
	]);
});

test('paraOtlp: sem parentSpanId, CLIENT em "chat ", erro vira status 2, evento fim = início', () => {
	const o = paraOtlp(
		[span({ nome: "chat m", erro: "falhou" }), span({ tipo: "evento", fim: 1700000009999 })],
		{},
	) as OtlpTracePayload;
	const [a, b] = o.resourceSpans[0]?.scopeSpans[0]?.spans ?? [];
	assert.ok(a && b);
	assert.equal("parentSpanId" in a, false);
	assert.equal(a.kind, 3);
	assert.deepEqual(a.status, { code: 2, message: "falhou" });
	assert.equal(b.endTimeUnixNano, b.startTimeUnixNano);
	assert.equal(b.kind, 1);
});

test("lerHeaders ignora pares malformados", () => {
	assert.deepEqual(lerHeaders("a=1, b=x=y ,ruim,=v,c="), { a: "1", b: "x=y", c: "" });
	assert.deepEqual(lerHeaders(undefined), {});
	assert.deepEqual(lerHeaders(""), {});
});

test("arquivo: uma linha por lote, modo 0600, diretório criado", async () => {
	const arquivo = join(dir(), "sub", "traces.jsonl");
	const e = criarExportador({ arquivo, recurso: { a: "b" } });
	e.enfileirar(span());
	e.enfileirar(span({ nome: "y" }));
	await e.descarregar();
	const l = linhas(arquivo);
	assert.equal(l.length, 1);
	assert.equal(l[0]?.resourceSpans[0]?.scopeSpans[0]?.spans.length, 2);
	assert.equal(statSync(arquivo).mode & 0o777, 0o600);
	await e.descarregar(); // fila vazia: nada novo
	assert.equal(linhas(arquivo).length, 1);
});

test("lote divide a fila em várias linhas", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const e = criarExportador({ arquivo, recurso: {}, lote: 2 });
	for (let i = 0; i < 5; i++) e.enfileirar(span());
	await e.descarregar();
	assert.deepEqual(
		linhas(arquivo).map((l) => l.resourceSpans[0]?.scopeSpans[0]?.spans.length),
		[2, 2, 1],
	);
});

test("rotação para .1 quando passa de maxBytes", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const e = criarExportador({ arquivo, recurso: {}, maxBytes: 100 });
	e.enfileirar(span());
	await e.descarregar();
	e.enfileirar(span());
	await e.descarregar(); // a 1ª linha já passou de 100 bytes
	assert.ok(existsSync(`${arquivo}.1`));
	assert.equal(linhas(arquivo).length, 1);
	assert.equal(linhas(`${arquivo}.1`).length, 1);
});

test("rede: POST em {endpoint}/v1/traces com headers; filtro só na cópia de rede", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const { f, chamadas } = fakeFetch();
	const e = criarExportador({
		arquivo,
		endpoint: "http://c.local:4318/",
		headers: { authorization: "k" },
		recurso: {},
		fetch: f,
		filtro: (s) => ({
			...s,
			attrs: Object.fromEntries(Object.entries(s.attrs).filter(([k]) => k !== "nycode.hook.stderr")),
		}),
	});
	e.enfileirar(span({ attrs: { "nycode.hook.stderr": "segredo", ok: 1 } }));
	await e.descarregar();
	assert.equal(chamadas.length, 1);
	const chamada = chamadas[0];
	assert.ok(chamada?.init);
	const hdrs = chamada.init.headers as Record<string, string>;
	assert.equal(chamada.url, "http://c.local:4318/v1/traces");
	assert.equal(chamada.init.method, "POST");
	assert.equal(hdrs["content-type"], "application/json");
	assert.equal(hdrs.authorization, "k");
	assert.ok(chamada.init.signal instanceof AbortSignal);
	const redePayload = JSON.parse(String(chamada.init.body)) as OtlpTracePayload;
	const rede = redePayload.resourceSpans[0]?.scopeSpans[0]?.spans[0]?.attributes ?? [];
	assert.deepEqual(
		rede.map((a) => a.key),
		["ok"],
	);
	const local = linhas(arquivo)[0]?.resourceSpans[0]?.scopeSpans[0]?.spans[0]?.attributes ?? [];
	assert.deepEqual(
		local.map((a) => a.key),
		["nycode.hook.stderr", "ok"],
	);
});

test("falha de rede (status e rejeição) chama aoFalhar uma vez por mensagem e não lança", async () => {
	const msgs: string[] = [];
	const { f } = fakeFetch(500);
	const e = criarExportador({ endpoint: "https://c.local", recurso: {}, fetch: f, aoFalhar: (m) => msgs.push(m) });
	for (let i = 0; i < 3; i++) {
		e.enfileirar(span());
		await e.descarregar();
	}
	assert.equal(msgs.length, 1);
	assert.match(msgs[0] ?? "", /500/);
	const rej = criarExportador({
		endpoint: "https://c.local",
		recurso: {},
		fetch: (async () => {
			throw new Error("caiu");
		}) as typeof fetch,
		aoFalhar: (m) => msgs.push(m),
	});
	for (let i = 0; i < 2; i++) {
		rej.enfileirar(span());
		await rej.descarregar();
	}
	assert.equal(msgs.length, 2);
	assert.match(msgs[1] ?? "", /caiu/);
});

test("esquema de endpoint inválido: aoFalhar uma vez, sem requisição", async () => {
	const msgs: string[] = [];
	const { f, chamadas } = fakeFetch();
	for (const endpoint of ["file:///etc/passwd", "ftp://x", "lixo"]) {
		const e = criarExportador({ endpoint, recurso: {}, fetch: f, aoFalhar: (m) => msgs.push(m) });
		e.enfileirar(span());
		await e.descarregar();
		e.enfileirar(span());
		await e.descarregar();
	}
	assert.equal(chamadas.length, 0);
	assert.equal(msgs.length, 3);
});

test("fila limitada descarta o mais antigo", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const e = criarExportador({ arquivo, recurso: {}, fila: 3 });
	for (let i = 0; i < 5; i++) e.enfileirar(span({ nome: `s${i}` }));
	await e.descarregar();
	const nomes = (linhas(arquivo)[0]?.resourceSpans[0]?.scopeSpans[0]?.spans ?? []).map((s) => s.name);
	assert.deepEqual(nomes, ["s2", "s3", "s4"]);
});

test("descarregar concorrente não escreve o mesmo span duas vezes", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const { f, chamadas } = fakeFetch();
	const e = criarExportador({ arquivo, endpoint: "http://c.local", recurso: {}, fetch: f });
	e.enfileirar(span());
	e.enfileirar(span());
	await Promise.all([e.descarregar(), e.descarregar()]);
	const total = linhas(arquivo).reduce((n, l) => n + (l.resourceSpans[0]?.scopeSpans[0]?.spans.length ?? 0), 0);
	assert.equal(total, 2);
	assert.equal(chamadas.length, 1);
});

test("falha de escrita no arquivo vai a aoFalhar e não lança", async () => {
	const msgs: string[] = [];
	const base = dir();
	const e = criarExportador({ arquivo: join(base, "dir", "x"), recurso: {}, aoFalhar: (m) => msgs.push(m) });
	// cria um arquivo no lugar do diretório pai
	writeFileSync(join(base, "dir"), "");
	e.enfileirar(span());
	await e.descarregar();
	assert.equal(msgs.length, 1);
});

test("F14: traces também mantém .1 e .2", async () => {
	const arquivo = join(dir(), "t.jsonl");
	const e = criarExportador({ arquivo, recurso: {}, maxBytes: 100 });
	for (let i = 0; i < 4; i++) {
		e.enfileirar(span());
		await e.descarregar();
	}
	assert.ok(existsSync(`${arquivo}.1`));
	assert.ok(existsSync(`${arquivo}.2`));
	assert.ok(!existsSync(`${arquivo}.3`));
});

test("redação automática em cascata, teto de 4 MiB e rejeição de credenciais na URL OTLP", async () => {
	assert.equal(MAX_OTLP_PAYLOAD_BYTES, 4 * 1024 * 1024);
	assert.equal(
		redigirTextoTelemetria("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9 e sk-abcdef1234567890"),
		"Authorization: Bearer [redacted] e [redacted]",
	);

	const msgs: string[] = [];
	const { f, chamadas } = fakeFetch();
	const comCred = criarExportador({
		endpoint: "https://user:secret@collector.local",
		recurso: {},
		fetch: f,
		aoFalhar: (m) => msgs.push(m),
	});
	comCred.enfileirar(span());
	await comCred.descarregar();
	assert.equal(chamadas.length, 0);
	assert.equal(msgs.length, 1);

	const e = criarExportador({
		endpoint: "https://collector.local",
		recurso: { "service.token": "ghp_1234567890abcdef123456" },
		maxPayloadBytes: 2048,
		fetch: f,
		aoFalhar: (m) => msgs.push(m),
	});
	e.registrarRedator((t) => t.replaceAll("MEU_SEGREDO_CUSTOM", "[custom]"));
	e.enfileirar(span({ attrs: { det: "Bearer secret_token_xyz e MEU_SEGREDO_CUSTOM" } }));
	await e.descarregar();
	assert.equal(chamadas.length, 1);
	assert.equal(chamadas[0]?.init?.redirect, "error");
	const enviado = String(chamadas[0]?.init?.body ?? "");
	assert.ok(!enviado.includes("secret_token_xyz"));
	assert.ok(!enviado.includes("MEU_SEGREDO_CUSTOM"));
	assert.ok(!enviado.includes("ghp_1234567890abcdef123456"));
	assert.ok(enviado.includes("[custom]"));

	// Payload maior que maxPayloadBytes é descartado sem enviar pela rede.
	e.enfileirar(span({ attrs: { grande: "x".repeat(4096) } }));
	await e.descarregar();
	assert.equal(chamadas.length, 1);
	assert.equal(msgs.length, 2);
	assert.match(msgs[1] ?? "", /payload excedeu teto/);
});

test("propriedade: redigirTextoTelemetria é idempotente, remove segredos gerados e resiste a redator com erro", () => {
	fc.assert(
		fc.property(fc.string({ maxLength: 80 }), (texto) => {
			const once = redigirTextoTelemetria(texto);
			assert.equal(redigirTextoTelemetria(once), once);
		}),
		{ numRuns: 100 },
	);
	fc.assert(
		fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{16,32}$/), (tok) => {
			const input = `err sk-${tok} Bearer ${tok}`;
			const out = redigirTextoTelemetria(input, [
				() => {
					throw new Error("broken redactor");
				},
			]);
			assert.ok(!out.includes(tok));
		}),
		{ numRuns: 50 },
	);
});

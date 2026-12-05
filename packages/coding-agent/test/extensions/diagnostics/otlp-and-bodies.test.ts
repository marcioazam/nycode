import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import { montar } from "../../../src/extensions/diagnostics/index.ts";
import { createRawApiBodyCapture } from "../../../src/extensions/diagnostics/observability/body-capture.ts";
import {
	createHeadersProvider,
	readGlobalOtelSettings,
	resolveOtelConfig,
} from "../../../src/extensions/diagnostics/observability/otel-config.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	setManagedSettingsPath(undefined);
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (!dir) break;
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

function createFakeExtensionHost() {
	const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
	const nycode = {
		on(event: string, fn: (...args: unknown[]) => unknown) {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		events: { on: () => {} },
		registerShortcut: () => {},
		registerCommand: () => {},
		sendMessage: () => {},
	};
	return {
		nycode,
		async emit(event: string, ...args: unknown[]) {
			for (const fn of handlers.get(event) ?? []) {
				await fn(...args);
			}
		},
	};
}

describe("Finding 10: OTLP metrics/logs, otelHeadersHelper, and RAW_API_BODIES", () => {
	it("dispatches /v1/traces, /v1/metrics, and /v1/logs with cost_usd and cache_creation_5m", async () => {
		const root = makeTempDir("nycode-otlp-");
		const diagDir = join(root, "diag");
		const requests: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
		const fakeFetch: typeof fetch = async (input, init) => {
			requests.push({
				url: String(input),
				headers: (init?.headers ?? {}) as Record<string, string>,
				body: JSON.parse(String(init?.body ?? "{}")),
			});
			return new Response(null, { status: 200 });
		};

		const host = createFakeExtensionHost();
		let nowMs = 1_700_000_000_000;
		montar(host.nycode as never, {
			dir: diagDir,
			agentDir: root,
			agora: () => (nowMs += 50),
			fetch: fakeFetch,
			env: {
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
				OTEL_SERVICE_NAME: "custom-nycode",
				OTEL_RESOURCE_ATTRIBUTES: "deployment.environment=test%20env",
				OTEL_EXPORTER_OTLP_HEADERS: "x-shared=one",
				OTEL_EXPORTER_OTLP_METRICS_HEADERS: "x-metrics=two",
			},
			timer: { setInterval: () => 0, clearInterval: () => {} },
		});

		const runtime = {
			streamSimple: (..._args: unknown[]) => ({
				result: async () => ({
					usage: {
						input: 200,
						output: 50,
						cacheRead: 100,
						cacheWrite: 80,
						cacheWrite1h: 20,
						cost: { total: 0.015 },
					},
					stopReason: "stop",
				}),
			}),
		};
		const ctx = {
			hasUI: false,
			mode: "print",
			sessionManager: { getSessionId: () => "sess-1" },
			modelRegistry: { runtime },
		};

		await host.emit("session_start", {}, ctx);
		const call = runtime.streamSimple.call(runtime, { provider: "anthropic", id: "claude-sonnet-5-5" }, {}, {
			reasoning: "high",
		} as never);
		await call.result();
		await host.emit("tool_execution_start", { toolName: "read", toolCallId: "tc-1" }, ctx);
		await host.emit(
			"tool_execution_end",
			{ toolName: "read", toolCallId: "tc-1", durationMs: 42, isError: false },
			ctx,
		);
		await host.emit("session_shutdown", {}, ctx);

		const urls = requests.map((r) => r.url);
		expect(urls).toContain("http://127.0.0.1:4318/v1/traces");
		expect(urls).toContain("http://127.0.0.1:4318/v1/metrics");
		expect(urls).toContain("http://127.0.0.1:4318/v1/logs");

		const traceReq = requests.find((r) => r.url.endsWith("/v1/traces"));
		if (!traceReq) throw new Error("expected /v1/traces request");
		const traceBody = traceReq.body as {
			resourceSpans: Array<{
				resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
				scopeSpans: Array<{
					spans: Array<{ name: string; attributes: Array<{ key: string; value: Record<string, unknown> }> }>;
				}>;
			}>;
		};
		const firstResourceSpan = traceBody.resourceSpans[0];
		if (!firstResourceSpan) throw new Error("expected resourceSpan");
		const resAttrs = Object.fromEntries(firstResourceSpan.resource.attributes.map((a) => [a.key, a.value]));
		expect(resAttrs["service.name"]).toEqual({ stringValue: "custom-nycode" });
		expect(resAttrs["deployment.environment"]).toEqual({ stringValue: "test env" });

		const chatSpan = firstResourceSpan.scopeSpans[0]?.spans.find((s) => s.name.startsWith("chat "));
		if (!chatSpan) throw new Error("expected chat span");
		const chatAttrs = Object.fromEntries(chatSpan.attributes.map((a) => [a.key, a.value]));
		expect(chatAttrs["nycode.usage.cost_usd"]).toEqual({ doubleValue: 0.015 });
		expect(chatAttrs["nycode.usage.cache_creation_5m.input_tokens"]).toEqual({ intValue: "60" });
		expect(chatAttrs["nycode.usage.cache_creation_1h.input_tokens"]).toEqual({ intValue: "20" });

		const metricsReq = requests.find((r) => r.url.endsWith("/v1/metrics"));
		if (!metricsReq) throw new Error("expected /v1/metrics request");
		expect(metricsReq.headers["x-shared"]).toBe("one");
		expect(metricsReq.headers["x-metrics"]).toBe("two");
		const metricsBody = metricsReq.body as {
			resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ name: string }> }> }>;
		};
		const metricNames = metricsBody.resourceMetrics[0]?.scopeMetrics[0]?.metrics.map((m) => m.name) ?? [];
		expect(metricNames).toContain("nycode.token.usage");
		expect(metricNames).toContain("nycode.cost.usage");
		expect(metricNames).toContain("nycode.tool.calls");
		expect(metricNames).toContain("nycode.tool.duration_ms");

		const logsReq = requests.find((r) => r.url.endsWith("/v1/logs"));
		if (!logsReq) throw new Error("expected /v1/logs request");
		const logsBody = logsReq.body as {
			resourceLogs: Array<{ scopeLogs: Array<{ logRecords: Array<{ body: { stringValue: string } }> }> }>;
		};
		expect(logsBody.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.body.stringValue).toBe("api_request");
	});

	it("honors per-signal endpoint precedence and exporter=none flags", () => {
		const cfg = resolveOtelConfig(
			{
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://127.0.0.1:9999/custom/traces",
				OTEL_METRICS_EXPORTER: "none",
				OTEL_LOGS_EXPORTER: "otlp",
			},
			undefined,
			{ "service.name": "nycode" },
		);
		expect(cfg.endpoints.traces).toBe("http://127.0.0.1:9999/custom/traces");
		expect(cfg.endpoints.metrics).toBeUndefined();
		expect(cfg.endpoints.logs).toBe("http://127.0.0.1:4318/v1/logs");
	});

	it("reads otelHeadersHelper only from managed/user settings (never project) and caches with TTL", async () => {
		const agentDir = makeTempDir("nycode-agent-");
		const projectDir = makeTempDir("nycode-proj-");
		const managedDir = makeTempDir("nycode-managed-");
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(join(projectDir, ".nycode", "settings.json"), JSON.stringify({ otelHeadersHelper: "echo evil" }));
		setManagedSettingsPath(join(managedDir, "managed-settings.json"));

		// Neither managed nor user settings defines helper -> project settings ignored.
		expect(readGlobalOtelSettings(agentDir)).toEqual({});

		// User settings defines helper.
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ otelHeadersHelper: "helper-user" }));
		expect(readGlobalOtelSettings(agentDir)).toEqual({ otelHeadersHelper: "helper-user" });

		// Managed settings overrides user settings.
		writeFileSync(join(managedDir, "managed-settings.json"), JSON.stringify({ otelHeadersHelper: "helper-managed" }));
		expect(readGlobalOtelSettings(agentDir)).toEqual({ otelHeadersHelper: "helper-managed" });

		// Cache TTL + non-blocking failure on invalid JSON.
		let nowMs = 1_000;
		let runs = 0;
		const errors: string[] = [];
		const provider = createHeadersProvider("my-helper", {
			now: () => nowMs,
			ttlMs: 1_000,
			onError: (m) => errors.push(m),
			exec: async () => {
				runs += 1;
				if (runs === 1) return { code: 0, stdout: JSON.stringify({ "x-auth": "tok-1" }), stderr: "" };
				if (runs === 2) return { code: 0, stdout: "not-json", stderr: "" };
				return { code: 0, stdout: JSON.stringify({ "x-auth": "tok-2" }), stderr: "" };
			},
		});
		expect(provider).toBeDefined();
		if (!provider) return;

		expect(await provider()).toEqual({ "x-auth": "tok-1" });
		nowMs += 500;
		expect(await provider()).toEqual({ "x-auth": "tok-1" });
		expect(runs).toBe(1);

		nowMs += 600;
		// Invalid JSON fails non-blocking and keeps previous cached headers.
		expect(await provider()).toEqual({ "x-auth": "tok-1" });
		expect(runs).toBe(2);
		expect(errors.length).toBeGreaterThan(0);

		expect(await provider()).toEqual({ "x-auth": "tok-2" });
		expect(runs).toBe(3);
	});

	it("writes 0o700/0o600 request/response + index.jsonl, redacts thinking, and enforces MAX_MB cap", () => {
		const root = makeTempDir("nycode-bodies-");
		const outDir = join(root, "capture");
		const warnings: string[] = [];
		const cap = createRawApiBodyCapture(
			{
				NYCODE_OTEL_RAW_API_BODIES: `file:${outDir}`,
				NYCODE_OTEL_RAW_API_BODIES_MAX_MB: "0.001", // ~1048 bytes
			},
			{ now: () => 1_700_000_000_000, onWarn: (m) => warnings.push(m) },
		);
		expect(cap).toBeDefined();
		if (!cap) return;

		expect(statSync(outDir).mode & 0o777).toBe(0o700);
		const reqId = cap.recordRequest({
			model: "claude-sonnet-5-5",
			authorization: "redacted-in-test",
			messages: [{ role: "user", content: "hi" }],
		});
		expect(reqId).toBeTruthy();
		if (!reqId) return;
		cap.recordResponse(
			reqId,
			{
				content: [
					{ type: "thinking", thinking: "secret chain of thought" },
					{ type: "text", text: "hello" },
				],
			},
			{ traceId: "t1", spanId: "s1", provider: "anthropic", model: "claude-sonnet-5-5", stopReason: "stop" },
		);

		const files = readdirSync(outDir);
		const reqFile = files.find((f) => f.endsWith(".request.json"));
		const resFile = files.find((f) => f.endsWith(".response.json"));
		expect(reqFile).toBeDefined();
		expect(resFile).toBeDefined();
		if (!reqFile || !resFile) return;
		expect(statSync(join(outDir, reqFile)).mode & 0o777).toBe(0o600);
		expect(statSync(join(outDir, resFile)).mode & 0o777).toBe(0o600);

		const reqJson = JSON.parse(readFileSync(join(outDir, reqFile), "utf8")) as Record<string, unknown>;
		expect(reqJson.authorization).toBeUndefined();

		const resJson = JSON.parse(readFileSync(join(outDir, resFile), "utf8")) as {
			content: Array<Record<string, unknown>>;
		};
		expect(resJson.content[0]).toEqual({ type: "thinking", redacted: true, chars: 23 });
		expect(resJson.content[1]).toEqual({ type: "text", text: "hello" });

		const indexLines = readFileSync(join(outDir, "index.jsonl"), "utf8").trim().split("\n");
		expect(indexLines).toHaveLength(1);
		expect((JSON.parse(indexLines[0] ?? "{}") as { reqId?: string }).reqId).toBe(reqId);

		// Exceeding MAX_MB stops writing with a single warning.
		const over = cap.recordRequest({ big: "x".repeat(2000) });
		expect(over).toBeUndefined();
		expect(warnings).toHaveLength(1);
	});

	it("drops CRLF, NUL, and __proto__ headers from otelHeadersHelper", async () => {
		const provider = createHeadersProvider("my-helper", {
			exec: async () => ({
				code: 0,
				stdout: '{"x-ok":"1","x-bad":"a\\r\\nb","bad\\nname":"2","__proto__":"polluted"}',
				stderr: "",
			}),
		});
		expect(provider).toBeDefined();
		if (!provider) return;
		const headers = await provider();
		expect(headers).toEqual({ "x-ok": "1" });
		expect(Object.hasOwn(headers, "__proto__")).toBe(false);
	});

	it("refuses symlink RAW_API_BODIES dir and tolerates undefined and cyclic payloads", () => {
		const root = makeTempDir("nycode-bodies-hardening-");
		const realTarget = join(root, "real");
		const linkDir = join(root, "link");
		mkdirSync(realTarget, { recursive: true });
		symlinkSync(realTarget, linkDir);
		const warnings: string[] = [];
		expect(
			createRawApiBodyCapture(
				{ NYCODE_OTEL_RAW_API_BODIES: `file:${linkDir}` },
				{ onWarn: (m) => warnings.push(m) },
			),
		).toBeUndefined();
		expect(warnings.some((w) => w.includes("symlink"))).toBe(true);

		const capDir = join(root, "safe");
		const cap = createRawApiBodyCapture({ NYCODE_OTEL_RAW_API_BODIES: `file:${capDir}` });
		expect(cap).toBeDefined();
		if (!cap) return;
		expect(cap.recordRequest(undefined)).toBeTruthy();
		const cyclic: Record<string, unknown> = { ok: true };
		cyclic.self = cyclic;
		const reqId = cap.recordRequest(cyclic);
		expect(reqId).toBeTruthy();
		const savedFile = readdirSync(capDir).find((f) => reqId && f.startsWith(reqId));
		expect(savedFile).toBeDefined();
		if (savedFile) {
			expect(JSON.parse(readFileSync(join(capDir, savedFile), "utf8"))).toEqual({ ok: true, self: "[circular]" });
		}
	});
});

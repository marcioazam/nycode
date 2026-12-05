// Respawn decision, delay, session args and abortable wait (subagent/respawn) (vitest port)
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "vitest";
import * as r from "../../../../src/extensions/subagent/respawn/index.ts";

const ok = { role: "assistant", stopReason: "stop" };
const err = (errorMessage = "boom") => ({ role: "assistant", stopReason: "error", errorMessage });
const base = { wasAborted: false, attempts: 0, exitCode: 1, messages: [ok], env: {} };

test("respawna: exit != 0, morto por sinal, último turno em erro, sem mensagem do assistente", () => {
	assert.match(r.shouldRespawn(base) ?? "", /^exit code 1/);
	assert.match(r.shouldRespawn({ ...base, exitCode: null }) ?? "", /by signal/);
	assert.match(r.shouldRespawn({ ...base, exitCode: 0, messages: [err("503 unavailable")] }) ?? "", /503 unavailable/);
	assert.match(r.shouldRespawn({ ...base, exitCode: 0, messages: [] }) ?? "", /no assistant message/);
	assert.match(r.shouldRespawn({ ...base, attempts: 1 }) ?? "", /exit code 1/);
});

test("não respawna: sucesso, aborto, stop do usuário, partial, env 0, 2 tentativas usadas", () => {
	assert.equal(r.shouldRespawn({ ...base, exitCode: 0 }), undefined);
	assert.equal(r.shouldRespawn({ ...base, wasAborted: true }), undefined);
	assert.equal(r.shouldRespawn({ ...base, stopBy: "user" }), undefined);
	assert.equal(r.shouldRespawn({ ...base, partial: true }), undefined);
	assert.equal(r.shouldRespawn({ ...base, env: { NYCODE_SUBAGENT_RESPAWN: "0" } }), undefined);
	assert.equal(r.shouldRespawn({ ...base, attempts: 2 }), undefined);
});

test("não respawna erro não retentável do provedor (mensagem ou stderr)", () => {
	for (const m of [
		"insufficient_quota",
		"Billing hard limit",
		"quota exceeded",
		"out of budget",
		"usage limit reached",
		"authentication_error",
		"invalid_api_key",
		"permission_error",
		"invalid_request_error",
	])
		assert.equal(r.shouldRespawn({ ...base, messages: [err(m)] }), undefined, m);
	assert.equal(r.shouldRespawn({ ...base, messages: [], stderr: "Error: invalid_api_key" }), undefined);
});

// Measured with a fake provider (2026-11-24): a child without credentials exits in 0.14 s with "No API key found",
// and the parent used to wait 20 s + 60 s for two identical failing respawns. Unknown models hit the same case.
// The text appears at the start of stderr before the long /login help, so the check scans all of stderr, not just a 300-char tail.
test("não respawna falta de credencial nem modelo inexistente, mesmo com a ajuda longa depois", () => {
	const ajuda = `\n\nUse /login to log into a provider via OAuth or API key. See:\n  ${"/x".repeat(200)}/providers.md\n`;
	for (const stderr of [
		`No API key found for anthropic.${ajuda}`,
		'Error: Model "nope/zzz" not found. Use --list-models',
		"Error [ERR_MODULE_NOT_FOUND]: Cannot find module '@nycode/ai/dist/utils/sse.js'",
		"Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './utils/sse' is not defined",
	])
		assert.equal(r.shouldRespawn({ ...base, messages: [], stderr }), undefined, stderr.slice(0, 40));
});

test("orçamento do lane esgotado = sem respawn; só é chamado quando o resto já decidiu respawnar", () => {
	let calls = 0;
	assert.equal(
		r.shouldRespawn({
			...base,
			claimBudget: () => {
				calls++;
				return "Subagent cost budget spent";
			},
		}),
		undefined,
	);
	assert.equal(
		r.shouldRespawn({
			...base,
			claimBudget: () => {
				calls++;
				return undefined;
			},
		}) !== undefined,
		true,
	);
	assert.equal(
		r.shouldRespawn({
			...base,
			exitCode: 0,
			claimBudget: () => {
				calls++;
				return undefined;
			},
		}),
		undefined,
	);
	assert.equal(calls, 2);
});

test("falha segura: exceção na decisão = sem respawn; motivo limitado a 200 caracteres", () => {
	assert.equal(r.shouldRespawn({ ...base, messages: null as never }), undefined);
	assert.equal(
		r.shouldRespawn({
			...base,
			claimBudget: () => {
				throw new Error("x");
			},
		}),
		undefined,
	);
	const reason = r.shouldRespawn({ ...base, stderr: "x".repeat(1000) });
	assert.ok(reason !== undefined && reason.length <= 200);
});

test("espera: 20s e 60s; NYCODE_SUBAGENT_RESPAWN_DELAY_MS substitui", () => {
	assert.equal(r.respawnDelayMs(0, {}), 20_000);
	assert.equal(r.respawnDelayMs(1, {}), 60_000);
	assert.equal(r.respawnDelayMs(1, { NYCODE_SUBAGENT_RESPAWN_DELAY_MS: "5" }), 5);
});

test("args: --no-session vira sessão persistida; respawn só troca a tarefa", () => {
	const args = ["--mode", "json", "-p", "--no-session", "--system-prompt", "/p.md", "Task: x"];
	r.useSessionArgs(args, "/tmp/d", "nycode-fg-abcd1234");
	assert.deepEqual(args, [
		"--mode",
		"json",
		"-p",
		"--session-id",
		"nycode-fg-abcd1234",
		"--session-dir",
		"/tmp/d",
		"--system-prompt",
		"/p.md",
		"Task: x",
	]);
	const before = args.slice(0, -1);
	args[args.length - 1] = r.respawnTask("exit code 1: boom");
	assert.deepEqual(args.slice(0, -1), before);
	assert.match(
		args.at(-1) ?? "",
		/^Your previous run of this task stopped unexpectedly \(exit code 1: boom\)\. Your full prior conversation is loaded\./,
	);
	assert.ok(!args.includes("--no-session"));
});

test("sessão: diretório temporário criado; espera abortável", async () => {
	const d = r.makeSessionDir();
	assert.ok(d !== undefined);
	assert.match(d, /nycode-fg-session-/);
	rmSync(d, { recursive: true });
	assert.equal(await r.sleepAbortable(5), false);
	const ac = new AbortController();
	setTimeout(() => ac.abort(), 10);
	assert.equal(await r.sleepAbortable(60_000, ac.signal), true);
	assert.equal(await r.sleepAbortable(60_000, AbortSignal.abort()), true);
});

test("categorizeStop (G6): usage_limit, rate_limit, auth, crash, aborted, ok", () => {
	assert.equal(r.categorizeStop({ state: "failed", error: "usage limit reached" }), "usage_limit");
	assert.equal(r.categorizeStop({ state: "failed", error: "Error: quota exceeded" }), "usage_limit");
	assert.equal(r.categorizeStop({ state: "failed", error: "insufficient_quota" }), "usage_limit");
	assert.equal(r.categorizeStop({ state: "failed", error: "429 too many requests" }), "rate_limit");
	assert.equal(r.categorizeStop({ state: "failed", error: "rate limit exceeded, retry later" }), "rate_limit");
	assert.equal(r.categorizeStop({ state: "failed", error: "invalid_api_key" }), "auth");
	assert.equal(r.categorizeStop({ state: "failed", error: "No API key found for anthropic." }), "auth");
	assert.equal(r.categorizeStop({ state: "failed", error: "authentication_error" }), "auth");
	assert.equal(r.categorizeStop({ state: "failed", error: "boom" }), "crash");
	assert.equal(r.categorizeStop({ state: "failed" }), "crash");
	assert.equal(r.categorizeStop({ state: "cancelled" }), "aborted");
	assert.equal(r.categorizeStop({ state: "done" }), "ok");
	assert.equal(r.categorizeStop({ state: "done", stoppedBy: "user" }), "aborted");
});

test("429 simples continua retentável (respawn como hoje); usage limit não", () => {
	assert.match(r.shouldRespawn({ ...base, messages: [err("429 too many requests")] }) ?? "", /429/);
	assert.equal(r.shouldRespawn({ ...base, messages: [err("usage limit reached")] }), undefined);
});

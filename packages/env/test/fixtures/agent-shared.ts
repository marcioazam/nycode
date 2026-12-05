// Shared harness of the agent tests: daemon cli/install/start helpers over a fake Radius relay, polling and
// local-server utilities, and the cleanup registry of the file that imports it.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import { afterAll } from "vitest";
import { daemon } from "../daemon/daemon-binary.ts";
import { FakeRelay } from "./agent-relay.ts";
import { acceptUpgrade, offeredProtocols } from "./agent-ws.ts";

export const context = BACKGROUND_CONTEXT;
export const bridge = resolve(import.meta.dirname, "agent-bridge.ts");
const cleanups: (() => void)[] = [];
afterAll(() => {
	for (const cleanup of cleanups.reverse()) cleanup();
});

/** Run `cleanup` when the test file ends, after the cleanups registered later and before the earlier ones. */
export function defer(cleanup: () => void): void {
	cleanups.push(cleanup);
}

export function stateDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-env-agent-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** Run a setup command of the daemon; resolves with its output and exit code. */
export function cli(args: string[], input = ""): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((done) => {
		const child = spawn(daemon, args, { stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
		// A command may exit before reading its input (`status` never does): the pipe then breaks, and what the command
		// did is in its exit code and output, which the test checks. Any other error of the pipe fails the run.
		child.stdin.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code !== "EPIPE") done({ code: -1, stdout, stderr: `${stderr}${error.message}` });
		});
		child.stdin.end(input);
	});
}

export function lastJson(stdout: string): Record<string, unknown> {
	const lines = stdout.trim().split("\n");
	return JSON.parse(lines[lines.length - 1] as string) as Record<string, unknown>;
}

/** A running `nycode-env agent`; killed when the tests end. */
export function startAgent(state: string): { child: ChildProcess; log: () => string } {
	const child = spawn(daemon, ["agent", "--state", state], { stdio: ["ignore", "ignore", "pipe"] });
	let log = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		log += chunk.toString("utf8");
	});
	cleanups.push(() => child.kill("SIGKILL"));
	return { child, log: () => log };
}

export async function until<T>(
	check: () => T | undefined | false | Promise<T | undefined | false>,
	what: string,
	timeoutMs = 15_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await check();
		if (value) return value;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resume) => setTimeout(resume, 50));
	}
}

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export type Answer = { status?: number; headers?: Record<string, string>; body: Buffer | string; delayMs?: number };

/** A local HTTP server for forwards: answers with what it received, or as `routes` say. */
export async function localServer(
	routes: (request: IncomingMessage, body: Buffer) => Answer | undefined = () => undefined,
): Promise<{ server: Server; port: number; requests: string[] }> {
	const requests: string[] = [];
	const server = createServer((request, response) => {
		requests.push(`${request.method} ${request.url}`);
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const body = Buffer.concat(chunks);
			const answer = routes(request, body) ?? {
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					method: request.method,
					url: request.url,
					headers: request.headers,
					length: body.length,
				}),
			};
			setTimeout(() => {
				response.writeHead(answer.status ?? 200, answer.headers ?? {});
				response.end(answer.body);
			}, answer.delayMs ?? 0);
		});
	});
	server.on("upgrade", (request, socket, head) => {
		const protocols = offeredProtocols(request);
		const peer = acceptUpgrade(request, socket, head, protocols[0]);
		peer.send(JSON.stringify({ protocols, headers: request.headers, url: request.url }));
		peer.onMessage((message) => {
			if ("text" in message && message.text.startsWith("close:")) peer.close(Number(message.text.slice(6)), "bye");
			else peer.send("text" in message ? `echo:${message.text}` : message.binary);
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	cleanups.push(() => {
		server.closeAllConnections();
		server.close();
	});
	return { server, port: (server.address() as AddressInfo).port, requests };
}

/**
 * A machine enrolled on a fresh fake relay (`install --no-service`, named "test machine") with its agent running:
 * the host connection is up when this resolves. Replaces the ordering dependency the agent tests once had on the
 * enrollment test of the monolithic file.
 */
export async function enrolledAgent(): Promise<{
	relay: FakeRelay;
	state: string;
	agent: ReturnType<typeof startAgent>;
}> {
	const relay = await new FakeRelay().start();
	cleanups.push(() => relay.close());
	const state = stateDir();
	const installed = await cli([
		"install",
		"--gateway",
		relay.url,
		"--code",
		relay.code(),
		"--name",
		"test machine",
		"--state",
		state,
		"--no-service",
	]);
	if (installed.code !== 0) throw new Error(`install failed: ${installed.stderr}`);
	const connected = relay.waitForHost();
	const agent = startAgent(state);
	await connected;
	return { relay, state, agent };
}

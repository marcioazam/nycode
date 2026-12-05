import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRequest } from "../../../src/core/lifecycle/request.ts";
import { type SupervisorDeps, superviseIfInteractive } from "../../../src/core/lifecycle/supervisor.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nycode-lc-hard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("Lifecycle hardening (U01-RA-011..012)", () => {
	it("U01-RA-011: readRequest returns invalid (not TypeError) for primitive/null/array JSON payloads", () => {
		const uid = process.getuid?.();
		for (const payload of ["null", "42", '"hello"', "true", "[]"]) {
			const file = join(root, `req-${payload.replace(/[^a-z0-9]/gi, "_")}.json`);
			writeFileSync(file, payload, { encoding: "utf8", mode: 0o600 });
			if (process.platform !== "win32") chmodSync(file, 0o600);
			expect(readRequest(file, { argc: 0, eligible: false, bypass: false }, uid)).toEqual({ kind: "invalid" });
		}
	});

	it("U01-RA-012: supervisor removes SIGTERM/SIGHUP/SIGINT listeners when spawned child emits error", async () => {
		const beforeTerm = process.listenerCount("SIGTERM");
		const beforeHup = process.listenerCount("SIGHUP");
		const beforeInt = process.listenerCount("SIGINT");

		class ExitStop extends Error {
			readonly code: number;
			constructor(code: number) {
				super(`exit ${code}`);
				this.code = code;
			}
		}

		const deps: SupervisorDeps = {
			env: { TMPDIR: root },
			pid: process.pid,
			uid: process.getuid?.(),
			isTty: () => true,
			command: (args) => ({ file: "/nonexistent/nycode", args }),
			spawnChild: () => {
				const child = new EventEmitter() as ChildProcess;
				child.kill = () => true;
				queueMicrotask(() => child.emit("error", new Error("ENOENT")));
				return child;
			},
			confirmBypass: async () => false,
			log: () => {},
			exit: (code) => {
				throw new ExitStop(code);
			},
		};

		await expect(superviseIfInteractive([], deps)).rejects.toThrow("exit 127");
		expect(process.listenerCount("SIGTERM")).toBe(beforeTerm);
		expect(process.listenerCount("SIGHUP")).toBe(beforeHup);
		expect(process.listenerCount("SIGINT")).toBe(beforeInt);
	});

	it("property: readRequest never throws on arbitrary single-line file payloads", () => {
		const uid = process.getuid?.();
		const file = join(root, "fuzz-req.json");
		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), (payload) => {
				writeFileSync(file, payload, { encoding: "utf8", mode: 0o600 });
				if (process.platform !== "win32") chmodSync(file, 0o600);
				const res = readRequest(file, { argc: 2, eligible: false, bypass: false }, uid);
				expect(["none", "invalid", "plan"]).toContain(res.kind);
			}),
			{ numRuns: 60 },
		);
	});
});

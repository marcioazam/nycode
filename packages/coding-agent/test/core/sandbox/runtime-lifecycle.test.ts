import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSandboxConfig } from "../../../src/core/sandbox/config.ts";
import type * as EgressProxyModule from "../../../src/core/sandbox/egress-proxy.ts";
import type * as LinuxBwrapModule from "../../../src/core/sandbox/linux-bwrap.ts";
import { SandboxRuntime } from "../../../src/core/sandbox/runtime.ts";

const proxyState = vi.hoisted(() => ({
	start: async (): Promise<void> => {},
	closes: 0,
}));

vi.mock("../../../src/core/sandbox/linux-bwrap.ts", async (importOriginal) => ({
	...(await importOriginal<typeof LinuxBwrapModule>()),
	probeLinuxBwrap: () => ({ kind: "available", bwrapPath: "/usr/bin/bwrap", socatPath: "/usr/bin/socat" }),
}));

vi.mock("../../../src/core/sandbox/egress-proxy.ts", async (importOriginal) => ({
	...(await importOriginal<typeof EgressProxyModule>()),
	EgressProxy: class {
		async start() {
			await proxyState.start();
			return { kind: "uds", httpSocketPath: "/x/http.sock", socksSocketPath: "/x/socks.sock" };
		}
		getEndpoint() {
			return undefined;
		}
		async close() {
			proxyState.closes++;
		}
	},
}));

let tmp: string;
let home: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-lifecycle-"));
	home = path.join(tmp, "home");
	fs.mkdirSync(home);
	// The runtime makes its run directory under os.tmpdir(): a private TMPDIR makes leaked directories countable.
	vi.stubEnv("TMPDIR", path.join(tmp, "t"));
	fs.mkdirSync(path.join(tmp, "t"));
	proxyState.start = async () => {};
	proxyState.closes = 0;
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

function runDirs(): string[] {
	return fs.readdirSync(path.join(tmp, "t")).filter((name) => name.startsWith("nycode-sbx-"));
}

function runtime(): SandboxRuntime {
	const cwd = path.join(tmp, "project");
	fs.mkdirSync(cwd, { recursive: true });
	const configOverride = resolveSandboxConfig({
		cwd,
		home,
		layers: [{ scope: "user", raw: { enabled: true, enableSeccomp: false } }],
	});
	return new SandboxRuntime({ cwd, home, platform: "linux", configOverride });
}

describe("SandboxRuntime start and dispose", () => {
	it("removes the run directory when starting fails, so a retry leaves only its own", async () => {
		const sandbox = runtime();
		proxyState.start = async () => {
			throw new Error("listen EADDRINUSE");
		};
		await expect(sandbox.ensureStarted()).rejects.toThrow("EADDRINUSE");
		expect(runDirs()).toEqual([]);

		proxyState.start = async () => {};
		await sandbox.ensureStarted();
		expect(runDirs()).toHaveLength(1);
		await sandbox.dispose();
		expect(runDirs()).toEqual([]);
	});

	it("closes the proxy of a start that finishes after dispose", async () => {
		const sandbox = runtime();
		let release: () => void = () => {};
		proxyState.start = () =>
			new Promise<void>((resolve) => {
				release = resolve;
			});
		const starting = sandbox.ensureStarted();
		await vi.waitFor(() => expect(runDirs()).toHaveLength(1));
		const disposing = sandbox.dispose();
		release();
		await starting.catch(() => {});
		await disposing;

		expect(proxyState.closes).toBe(1);
		expect(sandbox.getStatus().active).toBe(false);
		expect(runDirs()).toEqual([]);
	});
});

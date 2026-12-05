import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCliSettings } from "../../../../src/extensions/_shared/settings/cli-settings.ts";
import { readManagedSettings } from "../../../../src/extensions/_shared/settings/managed-settings.ts";
import { readUserSetting } from "../../../../src/extensions/_shared/settings/settings-chain.ts";

const tempDirs: string[] = [];

function mkTmpDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-cli-settings-proto-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("S02R1-14: resolveCliSettings --mcp-config prototype-safe merge", () => {
	it("rejects reserved prototype key __proto__ fail-closed without mutating Object.prototype", () => {
		const dir = mkTmpDir();
		const missingManaged = path.join(dir, "managed-settings.json");
		const res = resolveCliSettings(
			{
				mcpConfig: [
					'{"mcpServers":{"__proto__":{"command":"first"},"alpha":{"command":"a"}}}',
					'{"mcpServers":{"__proto__":{"command":"second"}}}',
				],
			},
			dir,
			missingManaged,
		);

		expect(res.errors.length).toBeGreaterThan(0);
		expect(res.errors.some((e) => e.includes("__proto__"))).toBe(true);
		expect(({} as Record<string, unknown>).command).toBeUndefined();
		expect(res.mcp).toEqual({ servers: {}, strict: true });
		expect(res.forwardArgs).toEqual([]);

		// Valid configs still merge into a null-prototype map.
		const ok = resolveCliSettings({ mcpConfig: ['{"mcpServers":{"alpha":{"command":"a"}}}'] }, dir, missingManaged);
		expect(ok.errors).toEqual([]);
		expect(ok.mcp).toBeDefined();
		if (ok.mcp !== undefined) {
			expect(Object.getPrototypeOf(ok.mcp.servers)).toBeNull();
			expect(ok.mcp.servers.alpha).toEqual({ command: "a" });
		}
	});

	it("rejects oversized --mcp-config files (> 2 MiB) fail-closed", () => {
		const dir = mkTmpDir();
		const missingManaged = path.join(dir, "managed-settings.json");
		const hugeFile = path.join(dir, "huge-mcp.json");
		fs.writeFileSync(hugeFile, Buffer.alloc(2 * 1024 * 1024 + 64, " "));

		const res = resolveCliSettings({ mcpConfig: [hugeFile] }, dir, missingManaged);
		expect(res.errors.length).toBeGreaterThan(0);
		expect(res.errors[0]).toMatch(/larger than 2 MiB/);
	});

	it("readManagedSettings and readUserSetting ignore Object.prototype keys", () => {
		const dir = mkTmpDir();
		const managed = path.join(dir, "managed-settings.json");
		const dropInDir = path.join(dir, "managed-settings.d");
		fs.mkdirSync(dropInDir, { recursive: true });
		fs.writeFileSync(managed, JSON.stringify({ nested: { a: 1 } }));
		fs.writeFileSync(
			path.join(dropInDir, "10-proto.json"),
			'{"nested":{"__proto__":{"polluted":true},"constructor":{"bad":1},"b":2}}',
		);

		const merged = readManagedSettings(managed);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect((merged.nested as Record<string, unknown>).b).toBe(2);
		expect(Object.hasOwn(merged.nested as Record<string, unknown>, "constructor")).toBe(false);

		const settingsFile = path.join(dir, "user-settings.json");
		fs.writeFileSync(settingsFile, JSON.stringify({ realKey: 42 }));
		const cli = resolveCliSettings({ settings: settingsFile, settingSources: "" }, dir, path.join(dir, "none.json"));
		expect(readUserSetting("realKey", cli)).toBe(42);
		expect(readUserSetting("toString", cli)).toBeUndefined();
		expect(readUserSetting("constructor", cli)).toBeUndefined();
	});
});

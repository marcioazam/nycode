// RpcClient bounds what it keeps of the child's stderr and does not lose a response the child wrote just before exiting.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { RpcClient } from "../../../../src/modes/rpc/client/rpc-client.ts";

const tempDirs: string[] = [];

function writeChildScript(contents: string): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-rpc-client-drain-"));
	tempDirs.push(dir);
	const path = join(dir, "child.mjs");
	writeFileSync(path, contents);
	return path;
}

afterEach(() => {
	vi.restoreAllMocks();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("RpcClient child output", () => {
	test("keeps only the tail of a stderr flood", async () => {
		// The client forwards the child's stderr to its own; keep the test output clean.
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const client = new RpcClient({
			skipInitialize: true,
			cliPath: writeChildScript(`
const chunk = "x".repeat(64 * 1024);
for (let i = 0; i < 32; i++) process.stderr.write(chunk);
process.stderr.write("END-MARKER\\n");
process.stdin.resume();
`),
		});
		try {
			await client.start();
			await vi.waitFor(() => expect(client.getStderr()).toContain("END-MARKER"), { timeout: 10_000 });

			expect(client.getStderr().length).toBeLessThanOrEqual(64 * 1024);
		} finally {
			await client.stop();
		}
	});

	test("delivers a large response the child wrote right before exiting", async () => {
		const client = new RpcClient({
			skipInitialize: true,
			requestTimeoutMs: 10_000,
			cliPath: writeChildScript(`
process.stdin.setEncoding("utf8");
process.stdin.once("data", (chunk) => {
	const msg = JSON.parse(chunk.split("\\n")[0]);
	const line = JSON.stringify({
		id: msg.id,
		type: "response",
		command: "get_commands",
		success: true,
		data: { commands: [], padding: "x".repeat(1024 * 1024) },
	}) + "\\n";
	// The write blocks until the parent drained the pipe; the exit follows the last byte at once.
	process.stdout.write(line, () => process.exit(0));
});
process.stdin.resume();
`),
		});
		try {
			await client.start();

			await expect(client.getCommands()).resolves.toEqual([]);
		} finally {
			await client.stop();
		}
	});
});

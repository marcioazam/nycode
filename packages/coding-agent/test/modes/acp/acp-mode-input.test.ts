// ACP mode reads untrusted stdin: lines that are not JSON-RPC objects, oversized lines and malformed prompt blocks.
// In process, stdio replaced by a stream; no session is created, so no provider is involved.
import { PassThrough, type Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import { promptFromBlocks } from "../../../src/modes/acp/acp-protocol.ts";
import type * as Jsonl from "../../../src/modes/rpc/jsonl.ts";

const io = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("../../../src/core/lifecycle/output-guard.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	writeRawStdout: (text: string) => io.lines.push(...text.split("\n").filter(Boolean)),
}));
// The real input limit is far too large to exceed in a test: the same reader with a small limit.
vi.mock("../../../src/modes/rpc/jsonl.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Jsonl>();
	return {
		...actual,
		attachJsonlLineReader: (stream: Readable, onLine: (line: string) => void, options?: Jsonl.JsonlReaderOptions) =>
			actual.attachJsonlLineReader(
				stream,
				onLine,
				options === undefined ? options : { ...options, maxLineChars: 64 },
			),
	};
});

const { runAcpMode } = await import("../../../src/modes/acp/acp-mode.ts");

interface WireMessage {
	id?: number | string | null;
	result?: { protocolVersion?: number };
	error?: { code: number; message: string };
}

afterEach(() => {
	io.lines = [];
});

async function serve(input: string): Promise<WireMessage[]> {
	const stdin = new PassThrough();
	const realStdin = Object.getOwnPropertyDescriptor(process, "stdin");
	Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
	try {
		const runtime = {} as AgentSessionRuntime;
		const done = runAcpMode(runtime, { resolveProjectTrust: async () => false });
		stdin.write(input);
		stdin.end();
		await done;
		// A handler that is still running answers after stdin closed.
		await new Promise((resolve) => setImmediate(resolve));
		return io.lines.map((line) => JSON.parse(line) as WireMessage);
	} finally {
		if (realStdin) Object.defineProperty(process, "stdin", realStdin);
	}
}

const initialize = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`;

describe("runAcpMode input", () => {
	it("answers JSON that is not an object with an invalid-request error and keeps serving", async () => {
		const messages = await serve(`null\n42\n"text"\n[1]\n${initialize}`);

		expect(messages.filter((message) => message.error?.code === -32600)).toHaveLength(4);
		expect(messages.find((message) => message.id === 1)?.result?.protocolVersion).toBe(1);
	});

	it("answers text that is not JSON with a parse error", async () => {
		const messages = await serve(`{nope\n${initialize}`);

		expect(messages.find((message) => message.id === null)?.error?.code).toBe(-32700);
		expect(messages.find((message) => message.id === 1)?.result?.protocolVersion).toBe(1);
	});

	it("drops a line over the input limit with an invalid-request error and serves the next line", async () => {
		const oversized = `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "x".repeat(200) })}\n`;

		const messages = await serve(`${oversized}${initialize}`);

		const overflow = messages.filter((message) => message.error?.code === -32600);
		expect(overflow).toHaveLength(1);
		expect(overflow[0]?.error?.message).toContain("exceeds");
		expect(messages.some((message) => message.id === 2)).toBe(false);
		expect(messages.find((message) => message.id === 1)?.result?.protocolVersion).toBe(1);
	});
});

describe("promptFromBlocks wire input", () => {
	it("skips entries that are not objects", () => {
		const prompt = promptFromBlocks([null, 7, "text", [1], { type: "text", text: "kept" }]);

		expect(prompt).toEqual({ text: "kept", images: [] });
	});
});

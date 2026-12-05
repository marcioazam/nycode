import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { attachJsonlLineReader, serializeJsonLine } from "../../../src/modes/rpc/jsonl.ts";

describe("RPC JSONL framing", () => {
	test("serializes strict JSONL records without escaping Unicode separators", () => {
		const line = serializeJsonLine({ text: "a\u2028b\u2029c" });

		expect(line).toContain("a\u2028b\u2029c");
		expect(line.endsWith("\n")).toBe(true);
		expect(JSON.parse(line.trim())).toEqual({ text: "a\u2028b\u2029c" });
	});

	test("splits on LF only and preserves U+2028/U+2029 inside payloads", async () => {
		const lines: string[] = [];
		const stream = Readable.from([serializeJsonLine({ text: "a\u2028b\u2029c" })]);

		const done = new Promise<void>((resolve) => {
			stream.on("end", resolve);
		});

		attachJsonlLineReader(stream, (line) => {
			lines.push(line);
		});

		await done;

		expect(lines.map((line) => JSON.parse(line))).toEqual([{ text: "a\u2028b\u2029c" }]);
	});

	// Regression test for #12224: a line handler that throws must not leave its line to be joined with the next one.
	test("does not join a line whose handler threw with the next line", () => {
		const lines: string[] = [];
		const stream = new Readable({ read() {} });
		attachJsonlLineReader(stream, (line) => {
			lines.push(line);
			if (line === "prefix") throw new Error("handler failed");
		});

		stream.emit("data", "pre");
		expect(() => stream.emit("data", "fix\n")).toThrow("handler failed");
		stream.emit("data", "next\n");

		expect(lines).toEqual(["prefix", "next"]);
	});

	test("handles CRLF-delimited input", async () => {
		const lines: string[] = [];
		const stream = Readable.from([Buffer.from('{"a":1}\r\n{"b":2}\r\n')]);

		const done = new Promise<void>((resolve) => {
			stream.on("end", resolve);
		});

		attachJsonlLineReader(stream, (line) => {
			lines.push(line);
		});

		await done;

		expect(lines).toEqual(['{"a":1}', '{"b":2}']);
	});

	test("emits a final line without trailing LF", async () => {
		const lines: string[] = [];
		const stream = Readable.from([Buffer.from('{"a":1}')]);

		const done = new Promise<void>((resolve) => {
			stream.on("end", resolve);
		});

		attachJsonlLineReader(stream, (line) => {
			lines.push(line);
		});

		await done;

		expect(lines).toEqual(['{"a":1}']);
	});
	describe("line length limit", () => {
		async function readAll(
			chunks: string[],
			maxLineChars: number,
		): Promise<{ lines: string[]; overflows: number[] }> {
			const lines: string[] = [];
			const overflows: number[] = [];
			const stream = Readable.from(chunks);
			const done = new Promise<void>((resolve) => {
				stream.on("end", resolve);
			});
			attachJsonlLineReader(stream, (line) => lines.push(line), {
				maxLineChars,
				onOverflow: (limit) => overflows.push(limit),
			});
			await done;
			return { lines, overflows };
		}

		test("drops an oversized line up to its line feed, reports it once and keeps reading", async () => {
			const { lines, overflows } = await readAll(["abcdefghij", "klm\n", '{"a":1}\n'], 8);

			expect(overflows).toEqual([8]);
			expect(lines).toEqual(['{"a":1}']);
		});

		test("accepts a line of exactly the limit", async () => {
			const { lines, overflows } = await readAll(['{"a":1}\n'], 7);

			expect(overflows).toEqual([]);
			expect(lines).toEqual(['{"a":1}']);
		});

		test("drops an oversized last line that has no line feed", async () => {
			const { lines, overflows } = await readAll(["x".repeat(20)], 8);

			expect(overflows).toEqual([8]);
			expect(lines).toEqual([]);
		});

		test("reports every oversized line, not only the first", async () => {
			const { lines, overflows } = await readAll([`${"x".repeat(20)}\n${"y".repeat(20)}\nok\n`], 8);

			expect(overflows).toEqual([8, 8]);
			expect(lines).toEqual(["ok"]);
		});
	});
});

import { describe, expect, test } from "vitest";
import type { Args } from "../../src/cli/args/args.ts";
import { buildInitialMessage, decodeStdinBytes } from "../../src/cli/initial-message.ts";

function createArgs(messages: string[] = []): Args {
	return {
		messages: [...messages],
		fileArgs: [],
		unknownFlags: new Map(),
		resumeFlags: [],
		diagnostics: [],
	};
}

describe("buildInitialMessage", () => {
	test("merges piped stdin with the first CLI message into one prompt", () => {
		const parsed = createArgs(["Summarize the text given"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents\n",
		});

		expect(result.initialMessage).toBe("README contents\nSummarize the text given");
		expect(parsed.messages).toEqual([]);
	});

	test("uses stdin as the initial prompt when no CLI message is present", () => {
		const parsed = createArgs();
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents",
		});

		expect(result.initialMessage).toBe("README contents");
		expect(parsed.messages).toEqual([]);
	});

	test("combines stdin, file text, and first CLI message in one prompt", () => {
		const parsed = createArgs(["Explain it", "Second message"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "stdin\n",
			fileText: "file\n",
		});

		expect(result.initialMessage).toBe("stdin\nfile\nExplain it");
		expect(parsed.messages).toEqual(["Second message"]);
	});

	test("inserts a newline separator when stdin or file text lacks a trailing newline", () => {
		const fromStdin = buildInitialMessage({
			parsed: createArgs(["summarize this"]),
			stdinContent: "data",
		});
		expect(fromStdin.initialMessage).toBe("data\nsummarize this");

		const fromAll = buildInitialMessage({
			parsed: createArgs(["explain"]),
			stdinContent: "stdin",
			fileText: "file",
		});
		expect(fromAll.initialMessage).toBe("stdin\nfile\nexplain");

		const withEmptyStdin = buildInitialMessage({
			parsed: createArgs(["summarize this"]),
			stdinContent: "",
		});
		expect(withEmptyStdin.initialMessage).toBe("summarize this");
	});
});

// Audit 35: piped stdin is decoded by its BOM, separated from the prompt, and optionally framed.
describe("piped stdin", () => {
	test("keeps a line break between trimmed stdin and the prompt", () => {
		const result = buildInitialMessage({ parsed: createArgs(["Summarize"]), stdinContent: "README contents" });
		expect(result.initialMessage).toBe("README contents\nSummarize");
	});

	test("frames stdin after the prompt under NYCODE_STDIN_FRAMING=1", () => {
		const saved = process.env.NYCODE_STDIN_FRAMING;
		process.env.NYCODE_STDIN_FRAMING = "1";
		try {
			const result = buildInitialMessage({ parsed: createArgs(["xyz"]), stdinContent: "abc" });
			expect(result.initialMessage).toBe("xyz\n\n<stdin>\nabc\n</stdin>");
			expect(buildInitialMessage({ parsed: createArgs(), stdinContent: "abc" }).initialMessage).toBe("abc");
		} finally {
			if (saved === undefined) delete process.env.NYCODE_STDIN_FRAMING;
			else process.env.NYCODE_STDIN_FRAMING = saved;
		}
	});

	test("decodes UTF-8, UTF-16LE and UTF-16BE by their byte order mark", () => {
		expect(decodeStdinBytes(Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe("hi");
		expect(decodeStdinBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("olá", "utf16le")]))).toBe("olá");
		const be = Buffer.from("olá", "utf16le").swap16();
		expect(decodeStdinBytes(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe("olá");
		expect(decodeStdinBytes(Buffer.from("plain"))).toBe("plain");
	});

	test("drops the dangling byte of UTF-16BE input cut inside a code unit instead of throwing", () => {
		const be = Buffer.from("ola", "utf16le").swap16();
		expect(decodeStdinBytes(Buffer.concat([Buffer.from([0xfe, 0xff]), be, Buffer.from([0x00])]))).toBe("ola");
		expect(decodeStdinBytes(Buffer.from([0xfe, 0xff]))).toBe("");
	});
});

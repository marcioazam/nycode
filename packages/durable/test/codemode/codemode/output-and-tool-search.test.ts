// Durable code mode output and tool search.

import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ToolResultMessage } from "@nycode/ai";
import type { Context } from "@nycode/chord/context";
import { defineExtension, defineTool, ToolResultEntry } from "@nycode/durable";
import { obj, str } from "@nycode/schema";
import { describe, expect, it } from "vitest";
import type { CodemodeToolDetails } from "../../../src/codemode/records.ts";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import { openNodeSqliteStorage } from "../../../src/storage/sqlite/node.ts";
import { createReadTool } from "../../../src/tools/read.ts";
import { allEntries, openChat } from "../../support/chat-support.ts";
import { addTool } from "../../support/harness-support.ts";
import { context } from "../../support/session-support.ts";
import { aborted, deferred } from "../../support/task-support.ts";
import { codemodeChat, DONE, directories, restart, script, sqlitePath, tool } from "./codemode-test-support.ts";

describe("durable code mode output and tool search", () => {
	/** Run `code` once in a chat with a Node environment; the result's content and details. */
	async function runScript(code: string, chat = codemodeChat()) {
		chat.holds.block = false;
		const cwd = await mkdtemp(join(tmpdir(), "nycode-codemode-env-"));
		directories.add(cwd);
		chat.setup.faux.setResponses([script(code), DONE]);
		const { harness, root } = await openChat(await openNodeSqliteStorage(await sqlitePath()), chat.setup, {
			env: new NodeExecutionEnv({ cwd }),
		});
		await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
		const entry = (await allEntries(root)).find((candidate) => ToolResultEntry.is(candidate))!;
		const candidate = entry.model![0];
		if (candidate?.role !== "toolResult") throw new Error("The codemode result is not a tool result");
		const message = candidate as ToolResultMessage<CodemodeToolDetails>;
		await harness.close(context);
		return {
			text: message.content.map((item) => (item.type === "text" ? item.text : `<${item.type}>`)).join(""),
			message,
		};
	}

	// Regression for #12594: the VM gets only the retained text; the model gets the warning separately.
	it("reports schema-less truncation and a supplied spill path outside the script value, also after replay", async () => {
		const chat = codemodeChat();
		addTool(chat.setup.registry, {
			...tool("big", async () => ({
				output: [{ type: "text", text: "one\ntwo" }],
				diagnostics: [{ severity: "info", code: "full_output", message: "Full output: /tmp/big.txt" }],
			})),
			outputLimits: { maxLines: 1 },
		});
		const { harness, result } = await restart(
			chat,
			`const value = await tools.big({}); await tools.hold({}); return value.length;`,
		);
		expect(result).toEqual({
			text: "4<harness>\n[warn] tools.big: Output truncated to its beginning: 1 lines, 3 bytes dropped\nFull output: /tmp/big.txt\n</harness>",
			isError: false,
		});
		await harness.close(context);
	});

	it("does not warn when only a structured tool's model preview was cut", async () => {
		const chat = codemodeChat();
		addTool(chat.setup.registry, {
			...tool("big", async () => ({
				output: [{ type: "text", text: "one\ntwo" }],
				structuredOutput: "whole value",
			})),
			structuredOutputSchema: str(),
			outputLimits: { maxLines: 1 },
		});
		const { text } = await runScript(`return await tools.big({});`, chat);
		expect(text).toMatch(/Output:\nwhole value$/);
	});

	it("bounds truncation warnings for fan-out calls even when the script emits nothing", async () => {
		const chat = codemodeChat();
		addTool(chat.setup.registry, {
			...tool("big", async () => ({ output: [{ type: "text", text: "one\ntwo" }] })),
			outputLimits: { maxLines: 1 },
		});
		const { text } = await runScript(`await Promise.all(Array.from({length: 12}, () => tools.big({})));`, chat);
		expect(text.match(/\[warn\] tools\.big:/g)).toHaveLength(5);
		expect(text).toContain("[warn] Additional nested calls with truncated output: 7.");
		expect(text).not.toContain("Full output:");
	});

	it("lays out text items, console lines, and the returned value under a header", async () => {
		const { text } = await runScript(`text("one"); console.log("log", 1); text({ two: 2 }); return "three";`);
		expect(text).toMatch(/^Script completed\nWall time [\d.]+ seconds\nOutput:\n/);
		expect(text).toContain('==> text 1/3 <==\none\n==> text 2/3 <==\n{"two":2}\n==> text 3/3 <==\nthree');
		expect(text).toContain("<console_output>\nlog 1\n</console_output>");
	});

	it("cuts text past the token budget to its start and end, with the full text in a file", async () => {
		const { text, message } = await runScript(
			`// @options: {"max_output_tokens": 20}
			text("BEGIN" + "x".repeat(1000) + "END");`,
		);
		expect(text).toContain("Warning: truncated output");
		expect(text).toContain("BEGIN");
		expect(text).toContain("END");
		const path = message.details?.fullOutputPath;
		expect(text).toContain(`[Full output: ${path}`);
		expect(await readFile(path!, "utf8")).toBe(`BEGIN${"x".repeat(1000)}END`);
	});

	it("keeps a result inside the tool's output limits whatever max_output_tokens says, spilling the rest", async () => {
		// 6 MiB of text: over the Harness's 4 MiB limit, which would cut it without a spill file.
		const big = await runScript(
			`// @options: {"max_output_tokens": 2000000}
			return "x".repeat(6 * 1024 * 1024);`,
		);
		expect(big.text).toContain("Warning: truncated output");
		expect(big.text.length).toBeLessThanOrEqual(1024 * 1024 + 1000);
		expect((await readFile(big.message.details!.fullOutputPath!, "utf8")).length).toBe(6 * 1024 * 1024);
		// 200,000 short lines: within the byte limit, over the 100,000 lines one.
		const long = await runScript(
			`// @options: {"max_output_tokens": 2000000}
			return Array.from({ length: 200000 }, () => "a").join("\\n");`,
		);
		expect(long.text).toContain("Warning: truncated output");
		expect(long.text.split("\n").length).toBeLessThan(100_000);
		expect(long.message.details?.fullOutputPath).toBeDefined();
	});

	it("writes the result's files to the same paths when it reruns after a crash", async () => {
		const chat = codemodeChat();
		chat.holds.block = false;
		const cwd = await mkdtemp(join(tmpdir(), "nycode-codemode-env-"));
		directories.add(cwd);
		const written = deferred<string>();
		// The process dies after the full output was written and before the result was committed.
		class CrashAfterWrite extends NodeExecutionEnv {
			override async writeFile(path: string, content: string | Uint8Array, callContext: Context) {
				const result = await super.writeFile(path, content, callContext);
				written.resolve(path);
				await aborted(callContext.abortSignal!);
				return result;
			}
		}
		const storage = await sqlitePath();
		chat.setup.faux.setResponses([script(`// @options: {"max_output_tokens": 20}\nreturn "x".repeat(1000);`), DONE]);
		let opened = await openChat(await openNodeSqliteStorage(storage), chat.setup, {
			env: new CrashAfterWrite({ cwd }),
		});
		const id = (await opened.root.submit({ type: "input", content: "go" }, context)).id;
		const first = await written.promise;
		await opened.harness.close(context);
		opened = await openChat(await openNodeSqliteStorage(storage), chat.setup, { env: new NodeExecutionEnv({ cwd }) });
		opened.harness.resume();
		expect((await (await opened.harness.submission(id, context))!.wait(context)).status).toBe("done");
		const entry = (await allEntries(opened.root)).find((candidate) => ToolResultEntry.is(candidate))!;
		const details = (entry.model![0] as { details?: CodemodeToolDetails }).details;
		expect(details?.fullOutputPath).toBe(first);
		directories.add(dirname(first));
		expect(await readdir(dirname(first))).toEqual(["output.txt"]);
		await opened.harness.close(context);
	});

	it("saves images to files and names them next to the image", async () => {
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
		const { text, message } = await runScript(`image("data:image/png;base64,${png}");`);
		const saved = /\[Image saved to (\S+) \(image\/png, \d+ bytes\)\]/.exec(text);
		expect(saved).not.toBeNull();
		expect((await readFile(saved![1]!)).toString("base64")).toBe(png);
		expect(message.content.some((item) => item.type === "image")).toBe(true);
	});

	// #11015
	it("resolves the built-in read with an image's block, which image() shows, and with a text file's text", async () => {
		const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
		const files = await mkdtemp(join(tmpdir(), "nycode-codemode-read-"));
		directories.add(files);
		await writeFile(join(files, "pixel.png"), Buffer.from(png, "base64"));
		await writeFile(join(files, "note.txt"), "hello");
		const chat = codemodeChat();
		addTool(chat.setup.registry, createReadTool());
		const { text, message } = await runScript(
			`const picture = await tools.read({ path: ${JSON.stringify(join(files, "pixel.png"))} });
			text([picture.type, picture.mimeType, picture.data.length].join(" "));
			image(picture);
			text(await tools.read({ path: ${JSON.stringify(join(files, "note.txt"))} }));`,
			chat,
		);
		expect(message.isError).toBe(false);
		expect(text).toContain(`image image/png ${png.length}`);
		expect(text).toMatch(/\[Image saved to \S+ \(image\/png, \d+ bytes\)\]/);
		expect(text).toContain("hello");
		expect(message.content.some((item) => item.type === "image")).toBe(true);
	});

	it("calls a deferred tool the model is not offered, and finds it in ALL_TOOLS", async () => {
		const chat = codemodeChat();
		addTool(
			chat.setup.registry,
			defineTool({
				name: "later",
				description: "A deferred tool",
				parameters: obj({}),
				deferred: true,
				execute: async () => ({ output: [{ type: "text", text: "later ran" }] }),
			}),
		);
		const { text } = await runScript(
			`return [await tools.later({}), ALL_TOOLS.some((tool) => tool.name === "later")];`,
			chat,
		);
		expect(text).toContain('["later ran",true]');
	});

	it("reports a failed script with its error and the calls already made", async () => {
		const { text, message } = await runScript(`await tools.echo({ text: "a" }); throw new Error("boom");`);
		expect(message.isError).toBe(true);
		expect(text).toMatch(/^Script failed\n/);
		expect(text).toContain("Error: boom");
		expect(text).toContain("Tool calls made before the failure (they are not undone): echo (ok)");
	});

	it("finds tools with searchTools(), describeTool(), and describeNamespace(), and lists them in ALL_TOOLS", async () => {
		const chat = codemodeChat();
		// The namespace is the extension's: its tools belong to it whatever their names.
		chat.setup.registry.install(
			defineExtension({
				name: "mcp:github",
				namespace: {
					name: "github",
					description: "GitHub MCP server",
					instructions: "Pass the repository as owner/name.",
				},
				tools: [tool("list_issues", async () => ({ output: [] }))],
			}),
		);
		// A namespace without tools yet (a server waiting for sign-in) is described too.
		chat.setup.registry.install(
			defineExtension({ name: "mcp:linear", namespace: { name: "linear", description: "Linear: sign in first." } }),
		);
		const { text } = await runScript(
			`const found = await searchTools("issues");
			const byInstructions = await searchTools("repository owner");
			const inNamespace = await searchTools("echo", { namespace: "github" });
			return {
				found: found.map((tool) => tool.name),
				byInstructions: byInstructions.map((tool) => tool.name),
				inNamespace,
				described: (await describeTool("echo")).includes("echo(args:"),
				missing: (await describeTool("nope")) ?? null,
				namespace: await describeNamespace("github"),
				empty: await describeNamespace("linear"),
				all: ALL_TOOLS.map((tool) => tool.name).includes("list_issues"),
			};`,
			chat,
		);
		expect(JSON.parse(text.replace(/^Script completed\nWall time [\d.]+ seconds\nOutput:\n/, ""))).toEqual({
			found: ["list_issues"],
			byInstructions: ["list_issues"],
			inNamespace: [],
			described: true,
			missing: null,
			namespace: {
				name: "github",
				description: "GitHub MCP server",
				instructions: "Pass the repository as owner/name.",
				tools: ["list_issues"],
			},
			empty: { name: "linear", description: "Linear: sign in first.", tools: [] },
			all: true,
		});
	});
});

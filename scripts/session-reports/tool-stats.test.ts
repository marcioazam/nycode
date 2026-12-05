import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = resolve(fileURLToPath(new URL("./tool-stats.ts", import.meta.url)));

test("escapes script-closing and HTML-active sequences in embedded session JSON and report header", () => {
	const dir = mkdtempSync(join(tmpdir(), "nycode-tool-stats-"));
	try {
		const sessionsDir = join(dir, "sessions-<b>dir</b>");
		mkdirSync(sessionsDir, { recursive: true });
		const outputFile = join(dir, "report.html");
		const xssToolName = "</script><script>alert(1)</script><!--\u2028\u2029";
		const xssCommand = "echo </script><img src=x onerror=alert(2)>";

		const sessionJsonl = [
			JSON.stringify({
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "toolCall", id: "call-1", name: xssToolName, arguments: {} },
						{ type: "toolCall", id: "call-2", name: "bash", arguments: { command: xssCommand } },
					],
				},
			}),
			JSON.stringify({
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: xssToolName,
					content: [{ type: "text", text: "ok" }],
				},
			}),
		].join("\n");

		writeFileSync(join(sessionsDir, "session.jsonl"), `${sessionJsonl}\n`, "utf8");
		const run = spawnSync(process.execPath, [SCRIPT_PATH, "--sessions-dir", sessionsDir, "--output", outputFile], {
			encoding: "utf8",
			// Empty PATH prevents openBrowser() from invoking xdg-open/open during the test.
			env: { PATH: "", HOME: dir, TMPDIR: dir },
		});
		assert.equal(run.status, 0, `tool-stats failed: ${run.stderr}`);

		const html = readFileSync(outputFile, "utf8");
		assert.equal(html.includes("<code>sessions-<b>dir</b></code>"), false);
		assert.equal(html.includes("&lt;b&gt;dir&lt;/b&gt;"), true);

		const scriptMatch = html.match(/<script>\s*const data=([\s\S]*?);\s*\n/);
		assert.ok(scriptMatch, "expected inline data assignment inside script element");

		const serializedData = scriptMatch[1]!;
		assert.equal(serializedData.includes("</script>"), false, "embedded JSON must not contain raw </script>");
		assert.equal(serializedData.includes("<"), false, "embedded JSON must escape '<'");
		assert.equal(serializedData.includes("<!--"), false, "embedded JSON must not contain raw HTML comments");
		assert.equal(serializedData.includes("\u2028"), false, "embedded JSON must escape U+2028");
		assert.equal(serializedData.includes("\u2029"), false, "embedded JSON must escape U+2029");

		// Verify the escaped literal still parses back to the exact original values.
		const parsed = JSON.parse(serializedData) as {
			tools: Array<{ name: string }>;
			bashCommands: Array<{ name: string }>;
		};
		assert.ok(parsed.tools.some((t) => t.name === xssToolName));
		assert.ok(parsed.bashCommands.some((c) => c.name.includes("</script>")));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

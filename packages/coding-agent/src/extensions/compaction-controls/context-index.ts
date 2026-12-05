// experimental.contextIndex wiring: large tool output is indexed and replaced by excerpts with a handle, a
// context_search tool searches the index, and after a compaction the session journal is given back once. The logic
// is in core/context-index/; nothing here runs while the flag is off.
import { Type } from "typebox";
import { SessionJournal } from "../../core/context-index/journal.ts";
import { postReplace } from "../../core/context-index/replace.ts";
import { ContextIndex } from "../../core/context-index/store.ts";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";

const EDIT_TOOLS = new Set(["edit", "write", "edit_lines", "lsp_rename"]);

export function registerContextIndex(nycode: ExtensionAPI): void {
	let on = false;
	let registered = false;
	let intent = "";
	let stateDue = false;
	const index = new ContextIndex();
	let journal = new SessionJournal();

	nycode.on("session_start", () => {
		on = experimentalEnabled(nycode.getSettings(), process.env, "contextIndex");
		index.close();
		journal = new SessionJournal();
		if (!on || registered) return;
		registered = true;
		nycode.registerTool({
			name: "context_search",
			label: "Context search",
			description:
				"Search the large tool outputs indexed in this session (their results showed a ctx-N handle). Returns the best matching chunks.",
			parameters: Type.Object({
				query: Type.String({ description: "Words to look for" }),
				handle: Type.Optional(Type.String({ description: "Only this indexed output, e.g. ctx-3" })),
			}),
			exposure: "deferred",
			async execute(_id, params) {
				const hits = index.search(params.query, { ...(params.handle ? { handle: params.handle } : {}), limit: 6 });
				const text = hits.length
					? hits.map((h) => `--- ${h.handle} (${h.source}) chunk ${h.chunk} ---\n${h.text}`).join("\n")
					: "No indexed output matches.";
				return { content: [{ type: "text" as const, text }], details: {} };
			},
		});
	});

	nycode.on("input", (event) => {
		if (on && event.source !== "extension") {
			intent = event.text;
			journal.recordPrompt(event.text);
		}
		return undefined;
	});

	nycode.on("tool_result", (event) => {
		if (!on) return undefined;
		const input = (event.input ?? {}) as Record<string, unknown>;
		if (event.isError)
			journal.recordError(event.toolName, event.content.map((c) => ("text" in c ? c.text : "")).join(" "));
		else journal.recordSuccess(event.toolName);
		if (!event.isError && EDIT_TOOLS.has(event.toolName) && typeof input.path === "string")
			journal.recordEdit(input.path);
		try {
			const decision = postReplace(index, { ...event, input }, intent);
			return decision.kind === "replaced"
				? { content: [{ type: "text" as const, text: decision.text }] }
				: undefined;
		} catch {
			// no node:sqlite in this runtime: the output stays as it was
			return undefined;
		}
	});

	nycode.on("session_compact", () => {
		stateDue = on;
	});

	nycode.on("before_agent_start", () => {
		if (!stateDue) return undefined;
		stateDue = false;
		const state = journal.snapshot();
		return state ? { message: { customType: "context-mode-state", content: state, display: false } } : undefined;
	});

	nycode.on("session_shutdown", () => index.close());
}

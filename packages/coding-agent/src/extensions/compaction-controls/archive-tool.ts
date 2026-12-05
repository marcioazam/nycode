// experimental.layeredCompaction wiring: the deferred compaction_archive tool over the session's compaction archive
// (core/compaction/layered/archive.ts). It searches the archived messages or writes one block to a file for `read`;
// nothing goes back into the conversation, so the cached prompt prefix is untouched.
import { tmpdir } from "node:os";
import path from "node:path";
import { Type } from "typebox";
import { archivePath, materializeBlock, readArchive, searchArchive } from "../../core/compaction/layered/archive.ts";
import type { ExtensionAPI } from "../../core/extensions/types.ts";

/** Registers compaction_archive (call once, when the flag is on). */
export function registerArchiveTool(nycode: ExtensionAPI): void {
	nycode.registerTool({
		name: "compaction_archive",
		label: "Compaction archive",
		description:
			"Search the full text of messages earlier compactions summarized (query), or write one archived block to a file to read (block). Use it for exact errors, diffs or output a summary left out.",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Words that must all appear in the message" })),
			block: Type.Optional(Type.String({ description: "Block id from a search result, to write it to a file" })),
		}),
		exposure: "deferred",
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
			const sessionFile = ctx.sessionManager.getSessionFile();
			if (!sessionFile) return reply("This session is not saved, so it has no compaction archive.");
			const records = readArchive(archivePath(sessionFile));
			if (records.length === 0) return reply("No compaction has been archived in this session yet.");
			if (params.block) {
				const record = records.find((r) => r.foldId === params.block);
				if (!record)
					return reply(`No archived block ${params.block}. Blocks: ${records.map((r) => r.foldId).join(", ")}`);
				const file = materializeBlock(
					record,
					path.join(tmpdir(), `nycode-archive-${ctx.sessionManager.getSessionId()}`),
				);
				return reply(
					`Block ${record.foldId} (${record.messages.length} messages) written to ${file}; read it with read.`,
				);
			}
			const hits = searchArchive(records, params.query ?? "");
			if (hits.length === 0)
				return reply(
					`No archived message matches. Blocks: ${records.map((r) => `${r.foldId} (${r.messages.length})`).join(", ")}`,
				);
			return reply(hits.map((h) => `${h.foldId}#${h.index} [${h.role}] ${h.snippet}`).join("\n"));
		},
	});
}

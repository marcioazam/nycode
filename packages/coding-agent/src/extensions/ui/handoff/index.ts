/**
 * `/handoff [objetivo]`: distills the current session branch into a 5-section structured brief,
 * scans it for secrets/invisible Unicode/prompt-injection, opens `ctx.ui.editor` for mandatory
 * human review, and starts a clean new session seeded with the approved brief.
 *
 * Class A: slash command only (0 tokens/turn in normal loop, 0 tools in schema, 0 new npm deps).
 */

import type { Api, Context, Model } from "@nycode/ai";
import { serializeConversation } from "../../../core/compaction/summary/summarization-input.ts";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../core/extensions/types.ts";
import { scanMemoryContent } from "../../../core/memory/content-scanner.ts";
import { convertToLlm } from "../../../core/session/messages.ts";
import { type SessionEntry, sessionEntryToContextMessages } from "../../../core/session/session-manager.ts";
import {
	SAFE_GIT_READONLY_FLAGS,
	SAFE_INTERNAL_GIT_CONFIG_ARGS,
	safeGitEnv,
	scrubRepoLocalGitEnv,
} from "../../../git/hardened-git.ts";
import { BorderedLoader } from "../../../modes/interactive/components/widgets/bordered-loader.ts";
import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";

export const MAX_HANDOFF_TRANSCRIPT_CHARS = 120_000;

export const HANDOFF_SYSTEM_PROMPT = `You prepare a clean session handoff brief for a developer starting a fresh coding session.
Produce concise, factual Markdown with EXACTLY these 5 headings:

## Objetivo
[What the user wants to accomplish next, incorporating any explicit handoff goal]

## Estado Atual
[What is already done, what is in progress, and current workspace/test state]

## Decisões e Restrições
[Key architectural decisions, constraints, and non-negotiable rules established so far]

## Arquivos Chave
[Exact file paths and relevant line numbers/symbols]

## Próximos Passos
[Ordered, concrete next actions for the new session]

Hard rules:
- Never fabricate file paths, test results, or decisions not present in the transcript.
- Never include secrets, API keys, passwords, tokens, private keys, cookies, or raw .env values.
- Keep the brief concise and directly actionable as the opening prompt of a fresh session.`;

export interface GitHandoffSnapshot {
	readonly branch: string;
	readonly head: string;
	readonly dirtyCount: number;
}

export type HandoffScanOutcome =
	| { readonly kind: "ok" }
	| { readonly kind: "blocked"; readonly reason: string; readonly ruleId: string };

export type HandoffCommandOutcome =
	| { readonly kind: "completed"; readonly brief: string }
	| { readonly kind: "cancelled" }
	| { readonly kind: "blocked"; readonly reason: string; readonly ruleId: string }
	| { readonly kind: "aborted" }
	| { readonly kind: "skipped"; readonly reason: string };

type HandoffGeneration =
	| { readonly kind: "ok"; readonly text: string }
	| { readonly kind: "aborted" }
	| { readonly kind: "error"; readonly message: string };

export type HandoffCompleteFn = (
	model: Model<Api>,
	context: Context,
	options: { cacheRetention: "none"; signal?: AbortSignal },
) => Promise<string>;

export interface HandoffRunOptions {
	readonly completeFn?: HandoffCompleteFn;
}

/** Serialize the active session branch into a bounded conversation transcript for handoff synthesis. */
export function serializeBranchForHandoff(
	entries: readonly SessionEntry[],
	maxChars = MAX_HANDOFF_TRANSCRIPT_CHARS,
): string {
	const messages = entries.flatMap((entry) => sessionEntryToContextMessages(entry));
	if (messages.length === 0) return "";
	const serialized = serializeConversation(convertToLlm(messages)).trim();
	if (serialized.length <= maxChars) return serialized;
	return `[... truncated earlier transcript ...]\n\n${serialized.slice(serialized.length - maxChars)}`;
}

/** Probe read-only Git state with hooks, fsmonitor, diff drivers and optional locks disabled. `undefined` outside a repo. */
export async function probeGitHandoffState(
	exec: ExtensionAPI["exec"],
	cwd: string,
): Promise<GitHandoffSnapshot | undefined> {
	try {
		const opts = { cwd, timeout: 10_000, env: safeGitEnv(scrubRepoLocalGitEnv(process.env)) };
		const gitSafeProbeArgs = (args: string[]) => [
			...SAFE_INTERNAL_GIT_CONFIG_ARGS,
			...SAFE_GIT_READONLY_FLAGS,
			...args,
		];
		const inside = await exec("git", gitSafeProbeArgs(["rev-parse", "--is-inside-work-tree"]), opts);
		if (inside.code !== 0 || inside.stdout.trim() !== "true") return undefined;

		const [branchRes, headRes, statusRes] = await Promise.all([
			exec("git", gitSafeProbeArgs(["rev-parse", "--abbrev-ref", "HEAD"]), opts),
			exec("git", gitSafeProbeArgs(["rev-parse", "--short", "HEAD"]), opts),
			exec("git", gitSafeProbeArgs(["status", "--short"]), opts),
		]);

		const branch = branchRes.code === 0 ? sanitizarTextoPlano(branchRes.stdout.trim()) || "HEAD" : "HEAD";
		const head = headRes.code === 0 ? sanitizarTextoPlano(headRes.stdout.trim()) || "(sem commit)" : "(sem commit)";
		const dirtyCount =
			statusRes.code === 0
				? statusRes.stdout
						.split("\n")
						.map((line) => line.trim())
						.filter(Boolean).length
				: 0;

		return { branch, head, dirtyCount };
	} catch {
		return undefined;
	}
}

/** Deterministically scan a handoff draft for invisible Unicode, secrets, and prompt-injection patterns. */
export function scanHandoffDraft(draft: string): HandoffScanOutcome {
	const result = scanMemoryContent(draft);
	switch (result.kind) {
		case "ok":
			return { kind: "ok" };
		case "blocked-invisible-unicode":
			return {
				kind: "blocked",
				reason: `Unicode invisível detectado (${result.codePoint})`,
				ruleId: "handoff.invisible-unicode",
			};
		case "blocked-secret":
			return { kind: "blocked", reason: `possível segredo detectado (${result.ruleId})`, ruleId: result.ruleId };
		case "blocked-injection":
			return {
				kind: "blocked",
				reason: `padrão de injeção/exfiltração detectado (${result.ruleId})`,
				ruleId: result.ruleId,
			};
	}
}

/** Append read-only provenance metadata (Git snapshot and source session path) to the generated brief. */
export function buildHandoffBrief(params: {
	readonly draft: string;
	readonly git?: GitHandoffSnapshot | undefined;
	readonly sourceSessionFile?: string | undefined;
}): string {
	const provenance: string[] = [];
	if (params.git) {
		const dirtyLabel =
			params.git.dirtyCount > 0 ? `${params.git.dirtyCount} arquivo(s) alterado(s)` : "working tree limpo";
		provenance.push(`- Git: branch \`${params.git.branch}\` @ \`${params.git.head}\` (${dirtyLabel})`);
	}
	if (params.sourceSessionFile) {
		provenance.push(`- Sessão de origem (somente leitura): \`${sanitizarTextoPlano(params.sourceSessionFile)}\``);
	}
	const body = params.draft.trim();
	if (provenance.length === 0) return body;
	return `${body}\n\n---\n### Referência de Origem\n${provenance.join("\n")}`;
}

async function defaultCompleteHandoff(
	ctx: ExtensionCommandContext,
	model: Model<Api>,
	context: Context,
	signal: AbortSignal | undefined,
): Promise<string> {
	let text = "";
	const stream = ctx.modelRegistry.streamSimple(model, context, {
		cacheRetention: "none",
		...(signal ? { signal } : {}),
	});
	for await (const event of stream) {
		if (signal?.aborted) {
			throw new Error("Handoff aborted");
		}
		if (event.type === "text_delta") {
			text += event.delta;
		} else if (event.type === "done" && !text.trim()) {
			text = event.message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
		} else if (event.type === "error") {
			if (event.reason === "aborted" || signal?.aborted) {
				throw new Error("Handoff aborted");
			}
			throw new Error(event.error.errorMessage ?? "erro ao gerar resumo de handoff");
		}
	}
	return text.trim();
}

/** Execute the `/handoff [objetivo]` workflow end-to-end. */
export async function runHandoffCommand(
	nycode: ExtensionAPI,
	args: string,
	ctx: ExtensionCommandContext,
	options: HandoffRunOptions = {},
): Promise<HandoffCommandOutcome> {
	if (!ctx.hasUI) {
		ctx.ui.notify("/handoff requer modo interativo (UI ativa).", "warning");
		return { kind: "skipped", reason: "no-ui" };
	}
	if (!ctx.isIdle()) {
		ctx.ui.notify("Aguarde o turno atual terminar antes de executar /handoff.", "warning");
		return { kind: "skipped", reason: "busy" };
	}

	const branchEntries = ctx.sessionManager.getBranch();
	const transcript = serializeBranchForHandoff(branchEntries);
	if (!transcript) {
		ctx.ui.notify("Sessão atual não tem histórico para transferir.", "warning");
		return { kind: "skipped", reason: "empty-branch" };
	}

	const model = ctx.model;
	if (!model) {
		ctx.ui.notify("Nenhum modelo selecionado para gerar o brief de /handoff.", "warning");
		return { kind: "skipped", reason: "no-model" };
	}
	if (!ctx.modelRegistry.hasConfiguredAuth(model)) {
		ctx.ui.notify(`Sem autenticação configurada para ${model.provider}/${model.id}.`, "warning");
		return { kind: "skipped", reason: "no-auth" };
	}

	const goal = args.trim();
	const git = await probeGitHandoffState(nycode.exec.bind(nycode), ctx.cwd);

	const userParts = [`<session_transcript>\n${transcript}\n</session_transcript>`];
	if (git) {
		userParts.push(`Workspace Git: branch=${git.branch} head=${git.head} dirtyFiles=${git.dirtyCount}`);
	}
	if (goal) {
		userParts.push(`Objetivo explícito para a próxima sessão: ${goal}`);
	}
	userParts.push("Gere o brief de handoff com as 5 seções obrigatórias.");

	const context: Context = {
		systemPrompt: HANDOFF_SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [{ type: "text", text: userParts.join("\n\n") }],
				timestamp: Date.now(),
			},
		],
	};

	// The command only runs while idle, so ctx.signal does not exist yet: Escape on the loader is the cancel path.
	const generation = await ctx.ui.custom<HandoffGeneration>((tui, theme, _keybindings, done) => {
		const loader = new BorderedLoader(tui, theme, "Gerando brief de /handoff...");
		loader.onAbort = () => done({ kind: "aborted" });
		const signal = loader.signal;
		const draft = options.completeFn
			? options.completeFn(model, context, { cacheRetention: "none", signal })
			: defaultCompleteHandoff(ctx, model, context, signal);
		draft.then(
			(text) => done(signal.aborted ? { kind: "aborted" } : { kind: "ok", text }),
			(error: unknown) =>
				done(
					signal.aborted || (error instanceof Error && error.message === "Handoff aborted")
						? { kind: "aborted" }
						: { kind: "error", message: error instanceof Error ? error.message : String(error) },
				),
		);
		return loader;
	});
	if (generation.kind === "aborted") {
		ctx.ui.notify("Handoff cancelado.", "info");
		return { kind: "aborted" };
	}
	if (generation.kind === "error") {
		ctx.ui.notify(`/handoff falhou: ${sanitizarTextoPlano(generation.message)}`, "error");
		return { kind: "skipped", reason: "completion-error" };
	}
	const generatedDraft = generation.text;

	if (!generatedDraft.trim()) {
		ctx.ui.notify("/handoff não recebeu texto do modelo.", "error");
		return { kind: "skipped", reason: "empty-draft" };
	}

	const initialScan = scanHandoffDraft(generatedDraft);
	if (initialScan.kind === "blocked") {
		ctx.ui.notify(`/handoff bloqueado por segurança: ${initialScan.reason}.`, "error");
		return { kind: "blocked", reason: initialScan.reason, ruleId: initialScan.ruleId };
	}

	const sourceSessionFile = ctx.sessionManager.getSessionFile();
	const preparedBrief = buildHandoffBrief({
		draft: generatedDraft,
		...(git ? { git } : {}),
		...(sourceSessionFile ? { sourceSessionFile } : {}),
	});

	const reviewed = await ctx.ui.editor(
		"Revisar brief de /handoff (salve para iniciar nova sessão limpa; cancele para abortar)",
		preparedBrief,
	);
	if (reviewed === undefined || !reviewed.trim()) {
		ctx.ui.notify("Handoff cancelado.", "info");
		return { kind: "cancelled" };
	}

	const reviewedScan = scanHandoffDraft(reviewed);
	if (reviewedScan.kind === "blocked") {
		ctx.ui.notify(`/handoff bloqueado após revisão: ${reviewedScan.reason}.`, "error");
		return { kind: "blocked", reason: reviewedScan.reason, ruleId: reviewedScan.ruleId };
	}

	const approvedBrief = reviewed.trim();
	const parentSession = ctx.sessionManager.getSessionFile();
	const sessionOutcome = await ctx.newSession({
		...(parentSession ? { parentSession } : {}),
		withSession: async (nextCtx) => {
			await nextCtx.sendUserMessage(approvedBrief);
		},
	});
	if (sessionOutcome.cancelled) {
		ctx.ui.notify("Criação da nova sessão cancelada.", "info");
		return { kind: "cancelled" };
	}

	return { kind: "completed", brief: approvedBrief };
}

export default function handoffExtension(nycode: ExtensionAPI): void {
	nycode.registerCommand("handoff", {
		description: "Resume o estado atual e transfere para uma sessão nova limpa",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			await runHandoffCommand(nycode, args, ctx);
		},
	});
}

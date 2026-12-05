// The /btw side thread without UI: what each question sends to the model (the session as context, or nothing for a
// tangent), the thread kept per branch as hidden session entries, and the text handed back to the main agent. No
// request here has tools: a side question reads, it never changes the workspace.
import type { AgentMessage } from "@nycode/agent-core";
import type { Api, Context, ModelsApiStreamOptions } from "@nycode/ai";
import { buildWarmEphemeralRequest, hasWarmSessionPrefix } from "../agent-session/turn/ephemeral-turn.ts";

/** `contextual`: the main conversation is the context; `tangent`: a fresh thread that knows nothing of it. */
export type BtwMode = "contextual-readonly" | "tangent-readonly";

/** One answered question of the thread. */
export interface BtwThreadEntry {
	readonly mode: BtwMode;
	readonly question: string;
	readonly answer: string;
	readonly timestamp: number;
}

/** What the thread hands to the main agent. */
export type BtwHandoffAction =
	| { readonly kind: "inject"; readonly transcript: string }
	| { readonly kind: "summarize"; readonly summary: string };

/** Hidden session entries (never sent to the model) that keep the thread on its branch. */
export const BTW_ENTRY = "btw-thread-entry";
export const BTW_RESET = "btw-thread-reset";

// ponytail: teto de ~200k caracteres (≈50k tokens) de contexto; mantém só o fim da conversa. Sem contagem real de tokens.
export const MAX_CONTEXT_CHARS = 200_000;
const MAX_TOOL_RESULT_CHARS = 500;

const SYSTEM =
	"Você responde uma pergunta lateral sobre a conversa abaixo. Responda de forma breve e direta. Você não pode usar ferramentas nem alterar nada.";
const SYSTEM_TANGENT =
	"Você responde perguntas laterais de um desenvolvedor, sem contexto de outra conversa. Responda de forma breve e direta. Você não pode usar ferramentas nem alterar nada.";
const SUMMARY =
	"Resuma esta conversa lateral em poucos tópicos objetivos para o agente principal: conclusões, decisões e próximos passos. Sem preâmbulo.";

interface Msg {
	role?: string;
	content?: unknown;
}

const textOf = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((c: unknown) => {
			if (typeof c !== "object" || c === null) return "";
			const block = c as { type?: unknown; text?: unknown; name?: unknown };
			if (block.type === "text") return typeof block.text === "string" ? block.text : "";
			if (block.type === "toolCall") return `[ferramenta ${typeof block.name === "string" ? block.name : ""}]`;
			return "";
		})
		.filter(Boolean)
		.join("\n");
};

/** Transcrição em texto das mensagens (usuário, assistente, resultados de ferramenta truncados). */
export function transcript(messages: Msg[]): string[] {
	const parts: string[] = [];
	for (const m of messages) {
		const text = textOf(m.content).trim();
		if (!text) continue;
		if (m.role === "user") parts.push(`Usuário: ${text}`);
		else if (m.role === "assistant") parts.push(`Assistente: ${text}`);
		else if (m.role === "toolResult") parts.push(`Resultado de ferramenta: ${text.slice(0, MAX_TOOL_RESULT_CHARS)}`);
	}
	return parts;
}

/** Mantém as partes mais recentes que cabem no orçamento. */
export function trimContext(parts: string[], budget = MAX_CONTEXT_CHARS): string[] {
	let used = 0;
	let start = parts.length;
	while (start > 0) {
		const part = parts[start - 1];
		if (part === undefined || used + part.length > budget) break;
		used += part.length;
		start -= 1;
	}
	return parts.slice(start);
}

/** The earlier questions and answers of the thread, as text for a prompt. */
function threadText(thread: readonly BtwThreadEntry[]): string {
	return thread.map((e) => `Pergunta lateral: ${e.question}\nResposta: ${e.answer}`).join("\n\n");
}

export function buildPrompt(parts: string[], question: string, thread: readonly BtwThreadEntry[] = []): string {
	const earlier = thread.length > 0 ? `\n\n<lateral>\n${threadText(thread)}\n</lateral>` : "";
	return `<conversa>\n${trimContext(parts).join("\n\n")}\n</conversa>${earlier}\n\nPergunta lateral (responda brevemente, sem ferramentas): ${question}`;
}

export function buildWarmBtwPrompt(question: string, thread: readonly BtwThreadEntry[] = []): string {
	const earlier = thread.length > 0 ? `\n\n${threadText(thread)}` : "";
	return `<btw>\n${SYSTEM}${earlier}\n\nPergunta lateral: ${question}\n</btw>`;
}

/** A request ready for `modelRegistry.stream`. */
export interface BtwRequest {
	readonly context: Context;
	readonly options: ModelsApiStreamOptions<Api>;
}

/**
 * The request for `question`. Contextual: the session's warm prefix when it has one (the provider cache already holds
 * it), else the session as a trimmed transcript. Tangent: only the thread's own earlier turns.
 */
export function btwRequest(
	mode: BtwMode,
	sessionMessages: readonly Msg[],
	thread: readonly BtwThreadEntry[],
	question: string,
	signal: AbortSignal,
	sessionId?: string,
): BtwRequest {
	const own = thread.filter((e) => e.mode === mode);
	if (mode === "tangent-readonly") {
		const text = own.length > 0 ? `${threadText(own)}\n\nPergunta lateral: ${question}` : question;
		return {
			context: { systemPrompt: SYSTEM_TANGENT, messages: [userMessage(text)] },
			options: { signal, cacheRetention: "none" },
		};
	}
	if (hasWarmSessionPrefix(sessionMessages)) {
		return buildWarmEphemeralRequest({
			sessionMessages: sessionMessages as AgentMessage[],
			promptText: buildWarmBtwPrompt(question, own),
			signal,
			...(sessionId ? { sessionId } : {}),
		});
	}
	return {
		context: {
			systemPrompt: SYSTEM,
			messages: [userMessage(buildPrompt(transcript([...sessionMessages]), question, own))],
		},
		options: { signal, cacheRetention: "none" },
	};
}

/** The request that condenses the thread for the main agent: no tools, no thinking. */
export function summaryRequest(thread: readonly BtwThreadEntry[], signal: AbortSignal): BtwRequest {
	return {
		context: { systemPrompt: SUMMARY, messages: [userMessage(threadText(thread))] },
		options: { signal, cacheRetention: "none" },
	};
}

/** The thread as text the main agent receives with /btw:inject. */
export function injectText(thread: readonly BtwThreadEntry[]): string {
	return `Conversa lateral (/btw) para considerar:\n\n${threadText(thread)}`;
}

/** The thread recorded on a branch: entries in order, cut at the last reset. */
export function restoreThread(
	entries: readonly { type?: string; customType?: string; data?: unknown }[],
): BtwThreadEntry[] {
	let thread: BtwThreadEntry[] = [];
	for (const entry of entries) {
		if (entry.type !== "custom") continue;
		if (entry.customType === BTW_RESET) thread = [];
		else if (entry.customType === BTW_ENTRY && isThreadEntry(entry.data)) thread.push(entry.data);
	}
	return thread;
}

/** A recorded entry as read back from the session file (a trust boundary: it is disk). */
function isThreadEntry(data: unknown): data is BtwThreadEntry {
	if (typeof data !== "object" || data === null) return false;
	const e = data as Record<string, unknown>;
	return (
		(e.mode === "contextual-readonly" || e.mode === "tangent-readonly") &&
		typeof e.question === "string" &&
		typeof e.answer === "string" &&
		typeof e.timestamp === "number"
	);
}

const userMessage = (text: string) => ({
	role: "user" as const,
	content: [{ type: "text" as const, text }],
	timestamp: Date.now(),
});

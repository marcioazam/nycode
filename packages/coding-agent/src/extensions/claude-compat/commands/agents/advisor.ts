/**
 * /advisor [provider/modelo|off]: ferramenta `advisor` (o modelo consulta OUTRO modelo configurado) ativa só enquanto há modelo definido.
 * A chamada passa pelo pipeline normal de tools (tool_call, plan mode). O advisor recebe só a pergunta que o modelo principal escrever;
 * pergunta acima do limite é recusada (nunca truncada). Custo: `usage` da resposta vai no ToolResult, inclusive em falha do provedor.
 */
import type { AssistantMessage } from "@nycode/ai";
import { Type } from "typebox";
import type { ExtensionCommandContext, ExtensionToolContext } from "../../../../core/extensions/types.ts";
import type { SessionEntry } from "../../../../core/session/session-manager.ts";

export const TOOL = "advisor";
export const ENTRY = "claude-advisor";
export const MAX_CHARS = 20_000;
export const DEADLINE_MS = 120_000;

export type ModelSpec = { provider: string; id: string };
export type Reply = Pick<AssistantMessage, "content" | "usage" | "stopReason" | "errorMessage">;
export type AdvisorRegistry = Pick<ExtensionToolContext["modelRegistry"], "find" | "complete">;
type Registry = AdvisorRegistry;
export type Consult = (spec: ModelSpec, question: string, signal: AbortSignal, registry: Registry) => Promise<Reply>;

/** Transporte real: modelRegistry do Nycode (usa a autenticação já configurada; testes injetam um stub). */
export const defaultConsult: Consult = async (spec, question, signal, registry) => {
	const model = registry.find(spec.provider, spec.id);
	if (!model) throw new Error(`modelo ${spec.provider}/${spec.id} indisponível`);
	return registry.complete(
		model,
		{
			systemPrompt:
				"Você é um consultor sênior. Responda de forma objetiva à pergunta do colega, sem executar ações.",
			messages: [{ role: "user", content: [{ type: "text", text: question }], timestamp: Date.now() }],
		},
		{ signal },
	);
};

export const parseSpec = (raw: string): ModelSpec | undefined => {
	const m = /^([\w.-]+)\/([\w./:@-]+)$/.exec(raw.trim());
	return m && m[1] !== undefined && m[2] !== undefined ? { provider: m[1], id: m[2] } : undefined;
};

const PARAMS = Type.Object(
	{ question: Type.String({ description: "Pergunta com o contexto necessário" }) },
	{ additionalProperties: false },
);

export interface AdvisorResult {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
	isError?: boolean;
	usage?: Reply["usage"];
}

const fail = (text: string, usage?: Reply["usage"]): AdvisorResult => ({
	content: [{ type: "text", text }],
	details: {},
	isError: true,
	...(usage ? { usage } : {}),
});

/** Executa uma consulta: valida, aplica prazo (+ cancelamento do chamador) e preserva o uso consumido em qualquer desfecho. */
export async function runAdvisor(
	spec: ModelSpec | undefined,
	question: string,
	caller: AbortSignal | undefined,
	registry: Registry,
	consult: Consult,
	deadlineMs = DEADLINE_MS,
): Promise<AdvisorResult> {
	if (!spec) return fail("Nenhum advisor configurado (/advisor provider/modelo).");
	if (!question.trim()) return fail("Pergunta vazia.");
	if (question.length > MAX_CHARS)
		return fail(
			`Pergunta com ${question.length} caracteres excede o limite de ${MAX_CHARS}; resuma e tente de novo (nada foi enviado).`,
		);
	const deadline = AbortSignal.timeout(deadlineMs);
	const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
	let reply: Reply;
	try {
		reply = await consult(spec, question, signal, registry);
	} catch (e) {
		if (caller?.aborted) return fail("advisor cancelado pelo usuário.");
		if (deadline.aborted) return fail(`advisor excedeu o prazo de ${deadlineMs / 1000}s.`);
		return fail(`advisor falhou: ${e instanceof Error ? e.message : String(e)}`);
	}
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		const why = caller?.aborted
			? "cancelado pelo usuário"
			: deadline.aborted
				? `excedeu o prazo de ${deadlineMs / 1000}s`
				: (reply.errorMessage ?? `parou com ${reply.stopReason}`);
		return fail(`advisor falhou: ${why}`, reply.usage);
	}
	const text = reply.content
		.filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
		.map((p) => p.text)
		.join("\n");
	if (!text.trim()) return fail("advisor devolveu resposta vazia.", reply.usage);
	return {
		content: [{ type: "text" as const, text }],
		details: { model: `${spec.provider}/${spec.id}`, stopReason: reply.stopReason },
		usage: reply.usage,
	};
}

export interface AdvisorCommandContext {
	ui: Pick<ExtensionCommandContext["ui"], "notify">;
	modelRegistry: { getAvailable(): readonly { provider: string; id: string }[] };
}
export interface AdvisorSessionContext {
	sessionManager: { getEntries(): readonly SessionEntry[] };
}
export interface AdvisorToolContext {
	modelRegistry: AdvisorRegistry;
}
export interface AdvisorToolDefinition {
	name: string;
	label: string;
	description: string;
	parameters: typeof PARAMS;
	defaultActive: boolean;
	execute(
		toolCallId: string,
		params: { question: string },
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: AdvisorToolContext,
	): Promise<AdvisorResult>;
}
export interface AdvisorRegisterAPI {
	getActiveTools(): string[];
	setActiveTools(names: string[]): void;
	registerTool(tool: AdvisorToolDefinition): void;
	on(event: "session_start", handler: (event: unknown, ctx: AdvisorSessionContext) => Promise<void> | void): void;
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: AdvisorCommandContext) => Promise<void> },
	): void;
	appendEntry(customType: string, data?: unknown): void;
}
type Ctx = AdvisorCommandContext;

export function registerAdvisor(
	nycode: AdvisorRegisterAPI,
	consult: Consult = defaultConsult,
	deadlineMs = DEADLINE_MS,
): void {
	let spec: ModelSpec | undefined;
	const sync = () => {
		const active = nycode.getActiveTools().filter((t) => t !== TOOL);
		nycode.setActiveTools(spec ? [...active, TOOL] : active);
	};
	const tool: AdvisorToolDefinition = {
		name: TOOL,
		label: "Advisor",
		description:
			"Consulta o modelo consultor configurado pelo usuário (/advisor) para uma segunda opinião. Inclua no texto todo o contexto necessário (limite de 20000 caracteres).",
		parameters: PARAMS,
		defaultActive: false,
		execute: async (_id, params, signal, _update, ctx) => {
			// Tool arguments cross an external schema boundary; guard missing/non-string question defensively.
			const q: unknown = params && typeof params === "object" ? Reflect.get(params, "question") : undefined;
			return runAdvisor(
				spec,
				typeof q === "string" ? q : String(q ?? ""),
				signal,
				ctx.modelRegistry,
				consult,
				deadlineMs,
			);
		},
	};
	nycode.registerTool(tool);
	nycode.on("session_start", async (_e, ctx) => {
		spec = undefined;
		for (const e of ctx.sessionManager.getEntries()) {
			if (e.type === "custom" && e.customType === ENTRY) {
				const model: unknown = e.data && typeof e.data === "object" ? Reflect.get(e.data, "model") : undefined;
				spec = typeof model === "string" ? parseSpec(model) : undefined;
			}
		}
		sync();
	});
	nycode.registerCommand("advisor", {
		description: "Configura o modelo consultor: <provider/modelo> | off | (status)",
		handler: async (args, ctx: Ctx) => {
			const a = args.trim();
			if (!a)
				return ctx.ui.notify(
					spec ? `Advisor: ${spec.provider}/${spec.id}` : "Advisor desligado. Uso: /advisor provider/modelo | off",
					"info",
				);
			if (a === "off") {
				spec = undefined;
				nycode.appendEntry(ENTRY, { model: null });
				sync();
				return ctx.ui.notify("Advisor desligado.", "info");
			}
			const s = parseSpec(a);
			if (!s)
				return ctx.ui.notify("Formato: /advisor provider/modelo (ex.: anthropic/claude-opus-4-5) ou off.", "error");
			if (!ctx.modelRegistry.getAvailable().some((m) => m.provider === s.provider && m.id === s.id))
				return ctx.ui.notify(`Modelo ${a} não está disponível (sem autenticação ou desconhecido).`, "error");
			spec = s;
			nycode.appendEntry(ENTRY, { model: a });
			sync();
			ctx.ui.notify(`Advisor: ${a}. A ferramenta advisor está ativa.`, "info");
		},
	});
}

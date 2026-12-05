// Observe-only view of what reaches the provider, for `/context injections`: the prompt sections the session declares
// and, for the last request, the tools and messages sent and what other extensions changed in the payload after this
// one saw it. Only names and sizes are kept, never content, so no prompt text, image data or signature stays in memory.
// Measuring costs a pass over the payload, so it starts only once the user asks (`arm`) and stops at session end.
import type { AgentMessage } from "@nycode/agent-core";

/** A change another `before_provider_request` handler made after the capture, or a payload this view cannot read. */
export type PayloadDiffItem =
	| { readonly kind: "payload-tool-change"; readonly toolName: string; readonly deltaTokens: number }
	| { readonly kind: "payload-message-change"; readonly index: number; readonly deltaTokens: number }
	| { readonly kind: "payload-unsupported-api"; readonly api: string };

/** The last request, as sizes. */
export interface RequestSnapshot {
	readonly id: number;
	readonly capturedAt: number;
	readonly api: string;
	readonly modelId: string;
	readonly tools: number;
	readonly toolTokens: number;
	readonly messages: number;
	readonly messageTokens: number;
	readonly payloadDiffs: readonly PayloadDiffItem[];
}

/** Sizes of one payload: characters per tool name and per message. */
interface Shape {
	tools: Map<string, number>;
	messages: number[];
}

type Json = Record<string, unknown>;
const toTokens = (chars: number): number => Math.ceil(chars / 4);
const size = (value: unknown): number => JSON.stringify(value)?.length ?? 0;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The tools and messages of a payload of a known API, or undefined (a payload is wire data: checked, not trusted). */
export function payloadShape(api: string, payload: unknown): Shape | undefined {
	if (typeof payload !== "object" || payload === null) return undefined;
	const p = payload as Json;
	const toolName = (tool: unknown): string | undefined => {
		const t = (typeof tool === "object" && tool !== null ? tool : {}) as Json;
		const fn = t.function as Json | undefined;
		const name = api === "openai-completions" ? fn?.name : t.name;
		return typeof name === "string" ? name : undefined;
	};
	const messages =
		api === "openai-responses"
			? p.input
			: api === "anthropic-messages" || api === "openai-completions"
				? p.messages
				: undefined;
	if (messages === undefined) return undefined;
	const tools = new Map<string, number>();
	for (const tool of list(p.tools)) {
		const name = toolName(tool);
		if (name !== undefined) tools.set(name, size(tool));
	}
	return { tools, messages: list(messages).map(size) };
}

/** What changed between two shapes of the same payload. */
export function diffShapes(before: Shape, after: Shape): PayloadDiffItem[] {
	const diffs: PayloadDiffItem[] = [];
	for (const name of new Set([...before.tools.keys(), ...after.tools.keys()])) {
		const delta = toTokens(after.tools.get(name) ?? 0) - toTokens(before.tools.get(name) ?? 0);
		if (before.tools.get(name) !== after.tools.get(name))
			diffs.push({ kind: "payload-tool-change", toolName: name, deltaTokens: delta });
	}
	const count = Math.max(before.messages.length, after.messages.length);
	for (let index = 0; index < count; index++) {
		const was = before.messages[index] ?? 0;
		const now = after.messages[index] ?? 0;
		if (was !== now)
			diffs.push({ kind: "payload-message-change", index, deltaTokens: toTokens(now) - toTokens(was) });
	}
	return diffs;
}

/** The last captured request, measured only while armed. */
export class SnapshotStore {
	private armed = false;
	private seq = 0;
	private last: RequestSnapshot | undefined;

	/** Starts measuring the requests that follow. */
	arm(): void {
		this.armed = true;
	}

	get isArmed(): boolean {
		return this.armed;
	}

	get latest(): RequestSnapshot | undefined {
		return this.last;
	}

	/**
	 * Measures `payload` now and again once every other handler of this request ran (`defer`, `setImmediate` in
	 * production), keeping the difference. Never changes the payload.
	 */
	capture(api: string, modelId: string, payload: unknown, defer: (fn: () => void) => void = setImmediate): void {
		if (!this.armed) return;
		const id = ++this.seq;
		const base = { id, capturedAt: Date.now(), api, modelId };
		const before = payloadShape(api, payload);
		if (before === undefined) {
			this.last = {
				...base,
				tools: 0,
				toolTokens: 0,
				messages: 0,
				messageTokens: 0,
				payloadDiffs: [{ kind: "payload-unsupported-api", api }],
			};
			return;
		}
		const sum = (values: Iterable<number>) => toTokens([...values].reduce((a, b) => a + b, 0));
		const snapshot = (diffs: PayloadDiffItem[]): RequestSnapshot => ({
			...base,
			tools: before.tools.size,
			toolTokens: sum(before.tools.values()),
			messages: before.messages.length,
			messageTokens: sum(before.messages),
			payloadDiffs: diffs,
		});
		this.last = snapshot([]);
		defer(() => {
			// a later request already replaced this snapshot, or the session ended
			if (this.last?.id !== id) return;
			const after = payloadShape(api, payload);
			if (after) this.last = snapshot(diffShapes(before, after));
		});
	}

	/** Drops everything at session end. */
	clear(): void {
		this.armed = false;
		this.last = undefined;
	}
}

/** The prompt sections the session declares now (later system messages replace or remove earlier ones), as tokens. */
export function promptSections(messages: readonly AgentMessage[]): Array<{ name: string; tokens: number }> {
	const sections = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "system" || !message.sections) continue;
		for (const [name, text] of Object.entries(message.sections)) {
			if (text === null) sections.delete(name);
			else sections.set(name, text);
		}
	}
	return [...sections].map(([name, text]) => ({ name, tokens: toTokens(text.length) }));
}

/** The `/context injections` report. */
export function formatInjections(
	sections: ReadonlyArray<{ name: string; tokens: number }>,
	store: SnapshotStore,
): string {
	const fmt = (n: number) => n.toLocaleString("en-US");
	const lines = ["Context injections", "  Prompt sections:"];
	if (sections.length === 0) lines.push("    (none)");
	for (const s of sections) lines.push(`    ${s.name}: ${fmt(s.tokens)} tokens`);
	const last = store.latest;
	if (!last) {
		lines.push("  Last request: none captured yet; the next request will be measured.");
		return lines.join("\n");
	}
	lines.push(
		`  Last request (#${last.id}, ${last.api}, ${last.modelId}): ${last.tools} tools (${fmt(last.toolTokens)} tokens), ${last.messages} messages (${fmt(last.messageTokens)} tokens)`,
	);
	if (last.payloadDiffs.length === 0) lines.push("  Changed after capture: nothing");
	for (const d of last.payloadDiffs) {
		if (d.kind === "payload-unsupported-api") lines.push(`  Payload of ${d.api}: not readable by this view`);
		else if (d.kind === "payload-tool-change")
			lines.push(`  Changed after capture: tool ${d.toolName} (${signed(d.deltaTokens)} tokens)`);
		else lines.push(`  Changed after capture: message #${d.index} (${signed(d.deltaTokens)} tokens)`);
	}
	return lines.join("\n");
}

const signed = (n: number): string => (n >= 0 ? `+${n}` : String(n));

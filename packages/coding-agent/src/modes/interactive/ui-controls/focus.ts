// Visual-only filter of the chat for /focus: the last prompt, a one-line summary of what happened after it, and the
// chosen reply. Nothing here changes real children, messages or context; it only reads components structurally.

const DIM = ["\x1b[2m", "\x1b[22m"] as const;
// Real format of the background subagent notice: customType and "Background subagent run <id> (<agent>) <state> after <n> turns."
const BG_TYPE = "subagent-background";
const BG_STATE = /Background subagent run \S+ \([^)]*\) (\w+) after \d+ turns/;
const SUBAGENT_TOOLS = new Set(["subagent", "Agent", "Task"]);

/** A chat child seen structurally: the components come from several classes and extensions. */
export interface ChatChild {
	render(width: number): readonly string[];
}

export type ChildKind = "assistant" | "tool" | "bash" | "bg-notice" | "custom" | "user" | "other";

/** Reads a field the foreign component class may or may not have (private fields included). */
const field = (c: ChatChild, name: string): unknown => Reflect.get(c, name);
const asRecord = (v: unknown): Record<string, unknown> =>
	typeof v === "object" && v !== null ? Object.fromEntries(Object.entries(v)) : {};

function noticeText(c: ChatChild): string {
	const content = asRecord(field(c, "message")).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: unknown) => {
			const text = asRecord(part).text;
			return typeof text === "string" ? text : "";
		})
		.join("\n");
}

/** Classifies a chat child by the shape of its fields (feature detection on foreign component classes). */
export function classify(c: ChatChild): ChildKind {
	if ("lastMessage" in c && "hasToolCalls" in c) return "assistant";
	if (typeof field(c, "toolName") === "string" && typeof field(c, "toolCallId") === "string") return "tool";
	if (typeof field(c, "command") === "string" && typeof field(c, "setComplete") === "function") return "bash";
	if ("customRenderer" in c && "message" in c)
		return asRecord(field(c, "message")).customType === BG_TYPE ? "bg-notice" : "custom";
	if (typeof field(c, "text") === "string" && "markdownTransformers" in c) return "user";
	return "other";
}

function diffStats(diff: unknown): [number, number] {
	if (typeof diff !== "string") return [0, 0];
	let add = 0;
	let del = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) add++;
		else if (line.startsWith("-") && !line.startsWith("---")) del++;
	}
	return [add, del];
}

function subagentCount(c: ChatChild): number {
	const args = asRecord(field(c, "args"));
	if (Array.isArray(args.tasks)) return args.tasks.length;
	if (Array.isArray(args.chain)) return args.chain.length;
	return 1;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One-line summary counted from the real components after the last prompt. */
export function summarize(children: readonly ChatChild[]): string {
	let tools = 0;
	let add = 0;
	let del = 0;
	let subs = 0;
	let bg = 0;
	let errs = 0;
	let hidden = 0;
	for (const c of children) {
		const kind = classify(c);
		if (kind === "bash") tools++;
		else if (kind === "bg-notice") {
			if (BG_STATE.exec(noticeText(c))?.[1] === "completed") bg++;
			else errs++; // failed, cancelled or unknown format: never "completed"
		} else if (kind === "custom") hidden++;
		else if (kind === "tool") {
			tools++;
			const result = asRecord(field(c, "result"));
			const toolName = field(c, "toolName");
			if (result.isError) errs++;
			if (toolName === "edit") {
				const [a, d] = diffStats(asRecord(result.details).diff);
				add += a;
				del += d;
			}
			if (typeof toolName === "string" && SUBAGENT_TOOLS.has(toolName)) subs += subagentCount(c);
		}
	}
	const parts: string[] = [];
	if (tools) parts.push(plural(tools, "ferramenta", "ferramentas"));
	if (add || del) parts.push(`edições +${add} −${del}`);
	if (subs) parts.push(plural(subs, "subagente", "subagentes"));
	if (bg)
		parts.push(
			`${plural(bg, "notificação", "notificações")} em segundo plano ${bg === 1 ? "concluída" : "concluídas"}`,
		);
	if (errs) parts.push(plural(errs, "erro", "erros"));
	if (hidden) parts.push(plural(hidden, "mensagem de extensão oculta", "mensagens de extensão ocultas"));
	return parts.length ? `⏺ ${parts.join(" · ")}` : "";
}

// Shape of the tui Spacer: numeric `lines` plus `setLines`; spacing only, no content.
const isLayoutSpacer = (c: ChatChild) =>
	typeof field(c, "lines") === "number" && typeof field(c, "setLines") === "function";

/** Focus lines; without a user prompt it returns null (native render). */
export function focusLines(children: readonly ChatChild[], width: number): string[] | null {
	const last = children.findLastIndex((c) => classify(c) === "user");
	const lastChild = children[last]; // -1 when there is no prompt: undefined
	if (!lastChild) return null;
	const after = children.slice(last + 1);
	const assistant = after.findLast((c) => classify(c) === "assistant");
	const summary = summarize(after);
	const out = [...lastChild.render(width)];
	if (summary) out.push("", `${DIM[0]}${summary.slice(0, Math.max(1, width))}${DIM[1]}`);
	// Fail-safe: showError/showWarning of the core (Spacer + ThemedText) are "other"; whatever is opaque and not a
	// layout Spacer of the last turn stays visible, in order, next to the chosen reply. Nothing is rendered to classify.
	for (const c of after) {
		if (c === assistant || (classify(c) === "other" && !isLayoutSpacer(c))) out.push("", ...c.render(width));
	}
	return out;
}

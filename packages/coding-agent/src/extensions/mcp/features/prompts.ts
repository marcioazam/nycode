import { type GetPromptResult, mcpNamespace, type Prompt } from "@nycode/mcp";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../core/extensions/types.ts";
import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";
import { errorMessage } from "../../_shared/util/values.ts";

const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/[\t\n]+/g, " ");

export function promptCommandNames(server: string, promptName: string): [string, string] {
	const safePrompt = promptName.replace(/\s+/g, "-");
	return [`${server}:${safePrompt}`, `${mcpNamespace(server)}__${safePrompt}`];
}

function tokenizePromptArgs(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let inToken = false;
	let quote: '"' | "'" | undefined;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === undefined) break;
		if (quote !== undefined) {
			if (ch === "\\" && i + 1 < input.length) {
				const next = input[i + 1];
				if (next === quote || next === "\\") {
					current += next;
					i++;
					continue;
				}
			}
			if (ch === quote) {
				quote = undefined;
				continue;
			}
			current += ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (inToken) {
				tokens.push(current);
				current = "";
				inToken = false;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			inToken = true;
			continue;
		}
		current += ch;
		inToken = true;
	}
	if (inToken) tokens.push(current);
	return tokens;
}

/**
 * Parse slash-command arguments into prompt arguments.
 * Supports `key=value` / `key="value with spaces"` pairs as well as positional tokens
 * mapped to `prompt.arguments` order.
 */
export function parsePromptCommandArgs(rawArgs: string, prompt: Prompt): Record<string, string> {
	const trimmed = rawArgs.trim();
	if (!trimmed) return {};
	const tokens = tokenizePromptArgs(trimmed);

	const result: Record<string, string> = {};
	const positional: string[] = [];
	for (const token of tokens) {
		const eq = token.indexOf("=");
		if (eq > 0 && /^[a-zA-Z0-9_-]+$/.test(token.slice(0, eq))) {
			result[token.slice(0, eq)] = token.slice(eq + 1);
		} else {
			positional.push(token);
		}
	}

	const argDefs = prompt.arguments ?? [];
	let posIndex = 0;
	for (const def of argDefs) {
		const nextValue = positional[posIndex];
		if (nextValue === undefined) break;
		if (!Object.hasOwn(result, def.name)) {
			result[def.name] = nextValue;
			posIndex++;
		}
	}
	return result;
}

export function formatPromptMessages(result: GetPromptResult): string {
	const parts: string[] = [];
	for (const msg of result.messages) {
		const block = msg.content;
		if (block.type === "text") {
			parts.push(block.text);
		} else if (block.type === "resource" && "text" in block.resource) {
			parts.push(block.resource.text);
		} else if (block.type === "resource_link") {
			parts.push(`[resource: ${block.uri}]`);
		}
	}
	return parts.join("\n\n").trim();
}

export type PromptFetcher = (name: string, args: Record<string, string>) => Promise<GetPromptResult>;

interface ActivePromptEntry {
	server: string;
	prompt: Prompt;
	fetch: PromptFetcher;
}

/**
 * Dynamically exposes MCP Prompts as slash commands `/<server>:<prompt>` and
 * `/mcp__<server>__<prompt>` with argument completions and `prompts/list_changed` refresh.
 */
export class McpPromptRegistry {
	private readonly serverCommands = new Map<string, Set<string>>();
	private readonly activeByCommand = new Map<string, ActivePromptEntry>();
	private readonly registeredOnce = new Set<string>();

	sync(serverName: string, prompts: readonly Prompt[], fetchPrompt: PromptFetcher, nycode: ExtensionAPI): string[] {
		const previous = this.serverCommands.get(serverName) ?? new Set<string>();
		const next = new Set<string>();

		for (const prompt of prompts) {
			const names = promptCommandNames(serverName, prompt.name);
			for (const cmdName of names) {
				next.add(cmdName);
				this.activeByCommand.set(cmdName, { server: serverName, prompt, fetch: fetchPrompt });
				if (!this.registeredOnce.has(cmdName)) {
					this.registeredOnce.add(cmdName);
					nycode.registerCommand(cmdName, {
						description: safeLine(prompt.description?.trim() || `MCP prompt ${serverName}/${prompt.name}`),
						getArgumentCompletions: (prefix: string) => {
							const entry = this.activeByCommand.get(cmdName);
							const argDefs = entry?.prompt.arguments ?? [];
							if (argDefs.length === 0) return null;
							const lastToken = prefix.split(/\s+/).at(-1) ?? "";
							const items = argDefs
								.filter((arg) => !prefix.includes(`${arg.name}=`) && arg.name.startsWith(lastToken))
								.map((arg) => ({
									value: `${arg.name}=`,
									label: arg.required ? `${arg.name}*` : arg.name,
									...(arg.description !== undefined ? { description: safeLine(arg.description) } : {}),
								}));
							return items.length > 0 ? items : null;
						},
						handler: async (args: string, ctx: ExtensionCommandContext) => {
							const entry = this.activeByCommand.get(cmdName);
							if (!entry) {
								ctx.ui.notify(`MCP prompt "/${safeLine(cmdName)}" is no longer available.`, "warning");
								return;
							}
							const parsedArgs = parsePromptCommandArgs(args, entry.prompt);
							const missing = (entry.prompt.arguments ?? [])
								.filter((arg) => arg.required && !parsedArgs[arg.name])
								.map((arg) => safeLine(arg.name));
							if (missing.length > 0) {
								ctx.ui.notify(
									`Missing required arguments for /${safeLine(cmdName)}: ${missing.join(", ")}`,
									"error",
								);
								return;
							}
							try {
								const result = await entry.fetch(entry.prompt.name, parsedArgs);
								const text = formatPromptMessages(result);
								if (!text) {
									ctx.ui.notify(`MCP prompt "/${safeLine(cmdName)}" returned no text.`, "info");
									return;
								}
								nycode.sendUserMessage(text);
							} catch (err) {
								ctx.ui.notify(
									`MCP prompt "/${safeLine(cmdName)}" failed: ${safeLine(errorMessage(err))}`,
									"error",
								);
							}
						},
					});
				}
			}
		}

		for (const stale of previous) {
			if (!next.has(stale)) {
				this.activeByCommand.delete(stale);
				this.tryUnregister(nycode, stale);
			}
		}
		this.serverCommands.set(serverName, next);
		return [...next];
	}

	clearServer(serverName: string, nycode: ExtensionAPI): void {
		const previous = this.serverCommands.get(serverName);
		if (!previous) return;
		for (const cmdName of previous) {
			this.activeByCommand.delete(cmdName);
			this.tryUnregister(nycode, cmdName);
		}
		this.serverCommands.delete(serverName);
	}

	private tryUnregister(nycode: ExtensionAPI, name: string): void {
		nycode.unregisterCommand(name);
		this.registeredOnce.delete(name);
	}
}

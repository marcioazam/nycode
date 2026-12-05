// The extension model: system prompt sections and their input, hook and wrap registrations, extensions, and the
// registry that publishes them with its snapshots and reader.

import type { Context } from "@nycode/chord/context";
import type { ExecutionEnv } from "../../env/index.ts";
import type { DocumentReader } from "../../session-types.ts";
import type { ConversationId } from "../../types.ts";
import type { Agent } from "../settings.ts";
import type { AnyTask, ToolRegistration } from "../types.ts";

/** Input to system prompt section rendering for one request preparation. */
export type PromptInput<Tool extends ToolRegistration = ToolRegistration> = {
	readonly conversationId: ConversationId;
	/** The request's resolution; `agent.tools` are the tools offered in this request. */
	readonly agent: Agent<Tool>;
	/** Built by `HarnessOptions.env` for this preparation; `undefined` without an environment. */
	readonly env: ExecutionEnv | undefined;
	/** Sections already in effect after replaying the active transcript. */
	readonly shown: Readonly<Record<string, string>>;
	/** Committed document reads. */
	readonly read: DocumentReader;
};

/** One system prompt section; the agent's sections render in order before each request. */
export type PromptSection<Tool extends ToolRegistration = ToolRegistration> = {
	readonly key: string;
	render(input: PromptInput<Tool>, context: Context): string | undefined | Promise<string | undefined>;
	/** Default true: wrap the text as `<key>\n...\n</key>`. */
	readonly tag?: boolean;
};

/** Built by `hook()`; matches tasks by name. */
export type HookRegistration = { readonly task: string; readonly handlers: object };

/** Built by `wrapTool()` and `wrapSection()`; targets a tool name or a section key. Wrappers are pure. */
export type Wrap<Tool extends ToolRegistration = ToolRegistration> =
	| { readonly kind: "tool"; readonly tool: string; wrap(tool: Tool): Tool }
	| { readonly kind: "section"; readonly section: string; wrap(section: PromptSection<Tool>): PromptSection<Tool> };

/** Named bundle of code; installed in a registry and selected by conversations by name. */
/**
 * A named group of tools for code mode: the extension that brings the tools declares it. `description` is one line,
 * shown in the `codemode` prompt section; `instructions` is the longer how-to, returned only by `describeNamespace()`;
 * `searchTools()` searches both.
 */
export type ToolNamespace = { readonly name: string; readonly description: string; readonly instructions?: string };

export interface Extension<Tool extends ToolRegistration = ToolRegistration> {
	readonly name: string;
	/**
	 * The code-mode namespace of this extension's tools (a tool named by several extensions belongs to the first). The
	 * `codemode` section lists it while the extension is selected, also before it has any tools.
	 */
	readonly namespace?: ToolNamespace;
	readonly tools?: readonly Tool[];
	readonly sections?: readonly PromptSection<Tool>[];
	readonly hooks?: readonly HookRegistration[];
	/** Apply where this extension is selected, in order. */
	readonly wraps?: readonly Wrap<Tool>[];
	/** Resolved by name for every task, whichever conversations select this extension. */
	readonly tasks?: readonly AnyTask[];
}

/** Immutable view of one published registry state. */
export interface RegistrySnapshot<Tool extends ToolRegistration = ToolRegistration> {
	installed(): readonly Extension<Tool>[];
	extension(name: string): Extension<Tool> | undefined;
	/** Every installed tool with its extension, in install order. Names may repeat across extensions. */
	tools(): readonly { readonly extension: Extension<Tool>; readonly tool: Tool }[];
	sections(): readonly { readonly extension: Extension<Tool>; readonly section: PromptSection<Tool> }[];
	/** Built-in and installed task definitions. */
	tasks(): readonly AnyTask[];
	task(name: string): AnyTask | undefined;
}

/** Read side of a registry consumed by a Harness. */
export interface RegistryReader<Tool extends ToolRegistration = ToolRegistration> {
	/** Immutable view of the whole current registry. */
	snapshot(): RegistrySnapshot<Tool>;
	/** Called synchronously after every publication; wakes the scheduler to reconsider blocked tasks. */
	subscribe(listener: () => void): () => void;
}

/** Application-owned registry of extensions. */
export interface Registry<Tool extends ToolRegistration = ToolRegistration> extends RegistryReader<Tool> {
	/** Install `extension`, or replace the installed extension with its name in place. Publishes at once. */
	install(extension: Extension<Tool>): void;
	/** Remove the installed extension with `extension.name`, whichever object it is. A later install appends. */
	uninstall(extension: Extension): void;
}

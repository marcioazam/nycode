// Schemas of the Nycode settings blocks (docs/migration/nycode-core/02-arquitetura-alvo.md section 5).
// The keys only exist, validate and are read here; the extensions that consume them arrive in later phases.
import { type Static, Type } from "typebox";
import { ExperimentalSettingsSchema, flag } from "./schema/experimental-settings-schema.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";

const PermissionsSettingsSchema = Type.Object({
	bypass: Type.Optional(
		Type.Boolean({
			description:
				"Auto-approve the permission prompts of the permission engine; deny rules still apply. Global setting only. NYCODE_BYPASS_PERMISSIONS and --bypass/--safe take precedence.",
			default: SETTINGS_DEFAULTS.permissions.bypass,
		}),
	),
	engine: Type.Optional(
		Type.Literal("native", {
			description:
				'Who decides the permission of each tool call: "native" (the TypeScript engine; the only one). Any other value, the removed "script" included, denies every tool call. Global setting only.',
			default: SETTINGS_DEFAULTS.permissions.engine,
		}),
	),
	disableBypassPermissionsMode: Type.Optional(
		Type.Literal("disable", {
			description: "Disable bypass permissions mode across CLI, settings, and interactive toggles.",
		}),
	),
	disableAutoMode: Type.Optional(
		Type.Literal("disable", {
			description: "Disable opt-in auto permission mode across CLI, settings, and interactive toggles.",
		}),
	),
	defaultMode: Type.Optional(
		Type.Union(
			[
				Type.Literal("default"),
				Type.Literal("acceptEdits"),
				Type.Literal("plan"),
				Type.Literal("dontAsk"),
				Type.Literal("bypassPermissions"),
				Type.Literal("auto"),
			],
			{ description: "Default permission mode for the session." },
		),
	),
	allow: Type.Optional(
		Type.Array(Type.String(), {
			description: "Declarative allow rules (e.g. Bash(git status), Read(src/**), mcp__docs__*).",
		}),
	),
	ask: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Declarative ask rules overriding default allow and prompting interactively (or denying in dontAsk).",
		}),
	),
	deny: Type.Optional(
		Type.Array(Type.String(), {
			description: "Declarative deny rules (always take precedence over ask, allow, and bypass).",
		}),
	),
	additionalDirectories: Type.Optional(
		Type.Array(Type.String(), {
			description: "Additional directories allowed for reads and edits alongside the workspace root.",
		}),
	),
	blockWritesOutsideWorkingDirectories: Type.Optional(
		Type.Boolean({
			description: "Hard-deny writes outside working directories and additionalDirectories (immune to bypass).",
		}),
	),
	workingDirectoriesExclude: Type.Optional(
		Type.Array(Type.String(), {
			description: "Gitignore-style path globs excluded from working directory write scope.",
		}),
	),
});

const HarnessSettingsSchema = Type.Object({
	effortSandwich: Type.Optional(
		Type.Object({
			enabled: flag(
				"High thinking on the first turns of a top-level headless run. NYCODE_EFFORT_SANDWICH takes precedence.",
				SETTINGS_DEFAULTS.harness.effortSandwich.enabled,
			),
			turns: Type.Optional(
				Type.Integer({
					minimum: 1,
					description: "Turns that use high thinking. NYCODE_EFFORT_SANDWICH_TURNS takes precedence.",
					default: SETTINGS_DEFAULTS.harness.effortSandwich.turns,
				}),
			),
		}),
	),
	headless: Type.Optional(
		Type.Object({
			lean: flag("Lean prompt and tools in top-level headless runs. NYCODE_HEADLESS_LEAN takes precedence.", true),
			trim: flag("Trim docs and tool schemas in headless runs. NYCODE_HEADLESS_TRIM takes precedence.", true),
			tools: Type.Optional(
				Type.Union([Type.Literal("lean"), Type.Literal("all")], {
					description: '"all" keeps subagent, memory, lsp and todo tools. NYCODE_HEADLESS_TOOLS takes precedence.',
					default: SETTINGS_DEFAULTS.harness.headless.tools,
				}),
			),
			floor: flag("Add the headless instruction floor. NYCODE_HEADLESS_FLOOR takes precedence.", true),
			ponytail: Type.Optional(
				Type.Union([Type.Literal("off"), Type.Literal("compact"), Type.Literal("lite"), Type.Literal("full")], {
					description:
						'Ponytail terseness level in top-level headless runs ("off", "compact", "lite", "full"); unset keeps the ponytail default level. PONYTAIL_HEADLESS_MODE takes precedence.',
					default: SETTINGS_DEFAULTS.harness.headless.ponytail,
				}),
			),
		}),
	),
	prefixCache1h: Type.Optional(
		Type.Union([Type.Boolean(), Type.Literal("auto")], {
			description:
				'One-hour prompt-prefix cache TTL. "auto" enables it in interactive sessions only. NYCODE_PREFIX_CACHE_1H takes precedence.',
			default: SETTINGS_DEFAULTS.harness.prefixCache1h,
		}),
	),
	autoResume: flag("Resume a turn cut short by a transient failure. NYCODE_AUTO_RESUME takes precedence.", true),
	completionGate: flag(
		"Block a final answer while the task has unfinished steps. NYCODE_COMPLETION_GATE takes precedence.",
		true,
	),
	instructionFiles: Type.Optional(
		Type.Union(
			[
				Type.Literal("claude-md-or-agents-md"),
				Type.Literal("claude-md-and-agents-md"),
				Type.Literal("claude-md"),
				Type.Literal("managed-only"),
			],
			{
				description:
					'Which instruction files (CLAUDE.md / AGENTS.md) to load ("claude-md-or-agents-md", "claude-md-and-agents-md", "claude-md", or "managed-only"). NYCODE_INSTRUCTION_FILES takes precedence.',
				default: SETTINGS_DEFAULTS.harness.instructionFiles,
			},
		),
	),
});

const SubagentSettingsSchema = Type.Object({
	respawn: flag("Respawn a crashed foreground subagent. NYCODE_SUBAGENT_RESPAWN takes precedence.", true),
});

const timeoutMs = (description: string) => Type.Optional(Type.Integer({ minimum: 1, description }));

const ToolsSettingsSchema = Type.Object({
	timeouts: Type.Optional(
		Type.Object({
			bash: timeoutMs(
				"Default bash timeout in ms when a call sets none (1000..1800000). BASH_DEFAULT_TIMEOUT_MS takes precedence.",
			),
			web_fetch: timeoutMs("Per-hop timeout of web_fetch and web_search in ms (1000..120000)."),
			mcp_call: timeoutMs("MCP request timeout in ms for servers without their own `timeout` (1000..3600000)."),
			extension_tool_call: timeoutMs("Time limit of an extension tool_call guard in ms (50..600000)."),
		}),
	),
	bash: Type.Optional(
		Type.Object({
			backgroundOnTimeout: flag(
				"Keep a command that hits its timeout running in the background. NYCODE_BASH_TIMEOUT_BG takes precedence.",
				false,
			),
		}),
	),
	edit: Type.Optional(
		Type.Object({
			requireReadBeforeEdit: Type.Optional(
				Type.Union([Type.Literal("strict"), Type.Literal("mtime-only"), Type.Literal("off")], {
					description:
						'Require reading a file before editing and guard against external modifications ("strict", "mtime-only", or "off"). NYCODE_EDIT_REQUIRE_READ takes precedence.',
					default: SETTINGS_DEFAULTS.tools.edit.requireReadBeforeEdit,
				}),
			),
		}),
	),
});

const TodoSettingsSchema = Type.Object({
	staleReminder: flag("Remind the model of a stale todo list. NYCODE_TODO_SYNC takes precedence.", true),
	sync: flag(
		"Todo sync: end-of-turn check, items for background work, 30-call reminder. NYCODE_TODO_SYNC_V2 takes precedence.",
		false,
	),
	mode: Type.Optional(
		Type.Union([Type.Literal("auto"), Type.Literal("always"), Type.Literal("off")], {
			description: 'Todo tool exposure mode ("auto", "always", or "off"). NYCODE_TODO_MODE takes precedence.',
			default: SETTINGS_DEFAULTS.todo.mode,
		}),
	),
});

/** A phase's model (`provider/id`) and thinking level. */
function PhaseProfileSchema(when: string) {
	return Type.Object({
		model: Type.Optional(Type.String({ description: `Model to use ${when}, as provider/id.` })),
		thinking: Type.Optional(
			Type.Union(
				["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => Type.Literal(level)),
				{ description: `Thinking level to use ${when}.` },
			),
		),
	});
}

const PlanSettingsSchema = Type.Object({
	gate: flag("Keep plan mode open until the plan is submitted. NYCODE_PLAN_GATE takes precedence.", true),
	readOnlyTools: Type.Optional(
		Type.Array(Type.String(), {
			description:
				'Tools plan mode allows besides the read-only built-ins and the MCP tools that declare readOnlyHint. Names or simple globs, for example "mcp__docs__*".',
			default: SETTINGS_DEFAULTS.plan.readOnlyTools,
		}),
	),
	profiles: Type.Optional(
		Type.Object(
			{
				planning: Type.Optional(PhaseProfileSchema("while planning")),
				executing: Type.Optional(PhaseProfileSchema("while executing an approved plan")),
			},
			{
				description:
					"Optional model and thinking level per plan phase; the pre-plan choice is restored at the end unless you changed it by hand. Unset: no change.",
			},
		),
	),
	plansDirectory: Type.Optional(
		Type.String({
			description: "Directory where plan markdown files are stored (relative to project root or absolute).",
		}),
	),
	showClearContextOnPlanAccept: flag(
		"Offer the 'Clear context & execute' action when accepting a submitted plan.",
		true,
	),
});

const BashSettingsSchema = Type.Object({
	mainGuard: Type.Optional(
		Type.Object({
			enabled: flag(
				"In the main interactive session, cap the bash timeout and refuse sleeps of 30 s or more and polling loops, so control returns to you. Subagents and print mode are not affected.",
				SETTINGS_DEFAULTS.bash.mainGuard.enabled,
			),
			timeoutSec: Type.Optional(
				Type.Integer({
					minimum: 1,
					description: "Timeout in seconds of a bash call that sets none, in the main session.",
					default: SETTINGS_DEFAULTS.bash.mainGuard.timeoutSec,
				}),
			),
			capSec: Type.Optional(
				Type.Integer({
					minimum: 1,
					description: "Longest timeout in seconds a bash call may ask for, in the main session.",
					default: SETTINGS_DEFAULTS.bash.mainGuard.capSec,
				}),
			),
		}),
	),
});

const FooterSettingsSchema = Type.Object({
	stats: flag("Show the stats line (tokens, cost and model) in the footer.", SETTINGS_DEFAULTS.footer.stats),
});

const NotifySettingsSchema = Type.Object({
	sound: flag("Play a sound when the agent finishes. NYCODE_SOUND_NOTIFY takes precedence.", true),
	desktop: flag("Send a desktop notification when the agent finishes.", SETTINGS_DEFAULTS.notify.desktop),
});

const text = (description: string) => Type.Optional(Type.String({ description }));

const McpSettingsSchema = Type.Object({
	configPath: text(
		"MCP servers file; defaults to mcp.json in the agent directory. NYCODE_MCP_CONFIG takes precedence.",
	),
});

const FallbackSettingsSchema = Type.Object({
	model: text("Fallback model pattern (`provider/id` or `id`) for overload and refusal recovery."),
	onOverload: flag(
		"Switch to the fallback model on transient overload (529/5xx) when no output was streamed.",
		SETTINGS_DEFAULTS.fallback.onOverload,
	),
	onRefusal: Type.Optional(
		Type.Union([Type.Literal("off"), Type.Literal("turn"), Type.Literal("session")], {
			description:
				'Automatic fallback scope on provider refusal ("off", "turn", or "session"). NYCODE_REFUSAL_FALLBACK=0 disables it.',
			default: SETTINGS_DEFAULTS.fallback.onRefusal,
		}),
	),
	refusalTarget: text(
		"Optional model pattern to use specifically for refusal fallbacks instead of the default fallback model.",
	),
});

const WebSearchSettingsSchema = Type.Object({
	provider: Type.Optional(
		Type.Union(
			[
				Type.Literal("tavily"),
				Type.Literal("brave"),
				Type.Literal("exa"),
				Type.Literal("searxng"),
				Type.Literal("duckduckgo"),
			],
			{ description: "Structured web search provider for web_search." },
		),
	),
	apiKeyEnv: text("Environment variable name holding the search provider API key."),
	endpoint: text("Custom endpoint URL for the configured web search provider (for example SearXNG)."),
});

const WebSettingsSchema = Type.Object({
	fetchModel: text("Optional small/fast model pattern used by web_fetch when summarizing pages with a prompt."),
	rawWhenShort: flag(
		"Return raw converted text without calling the summarization model when a fetched page is short.",
		SETTINGS_DEFAULTS.web.rawWhenShort,
	),
	search: Type.Optional(WebSearchSettingsSchema),
});

const HookCommonFields = {
	if: Type.Optional(Type.String({ description: "Optional tool-input filter expression for hook execution." })),
	timeout: Type.Optional(Type.Number({ minimum: 0 })),
	statusMessage: Type.Optional(Type.String()),
	once: Type.Optional(Type.Boolean()),
	async: Type.Optional(Type.Boolean()),
	asyncRewake: Type.Optional(Type.Boolean()),
	shell: Type.Optional(Type.Union([Type.Literal("bash"), Type.Literal("powershell")])),
};

const HookCommandSchema = Type.Union([
	Type.Object({
		type: Type.Optional(Type.Literal("command")),
		command: Type.String(),
		onFailure: Type.Optional(Type.Union([Type.Literal("continue"), Type.Literal("Context"), Type.Literal("Deny")])),
		...HookCommonFields,
	}),
	Type.Object({
		type: Type.Literal("http"),
		url: Type.String(),
		headers: Type.Optional(Type.Record(Type.String(), Type.String())),
		allowedEnvVars: Type.Optional(Type.Array(Type.String())),
		...HookCommonFields,
	}),
	Type.Object({
		type: Type.Literal("prompt"),
		prompt: Type.String(),
		model: Type.Optional(Type.String()),
		...HookCommonFields,
	}),
	Type.Object({
		type: Type.Literal("agent"),
		prompt: Type.String(),
		model: Type.Optional(Type.String()),
		...HookCommonFields,
	}),
	Type.Object({
		type: Type.Literal("mcp_tool"),
		server: Type.String(),
		tool: Type.String(),
		arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
		...HookCommonFields,
	}),
	Type.Object({
		type: Type.Literal("internal"),
		name: Type.String({ description: "A hook of the core, run in-process." }),
		options: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
		timeout: Type.Optional(Type.Number({ minimum: 0 })),
	}),
]);

const HookMatcherSchema = Type.Object({
	matcher: Type.Optional(Type.String()),
	hooks: Type.Array(HookCommandSchema),
});

const StatusLineSettingsSchema = Type.Object({
	type: Type.Literal("command"),
	command: Type.String(),
	padding: Type.Optional(Type.Number({ minimum: 0 })),
	refreshInterval: Type.Optional(Type.Number({ minimum: 1 })),
});

const SandboxCredentialRuleSchema = Type.Object({
	mode: Type.Union([Type.Literal("deny"), Type.Literal("mask")]),
	injectHosts: Type.Optional(Type.Array(Type.String())),
	extract: Type.Optional(Type.String()),
	onExtractNoMatch: Type.Optional(Type.Union([Type.Literal("deny"), Type.Literal("passthrough")])),
	decode: Type.Optional(Type.Literal("jwt")),
	maskClaims: Type.Optional(Type.Array(Type.String())),
	sigv4: Type.Optional(
		Type.Object({
			secretKeyEnv: Type.Optional(Type.String()),
			sessionTokenEnv: Type.Optional(Type.String()),
			region: Type.Optional(Type.String()),
			service: Type.Optional(Type.String()),
		}),
	),
});

// One `sandbox` object: `mode`, `writableRoots` and `allowNetwork` drive the opt-in bash wrap (os-sandbox.ts);
// the other keys drive the Claude Code-compatible runtime (core/sandbox/).
const SandboxSettingsSchema = Type.Object({
	mode: Type.Optional(
		Type.Union([Type.Literal("off"), Type.Literal("workspace-write")], {
			description:
				'OS kernel sandbox for local bash commands ("bwrap" on Linux, "sandbox-exec" on macOS). NYCODE_SANDBOX_MODE takes precedence.',
			default: SETTINGS_DEFAULTS.sandbox.mode,
		}),
	),
	writableRoots: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Additional writable directory roots when sandbox.mode is workspace-write (symbolic links are rejected).",
			default: SETTINGS_DEFAULTS.sandbox.writableRoots,
		}),
	),
	allowNetwork: flag(
		"Allow outbound network access inside the OS sandbox when mode is workspace-write. NYCODE_SANDBOX_ALLOW_NETWORK takes precedence.",
		SETTINGS_DEFAULTS.sandbox.allowNetwork,
	),
	enabled: Type.Optional(
		Type.Boolean({ description: "Enable OS-level command sandbox (bwrap on Linux, Seatbelt on macOS)." }),
	),
	autoAllowBashIfSandboxed: Type.Optional(Type.Boolean()),
	allowUnsandboxedCommands: Type.Optional(Type.Boolean()),
	excludedCommands: Type.Optional(Type.Array(Type.String())),
	failIfUnavailable: Type.Optional(Type.Boolean()),
	enableWeakerNestedSandbox: Type.Optional(Type.Boolean()),
	enableWeakerNetworkIsolation: Type.Optional(Type.Boolean()),
	bwrapPath: Type.Optional(Type.String()),
	socatPath: Type.Optional(Type.String()),
	filesystem: Type.Optional(
		Type.Object({
			disabled: Type.Optional(Type.Boolean()),
			allowWrite: Type.Optional(Type.Array(Type.String())),
			denyWrite: Type.Optional(Type.Array(Type.String())),
			denyRead: Type.Optional(Type.Array(Type.String())),
			allowRead: Type.Optional(Type.Array(Type.String())),
			allowManagedReadPathsOnly: Type.Optional(Type.Boolean()),
		}),
	),
	network: Type.Optional(
		Type.Object({
			allowedDomains: Type.Optional(Type.Array(Type.String())),
			deniedDomains: Type.Optional(Type.Array(Type.String())),
			allowManagedDomainsOnly: Type.Optional(Type.Boolean()),
			strictAllowlist: Type.Optional(Type.Boolean()),
			allowLocalBinding: Type.Optional(Type.Boolean()),
			allowUnixSockets: Type.Optional(Type.Array(Type.String())),
			allowAllUnixSockets: Type.Optional(Type.Boolean()),
			httpProxyPort: Type.Optional(Type.Integer({ minimum: 0, maximum: 65535 })),
			socksProxyPort: Type.Optional(Type.Integer({ minimum: 0, maximum: 65535 })),
		}),
	),
	tlsTerminate: Type.Optional(
		Type.Object({
			enabled: Type.Optional(Type.Boolean()),
			caCertPath: Type.Optional(Type.String()),
			caKeyPath: Type.Optional(Type.String()),
		}),
	),
	credentials: Type.Optional(
		Type.Object({
			allowPlaintextInject: Type.Optional(Type.Boolean()),
			env: Type.Optional(Type.Record(Type.String(), SandboxCredentialRuleSchema)),
			files: Type.Optional(Type.Record(Type.String(), SandboxCredentialRuleSchema)),
		}),
	),
});

const AutoModeSettingsSchema = Type.Object({
	environment: Type.Optional(
		Type.Array(Type.String(), {
			description: "Trusted hosts, services, or repo conventions passed to the opt-in auto mode classifier.",
		}),
	),
	allow: Type.Optional(
		Type.Array(Type.String(), {
			description: 'Natural-language allow rules for opt-in auto mode (supports "$defaults").',
		}),
	),
	soft_deny: Type.Optional(
		Type.Array(Type.String(), {
			description: 'Natural-language soft-deny rules for opt-in auto mode (supports "$defaults").',
		}),
	),
	hard_deny: Type.Optional(
		Type.Array(Type.String(), {
			description:
				'Natural-language or "literal:<substring>" hard-deny rules for opt-in auto mode (supports "$defaults").',
		}),
	),
	classifyAllShell: Type.Optional(
		Type.Boolean({
			description: "Classify every shell command in auto mode instead of fast-pathing read-only commands.",
		}),
	),
	model: Type.Optional(
		Type.String({
			description: "Optional model pattern used by the opt-in auto mode classifier.",
		}),
	),
});

const WorktreeSettingsSchema = Type.Object({
	baseRef: Type.Optional(
		Type.String({
			description: "Default git ref or branch to branch new worktrees from.",
		}),
	),
	sparsePaths: Type.Optional(
		Type.Array(Type.String(), {
			description: "Cone-mode git sparse-checkout paths when creating new worktrees.",
		}),
	),
	symlinkDirectories: Type.Optional(
		Type.Array(Type.String(), {
			description: "Repository-relative directories symlinked into new worktrees (e.g. node_modules).",
		}),
	),
});

const CrossSessionInboundSchema = Type.Union([Type.Literal("accept"), Type.Literal("hold"), Type.Literal("refuse")], {
	description:
		'Inbound policy for cross-session UDS messages ("accept", "hold", or "refuse"). Defaults to "hold" interactively and "refuse" in headless mode.',
});

const CrossSessionSettingsSchema = Type.Object({
	enabled: Type.Optional(
		Type.Boolean({
			description: "Opt in to local cross-session UDS messaging (list_agents and send_message).",
		}),
	),
	crossSessionInbound: Type.Optional(CrossSessionInboundSchema),
});

/** Properties added to `SettingsSchema`, one per block of section 5. */
export const NycodeSettingsProperties = {
	permissions: Type.Optional(PermissionsSettingsSchema),
	autoMode: Type.Optional(AutoModeSettingsSchema),
	worktree: Type.Optional(WorktreeSettingsSchema),
	disableWorkflows: Type.Optional(
		Type.Boolean({ description: "Disable deterministic multi-agent workflows (the workflow tool)." }),
	),
	crossSession: Type.Optional(CrossSessionSettingsSchema),
	crossSessionInbound: Type.Optional(CrossSessionInboundSchema),
	sandbox: Type.Optional(SandboxSettingsSchema),
	allowManagedPermissionRulesOnly: Type.Optional(
		Type.Boolean({ description: "When set in managed settings, ignore permission rules from lower scopes." }),
	),
	allowManagedModsOnly: Type.Optional(
		Type.Boolean({
			description:
				"When set in managed settings, allow only built-in, managed, and declarative components (strips third-party executable extensions).",
		}),
	),
	forceHotReloadPrompt: Type.Optional(
		Type.Boolean({
			description:
				"When set in managed settings, require interactive confirmation before hot-reloading modified extensions.",
		}),
	),
	strictKnownMarketplaces: Type.Optional(
		Type.Array(Type.Unknown(), {
			description: "When set in managed settings, allow plugin installation only from matching marketplaces.",
		}),
	),
	blockedMarketplaces: Type.Optional(
		Type.Array(Type.Unknown(), {
			description: "When set in managed settings, deny plugin installation from matching marketplaces.",
		}),
	),
	extensionsIsolation: Type.Optional(
		Type.Union([Type.Literal("worker"), Type.Literal("in-process"), Type.Literal("auto")], {
			description: 'Execution isolation mode for third-party extensions ("worker", "in-process", or "auto").',
		}),
	),
	harness: Type.Optional(HarnessSettingsSchema),
	subagent: Type.Optional(SubagentSettingsSchema),
	experimental: Type.Optional(ExperimentalSettingsSchema),
	tools: Type.Optional(ToolsSettingsSchema),
	todo: Type.Optional(TodoSettingsSchema),
	plan: Type.Optional(PlanSettingsSchema),
	bash: Type.Optional(BashSettingsSchema),
	footer: Type.Optional(FooterSettingsSchema),
	editorMode: Type.Optional(
		Type.Union([Type.Literal("normal"), Type.Literal("vim")], {
			description: 'Prompt editor keys: "normal" or "vim".',
			default: SETTINGS_DEFAULTS.editorMode,
		}),
	),
	notify: Type.Optional(NotifySettingsSchema),
	mcp: Type.Optional(McpSettingsSchema),
	fallback: Type.Optional(FallbackSettingsSchema),
	web: Type.Optional(WebSettingsSchema),
	hooks: Type.Optional(
		Type.Record(Type.String(), Type.Array(HookMatcherSchema), {
			description: "Command hooks by event name, read by the hooks extension.",
		}),
	),
	disableAllHooks: Type.Optional(
		Type.Boolean({ description: "Disable all user, project, and custom statusLine hooks." }),
	),
	allowManagedHooksOnly: Type.Optional(
		Type.Boolean({ description: "When set in managed settings, allow only managed hooks to execute." }),
	),
	httpHookAllowedEnvVars: Type.Optional(
		Type.Array(Type.String(), { description: "Environment variable allowlist for HTTP hook header expansion." }),
	),
	disableBypassPermissionsMode: Type.Optional(
		Type.Literal("disable", { description: "Disable bypass permissions mode globally." }),
	),
	fileCheckpointingEnabled: Type.Optional(
		Type.Boolean({ description: "Enable shadow git file checkpointing for /rewind (default: true)." }),
	),
	statusLine: Type.Optional(StatusLineSettingsSchema),
	otelHeadersHelper: Type.Optional(
		Type.String({
			description:
				"Shell command returning a JSON object of dynamic HTTP headers for OTLP telemetry export. Global/managed setting only.",
		}),
	),
	env: Type.Optional(
		Type.Record(Type.String(), Type.String(), {
			description: "Environment variables exported to hooks and the status line command.",
		}),
	),
};

export type HooksSettings = NonNullable<Static<typeof NycodeSettingsProperties.hooks>>;
export type StatusLineSettings = NonNullable<Static<typeof NycodeSettingsProperties.statusLine>>;

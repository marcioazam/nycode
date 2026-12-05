// Resolution of the Nycode settings keys (docs/migration/nycode-core/02-arquitetura-alvo.md section 5).
// Precedence: environment variable, then settings.json, then default. A malformed value in either source is skipped,
// never thrown: settings files are not schema-validated at load time.
import { join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { resolveToolTimeoutMs } from "../tools/timeouts.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";
import type { Settings } from "./settings-schema.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export type HeadlessPonytailSetting = "off" | "compact" | "lite" | "full";
export type InstructionFilesSetting =
	| "claude-md-or-agents-md"
	| "claude-md-and-agents-md"
	| "claude-md"
	| "managed-only";
export type TodoModeSetting = "auto" | "always" | "off";
export type ReadBeforeEditSetting = "strict" | "mtime-only" | "off";
export type RefusalFallbackSetting = "off" | "turn" | "session";
export type WebSearchProviderSetting = "tavily" | "brave" | "exa" | "searxng" | "duckduckgo";
/** Eval-gated features and the variable that overrides each one. */
export const EXPERIMENTAL_ENV = {
	pruneToolResults: "NYCODE_EXP_PRUNE_TOOL_RESULTS",
	freezeMemorySnapshot: "NYCODE_EXP_FREEZE_MEMORY",
	imageOffloadOnOverflow: "NYCODE_EXP_IMAGE_OFFLOAD",
	loopGuard: "NYCODE_EXP_LOOP_GUARD",
	emptyResponseRetry: "NYCODE_EXP_EMPTY_RETRY",
	sessionSearch: "NYCODE_EXP_SESSION_SEARCH",
	anchoredContextDelta: "NYCODE_EXP_CONTEXT_DELTA",
	subagentForkContext: "NYCODE_EXP_SUBAGENT_FORK",
	subagentOutputSchema: "NYCODE_EXP_SUBAGENT_SCHEMA",
	subagentV2: "NYCODE_EXP_SUBAGENT_V2",
	webV2: "NYCODE_EXP_WEB_V2",
	codemodeV2: "NYCODE_EXP_CODEMODE_V2",
	layeredCompaction: "NYCODE_EXP_LAYERED_COMPACTION",
	searchV2: "NYCODE_EXP_SEARCH_V2",
	lspV2: "NYCODE_EXP_LSP_V2",
	contextIndex: "NYCODE_EXP_CONTEXT_INDEX",
	memorySearch: "NYCODE_EXP_MEMORY_SEARCH",
	contentGuards: "NYCODE_EXP_CONTENT_GUARDS",
	// OpenCode audit (docs/audits/opencode-vs-nycode/implementacao.md), class B.
	checkpointShellChanges: "NYCODE_EXP_CHECKPOINT_SHELL",
	compactPrecompute: "NYCODE_EXP_COMPACT_PRECOMPUTE",
	goalSessionJudge: "NYCODE_EXP_GOAL_SESSION_JUDGE",
	goalStallOnRepeat: "NYCODE_EXP_GOAL_STALL",
	outputTokenContinue: "NYCODE_EXP_OUTPUT_CONTINUE",
	subagentMaxTurnsSummary: "NYCODE_EXP_MAXTURNS_SUMMARY",
	editMissHint: "NYCODE_EXP_EDIT_MISS_HINT",
	runWaitHandoff: "NYCODE_EXP_RUN_WAIT_HANDOFF",
	hideDeniedTools: "NYCODE_EXP_HIDE_DENIED_TOOLS",
	openaiLowVerbosity: "NYCODE_EXP_OPENAI_LOW_VERBOSITY",
	gptPrompt: "NYCODE_EXP_GPT_PROMPT",
	applyPatch: "NYCODE_EXP_APPLY_PATCH",
	forkNotice: "NYCODE_EXP_FORK_NOTICE",
	modelIdentity: "NYCODE_EXP_MODEL_IDENTITY",
	compactRunsCheckpoint: "NYCODE_EXP_COMPACT_RUNS",
	subagentCacheAffinity: "NYCODE_EXP_SUBAGENT_CACHE_AFFINITY",
	instructionDiff: "NYCODE_EXP_INSTRUCTION_DIFF",
} as const;
export type ExperimentalFeature = keyof typeof EXPERIMENTAL_ENV;

/** One eval-gated feature: variable, then settings.json, then the (off) default. */
export function experimentalEnabled(settings: Settings, env: Env, feature: ExperimentalFeature): boolean {
	return pick(
		BOOLEAN,
		env[EXPERIMENTAL_ENV[feature]],
		settings.experimental?.[feature],
		SETTINGS_DEFAULTS.experimental[feature],
	);
}

export interface NycodeSettings {
	/** Kept as written (text) so the permission gate can deny a value it does not know. */
	permissions: { engine: string };
	sandbox: { mode: "off" | "workspace-write"; writableRoots: string[]; allowNetwork: boolean };
	compaction: { maxContextTokens: number };
	harness: {
		effortSandwich: { enabled: boolean; turns: number };
		headless: {
			lean: boolean;
			trim: boolean;
			tools: "lean" | "all";
			floor: boolean;
			ponytail: HeadlessPonytailSetting;
		};
		/** "auto" means on in interactive sessions only. */
		prefixCache1h: boolean | "auto";
		autoResume: boolean;
		completionGate: boolean;
		instructionFiles: InstructionFilesSetting;
	};
	subagent: { respawn: boolean };
	experimental: Record<ExperimentalFeature, boolean>;
	/** `timeouts` are in ms, already clamped to the bounds of `TOOL_TIMEOUTS_MS`. */
	tools: {
		bash: { backgroundOnTimeout: boolean };
		edit: { requireReadBeforeEdit: ReadBeforeEditSetting };
		timeouts: Record<ConfigurableToolTimeout, number>;
	};
	fallback: {
		model?: string;
		onOverload: boolean;
		onRefusal: RefusalFallbackSetting;
		refusalTarget?: string;
	};
	web: {
		fetchModel?: string;
		rawWhenShort: boolean;
		search: {
			provider?: WebSearchProviderSetting;
			apiKeyEnv?: string;
			endpoint?: string;
		};
	};
	todo: { staleReminder: boolean; sync: boolean; mode: TodoModeSetting };
	plan: { gate: boolean; readOnlyTools: string[]; profiles: PhaseProfileSettings };
	bash: { mainGuard: { enabled: boolean; timeoutSec: number; capSec: number } };
	footer: { stats: boolean };
	editorMode: "normal" | "vim";
	notify: { sound: boolean; desktop: boolean };
	terminal: { uiState: string; reducedMotion: boolean; nerdFont: boolean | "auto"; asciiIcons: boolean };
	mcp: { configPath: string };
}

/** Tool timeouts `tools.timeouts` can set. */
export type ConfigurableToolTimeout = "bash" | "web_fetch" | "mcp_call" | "extension_tool_call";

/** How one key is read: from the variable text and from the settings.json value. Both return undefined when malformed. */
interface Field<T> {
	fromEnv: (raw: string) => T | undefined;
	fromSettings: (raw: unknown) => T | undefined;
}

const envBoolean = (raw: string): boolean | undefined => {
	const text = raw.trim().toLowerCase();
	if (text === "1" || text === "true" || text === "yes" || text === "on") return true;
	if (text === "0" || text === "false" || text === "no" || text === "off") return false;
	return undefined;
};
const envNumber = (raw: string): number | undefined => (/^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : undefined);

const BOOLEAN: Field<boolean> = {
	fromEnv: envBoolean,
	fromSettings: (raw) => (typeof raw === "boolean" ? raw : undefined),
};
const AUTO: Field<boolean | "auto"> = {
	fromEnv: (raw) => (raw.trim() === "auto" ? "auto" : envBoolean(raw)),
	fromSettings: (raw) => (raw === "auto" ? raw : BOOLEAN.fromSettings(raw)),
};
const TOOLS: Field<"lean" | "all"> = {
	fromEnv: (raw) => (raw === "lean" || raw === "all" ? raw : undefined),
	fromSettings: (raw) => (raw === "lean" || raw === "all" ? raw : undefined),
};
const HEADLESS_PONYTAIL: Field<HeadlessPonytailSetting> = {
	fromEnv: (raw) => {
		const v = raw.trim().toLowerCase();
		return v === "off" || v === "compact" || v === "lite" || v === "full" ? v : undefined;
	},
	fromSettings: (raw) => (raw === "off" || raw === "compact" || raw === "lite" || raw === "full" ? raw : undefined),
};
const INSTRUCTION_FILES: Field<InstructionFilesSetting> = {
	fromEnv: (raw) => {
		const v = raw.trim().toLowerCase();
		return v === "claude-md-or-agents-md" ||
			v === "claude-md-and-agents-md" ||
			v === "claude-md" ||
			v === "managed-only"
			? v
			: undefined;
	},
	fromSettings: (raw) =>
		raw === "claude-md-or-agents-md" ||
		raw === "claude-md-and-agents-md" ||
		raw === "claude-md" ||
		raw === "managed-only"
			? raw
			: undefined,
};
const TODO_MODE: Field<TodoModeSetting> = {
	fromEnv: (raw) => {
		const v = raw.trim().toLowerCase();
		return v === "auto" || v === "always" || v === "off" ? v : undefined;
	},
	fromSettings: (raw) => (raw === "auto" || raw === "always" || raw === "off" ? raw : undefined),
};
const READ_BEFORE_EDIT: Field<ReadBeforeEditSetting> = {
	fromEnv: (raw) => {
		const v = raw.trim().toLowerCase();
		return v === "strict" || v === "mtime-only" || v === "off" ? v : undefined;
	},
	fromSettings: (raw) => (raw === "strict" || raw === "mtime-only" || raw === "off" ? raw : undefined),
};
const REFUSAL_FALLBACK: Field<RefusalFallbackSetting> = {
	fromEnv: (raw) => {
		const v = raw.trim().toLowerCase();
		if (v === "0" || v === "false" || v === "off") return "off";
		return v === "turn" || v === "session" ? v : undefined;
	},
	fromSettings: (raw) => (raw === "off" || raw === "turn" || raw === "session" ? raw : undefined),
};
const WEB_SEARCH_PROVIDER: Field<WebSearchProviderSetting> = {
	fromEnv: () => undefined,
	fromSettings: (raw) =>
		raw === "tavily" || raw === "brave" || raw === "exa" || raw === "searxng" || raw === "duckduckgo"
			? raw
			: undefined,
};
const SANDBOX_MODE: Field<"off" | "workspace-write"> = {
	fromEnv: (raw) => (raw === "off" || raw === "workspace-write" ? raw : undefined),
	fromSettings: (raw) => (raw === "off" || raw === "workspace-write" ? raw : undefined),
};
/** Unlike the other keys a malformed value is kept as text, never skipped: the permission gate denies what it does not know. */
const ENGINE: Field<string> = {
	fromEnv: () => undefined,
	fromSettings: (raw) => (raw === undefined ? undefined : typeof raw === "string" ? raw : JSON.stringify(raw)),
};
const EDITOR_MODE: Field<"normal" | "vim"> = {
	fromEnv: () => undefined,
	fromSettings: (raw) => (raw === "normal" || raw === "vim" ? raw : undefined),
};
/** A list of non-empty names; a list with any other entry is malformed as a whole. */
const NAME_LIST: Field<string[]> = {
	fromEnv: () => undefined,
	fromSettings: (raw) =>
		Array.isArray(raw) && raw.every((item) => typeof item === "string" && item !== "") ? [...raw] : undefined,
};
const TEXT: Field<string> = {
	fromEnv: (raw) => (raw === "" ? undefined : raw),
	fromSettings: (raw) => (typeof raw === "string" && raw !== "" ? raw : undefined),
};
const integerAtLeast = (min: number): Field<number> => {
	const valid = (value: number | undefined) =>
		value !== undefined && Number.isSafeInteger(value) && value >= min ? value : undefined;
	return {
		fromEnv: (raw) => valid(envNumber(raw)),
		fromSettings: (raw) => valid(typeof raw === "number" ? raw : undefined),
	};
};
type ThinkingLevelOverride = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const THINKING_LEVELS: ReadonlySet<string> = new Set<ThinkingLevelOverride>([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

function isThinkingLevelOverride(value: unknown): value is ThinkingLevelOverride {
	return typeof value === "string" && THINKING_LEVELS.has(value);
}

/** The model (`provider/id`) and thinking level a plan phase runs with. */
export interface PhaseProfileOverride {
	readonly model?: string;
	readonly thinking?: ThinkingLevelOverride;
}

/** `plan.profiles`: optional overrides per plan phase. */
export interface PhaseProfileSettings {
	readonly planning?: PhaseProfileOverride;
	readonly executing?: PhaseProfileOverride;
}

/** The plan phase profiles: a malformed phase entry is dropped, the other kept. */
function phaseProfiles(raw: unknown): PhaseProfileSettings {
	if (typeof raw !== "object" || raw === null) return {};
	const out: { planning?: PhaseProfileOverride; executing?: PhaseProfileOverride } = {};
	for (const phase of ["planning", "executing"] as const) {
		const entry = (raw as Record<string, unknown>)[phase];
		if (typeof entry !== "object" || entry === null) continue;
		const { model, thinking } = entry as Record<string, unknown>;
		const override: { model?: string; thinking?: ThinkingLevelOverride } = {};
		if (typeof model === "string" && model.includes("/")) override.model = model;
		if (isThinkingLevelOverride(thinking)) override.thinking = thinking;
		if (override.model || override.thinking) out[phase] = override;
	}
	return out;
}

function pickOptional<T>(field: Field<T>, envRaw: string | undefined, settingValue: unknown): T | undefined {
	return (envRaw === undefined ? undefined : field.fromEnv(envRaw)) ?? field.fromSettings(settingValue);
}

function pick<T>(field: Field<T>, envRaw: string | undefined, settingValue: unknown, fallback: T): T {
	return pickOptional(field, envRaw, settingValue) ?? fallback;
}

/** True when NYCODE_BYPASS_PERMISSIONS is set but is not a recognised boolean (an empty value included). */
export function isBypassEnvUnrecognised(env: Env): boolean {
	const raw = env.NYCODE_BYPASS_PERMISSIONS;
	return raw !== undefined && envBoolean(raw) === undefined;
}

/**
 * Whether permission prompts are auto-approved. Flag, then NYCODE_BYPASS_PERMISSIONS, then settings.json, then false.
 * Fail closed: a variable that is set but unrecognised (empty included) is false, never a fall-through to settings.json.
 * `settings` must be the global layer: a project must not switch its own permission prompts off.
 */
export function resolveBypassPermissions(input: { flag?: boolean | undefined; env: Env; settings: Settings }): boolean {
	if (input.flag !== undefined) return input.flag;
	const raw = input.env.NYCODE_BYPASS_PERMISSIONS;
	if (raw !== undefined) return envBoolean(raw) ?? false;
	return pick(BOOLEAN, undefined, input.settings.permissions?.bypass, SETTINGS_DEFAULTS.permissions.bypass);
}

/** Resolve every Nycode key except `permissions.bypass`, `hooks`, `statusLine` and `env`, which have their own getters. */
export function resolveNycodeSettings(settings: Settings, env: Env): NycodeSettings {
	const d = SETTINGS_DEFAULTS;
	const h = settings.harness;
	const guard = settings.bash?.mainGuard;
	return {
		permissions: { engine: pick(ENGINE, undefined, settings.permissions?.engine, d.permissions.engine) },
		sandbox: {
			mode: pick(SANDBOX_MODE, env.NYCODE_SANDBOX_MODE, settings.sandbox?.mode, d.sandbox.mode),
			writableRoots: pick(NAME_LIST, undefined, settings.sandbox?.writableRoots, [...d.sandbox.writableRoots]),
			allowNetwork: pick(
				BOOLEAN,
				env.NYCODE_SANDBOX_ALLOW_NETWORK,
				settings.sandbox?.allowNetwork,
				d.sandbox.allowNetwork,
			),
		},
		compaction: {
			maxContextTokens: pick(
				integerAtLeast(1),
				env.NYCODE_COMPACT_AT,
				settings.compaction?.maxContextTokens,
				d.compaction.maxContextTokens,
			),
		},
		harness: {
			effortSandwich: {
				enabled: pick(
					BOOLEAN,
					env.NYCODE_EFFORT_SANDWICH,
					h?.effortSandwich?.enabled,
					d.harness.effortSandwich.enabled,
				),
				turns: pick(
					integerAtLeast(1),
					env.NYCODE_EFFORT_SANDWICH_TURNS,
					h?.effortSandwich?.turns,
					d.harness.effortSandwich.turns,
				),
			},
			headless: {
				lean: pick(BOOLEAN, env.NYCODE_HEADLESS_LEAN, h?.headless?.lean, d.harness.headless.lean),
				trim: pick(BOOLEAN, env.NYCODE_HEADLESS_TRIM, h?.headless?.trim, d.harness.headless.trim),
				tools: pick(TOOLS, env.NYCODE_HEADLESS_TOOLS, h?.headless?.tools, d.harness.headless.tools),
				floor: pick(BOOLEAN, env.NYCODE_HEADLESS_FLOOR, h?.headless?.floor, d.harness.headless.floor),
				ponytail: pick(
					HEADLESS_PONYTAIL,
					env.PONYTAIL_HEADLESS_MODE,
					h?.headless?.ponytail,
					d.harness.headless.ponytail,
				),
			},
			prefixCache1h: pick(AUTO, env.NYCODE_PREFIX_CACHE_1H, h?.prefixCache1h, d.harness.prefixCache1h),
			autoResume: pick(BOOLEAN, env.NYCODE_AUTO_RESUME, h?.autoResume, d.harness.autoResume),
			completionGate: pick(BOOLEAN, env.NYCODE_COMPLETION_GATE, h?.completionGate, d.harness.completionGate),
			instructionFiles: pick(
				INSTRUCTION_FILES,
				env.NYCODE_INSTRUCTION_FILES,
				h?.instructionFiles,
				d.harness.instructionFiles,
			),
		},
		subagent: { respawn: pick(BOOLEAN, env.NYCODE_SUBAGENT_RESPAWN, settings.subagent?.respawn, d.subagent.respawn) },
		experimental: Object.fromEntries(
			(Object.keys(EXPERIMENTAL_ENV) as ExperimentalFeature[]).map((key) => [
				key,
				experimentalEnabled(settings, env, key),
			]),
		) as Record<ExperimentalFeature, boolean>,
		tools: {
			bash: {
				backgroundOnTimeout: pick(
					BOOLEAN,
					env.NYCODE_BASH_TIMEOUT_BG,
					settings.tools?.bash?.backgroundOnTimeout,
					d.tools.bash.backgroundOnTimeout,
				),
			},
			edit: {
				requireReadBeforeEdit: pick(
					READ_BEFORE_EDIT,
					env.NYCODE_EDIT_REQUIRE_READ,
					settings.tools?.edit?.requireReadBeforeEdit,
					d.tools.edit.requireReadBeforeEdit,
				),
			},
			timeouts: {
				bash: toolTimeout("bash", settings),
				web_fetch: toolTimeout("web_fetch", settings),
				mcp_call: toolTimeout("mcp_call", settings),
				extension_tool_call: toolTimeout("extension_tool_call", settings),
			},
		},
		fallback: (() => {
			const model = pickOptional(TEXT, undefined, settings.fallback?.model);
			const refusalTarget = pickOptional(TEXT, undefined, settings.fallback?.refusalTarget);
			return {
				...(model === undefined ? {} : { model }),
				onOverload: pick(BOOLEAN, undefined, settings.fallback?.onOverload, d.fallback.onOverload),
				onRefusal: pick(
					REFUSAL_FALLBACK,
					env.NYCODE_REFUSAL_FALLBACK,
					settings.fallback?.onRefusal,
					d.fallback.onRefusal,
				),
				...(refusalTarget === undefined ? {} : { refusalTarget }),
			};
		})(),
		web: (() => {
			const fetchModel = pickOptional(TEXT, undefined, settings.web?.fetchModel);
			const provider = pickOptional(WEB_SEARCH_PROVIDER, undefined, settings.web?.search?.provider);
			const apiKeyEnv = pickOptional(TEXT, undefined, settings.web?.search?.apiKeyEnv);
			const endpoint = pickOptional(TEXT, undefined, settings.web?.search?.endpoint);
			return {
				...(fetchModel === undefined ? {} : { fetchModel }),
				rawWhenShort: pick(BOOLEAN, undefined, settings.web?.rawWhenShort, d.web.rawWhenShort),
				search: {
					...(provider === undefined ? {} : { provider }),
					...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
					...(endpoint === undefined ? {} : { endpoint }),
				},
			};
		})(),
		todo: {
			staleReminder: pick(BOOLEAN, env.NYCODE_TODO_SYNC, settings.todo?.staleReminder, d.todo.staleReminder),
			sync: pick(BOOLEAN, env.NYCODE_TODO_SYNC_V2, settings.todo?.sync, d.todo.sync),
			mode: pick(TODO_MODE, env.NYCODE_TODO_MODE, settings.todo?.mode, d.todo.mode),
		},
		plan: {
			gate: pick(BOOLEAN, env.NYCODE_PLAN_GATE, settings.plan?.gate, d.plan.gate),
			readOnlyTools: pick(NAME_LIST, undefined, settings.plan?.readOnlyTools, [...d.plan.readOnlyTools]),
			profiles: phaseProfiles(settings.plan?.profiles),
		},
		bash: {
			mainGuard: {
				enabled: pick(BOOLEAN, undefined, guard?.enabled, d.bash.mainGuard.enabled),
				timeoutSec: pick(integerAtLeast(1), undefined, guard?.timeoutSec, d.bash.mainGuard.timeoutSec),
				capSec: pick(integerAtLeast(1), undefined, guard?.capSec, d.bash.mainGuard.capSec),
			},
		},
		footer: { stats: pick(BOOLEAN, undefined, settings.footer?.stats, d.footer.stats) },
		editorMode: pick(EDITOR_MODE, undefined, settings.editorMode, d.editorMode),
		notify: {
			sound: pick(BOOLEAN, env.NYCODE_SOUND_NOTIFY, settings.notify?.sound, d.notify.sound),
			desktop: pick(BOOLEAN, undefined, settings.notify?.desktop, d.notify.desktop),
		},
		terminal: {
			uiState: pick(TEXT, env.NYCODE_UI_STATE, settings.terminal?.uiState, join(getAgentDir(), "ui-state.json")),
			reducedMotion: pick(
				BOOLEAN,
				env.NYCODE_REDUCED_MOTION,
				settings.terminal?.reducedMotion,
				d.terminal.reducedMotion,
			),
			nerdFont: pick(AUTO, env.NYCODE_NERD_FONT, settings.terminal?.nerdFont, d.terminal.nerdFont),
			asciiIcons: pick(BOOLEAN, env.NYCODE_ASCII_ICONS, settings.terminal?.asciiIcons, d.terminal.asciiIcons),
		},
		mcp: { configPath: pick(TEXT, env.NYCODE_MCP_CONFIG, settings.mcp?.configPath, join(getAgentDir(), "mcp.json")) },
	};
}

function toolTimeout(kind: ConfigurableToolTimeout, settings: Settings): number {
	return resolveToolTimeoutMs(kind, pickOptional(integerAtLeast(1), undefined, settings.tools?.timeouts?.[kind]));
}

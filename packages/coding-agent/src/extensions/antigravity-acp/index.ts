import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";

import { getAgentDir } from "../../config.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../core/extensions/types.ts";
import type { AntigravityQuotaSnapshot } from "./acp/policy/usage-quota.ts";
import { describeCredentialStorage, providerAcpEnvironment } from "./acp/process/credential-storage.ts";
import { resolveAntigravityAcpEntry } from "./acp/process/process.ts";
import { errorMessage } from "./acp/protocol/errors.ts";
import { checkAntigravityAcpUpdate, inspectRuntimeSetup, updateAntigravityAcpRuntime } from "./acp/setup/setup.ts";
import { runSetupWizard } from "./acp/setup/wizard.ts";
import { completeAntigravityArguments } from "./command-completions.ts";
import {
	isPermissionMode,
	isRuntimeUpdateMode,
	isToolActivityMode,
	loadConfig,
	type PermissionMode,
	permissionModeLabel,
	savePermissionMode,
	saveRuntimeUpdateMode,
	saveToolActivityMode,
} from "./config.ts";
import { ACP_PROTOCOL_VERSION, ACP_SDK_VERSION, PACKAGE_VERSION, QUOTA_REQUEST_CHANNEL } from "./constants.ts";
import { API_ID, PROVIDER_ID } from "./models.ts";
import {
	type AntigravityConnectionFactory,
	PERMISSION_RESULT_KIND,
	PERMISSION_TOOL_NAME,
	type PermissionToolResult,
} from "./runtime/runtime.ts";
import { acquireSharedRuntime, releaseSharedRuntime, type SharedRuntime } from "./runtime/shared-runtime.ts";

export type { AntigravityQuotaSnapshot } from "./acp/policy/usage-quota.ts";

// Instances sharing an event bus all hear each request; the first to claim it replies. Pi loads every
// instance without a module cache, so the claims live on globalThis.
const CLAIMED_QUOTA_REQUESTS = Symbol.for("pi-antigravity-acp:quota-requests");
const claimSlots = globalThis as unknown as Record<symbol, WeakSet<object> | undefined>;
const claimedQuotaRequests = claimSlots[CLAIMED_QUOTA_REQUESTS] ?? new WeakSet<object>();
claimSlots[CLAIMED_QUOTA_REQUESTS] = claimedQuotaRequests;

// Extra Google logins (owner 2026-12-02): `/accounts add antigravity-acp` (harness multi-accounts extension) writes
// `"antigravity-acp": ["antigravity-acp2"]` to <agent dir>/multi-accounts.json and announces it on this channel.
const ACCOUNTS_EVENT = "multi-accounts:changed";
const ACCOUNT_ID = new RegExp(`^${PROVIDER_ID}([2-9]|[1-9][0-9]{1,2})$`);

/** The extra accounts in the file; multi-accounts reports malformed entries, so they are only skipped here. */
function extraAccountIds(): string[] {
	try {
		const file = path.join(getAgentDir(), "multi-accounts.json");
		const ids: unknown = JSON.parse(fs.readFileSync(file, "utf8"))?.[PROVIDER_ID];
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && ACCOUNT_ID.test(id)) : [];
	} catch {
		return []; // absent or unreadable file: no extra accounts
	}
}

// One owner per process: the Nycode core extension and the former personal package register the same provider, tool and
// commands. The first to load claims the slot; the other returns early. Its own /reload registers again.
const core_SLOT = Symbol.for("nycode:antigravity-acp:runtime");

export default function antigravityAcpExtension(pi: ExtensionAPI): void {
	const slots = globalThis as unknown as Record<symbol, string | undefined>;
	const owner = slots[core_SLOT];
	if (owner !== undefined && owner !== "core") return;
	slots[core_SLOT] = "core";
	registerAntigravityAcp(pi);
}

export function registerAntigravityAcp(pi: ExtensionAPI, connectionFactory?: AntigravityConnectionFactory): void {
	const shared = acquireSharedRuntime(connectionFactory);
	const { runtime, provider } = shared;
	pi.registerProvider(provider);

	const accounts = new Map<string, SharedRuntime>();
	let human: { sessionId: string; tui: boolean } | undefined;
	const runtimes = () => [runtime, ...[...accounts.values()].map((account) => account.runtime)];
	const addAccount = (id: string) => {
		if (accounts.has(id)) return;
		const account = acquireSharedRuntime(connectionFactory, id);
		accounts.set(id, account);
		pi.registerProvider(account.provider);
		if (human) account.runtime.markHumanSession(human.sessionId, human.tui);
	};
	const removeAccount = (id: string) => {
		const account = accounts.get(id);
		if (!account) return;
		accounts.delete(id);
		pi.unregisterProvider(id);
		// A removed account must not leave its Google refresh token on disk.
		void account.runtime
			.logout()
			.catch(() => undefined)
			.finally(() => releaseSharedRuntime(account, "quit"));
	};
	for (const id of extraAccountIds()) addAccount(id);
	const unsubscribeAccounts = pi.events.on(ACCOUNTS_EVENT, (data: unknown) => {
		const { action, base, id } = (data ?? {}) as { action?: unknown; base?: unknown; id?: unknown };
		if (base !== PROVIDER_ID || typeof id !== "string" || !ACCOUNT_ID.test(id)) return;
		if (action === "add") addAccount(id);
		else if (action === "remove") removeAccount(id);
	});

	let modelRegistry: ExtensionContext["modelRegistry"] | undefined;
	async function readQuota(registry: typeof modelRegistry) {
		const key = await registry?.getApiKeyForProvider(PROVIDER_ID);
		if (!key) throw new Error("Sign in with /login antigravity-acp before checking quota.");
		return runtime.quota(key);
	}

	// Other extensions ask for quota with `{ reply }` and get exactly one `{ ok, quota | error }`.
	const unsubscribeQuota = pi.events.on(QUOTA_REQUEST_CHANNEL, (data) => {
		const reply = (data as { reply?: unknown } | undefined)?.reply;
		if (typeof reply !== "function" || claimedQuotaRequests.has(data as object)) return;
		claimedQuotaRequests.add(data as object);
		void readQuota(modelRegistry)
			.then(
				(quota) => ({ ok: true as const, quota }),
				(error: unknown) => ({ ok: false as const, error: errorMessage(error) }),
			)
			.then((result) => {
				try {
					reply(result);
				} catch {
					// A failing listener must not get a second reply.
				}
			});
	});

	pi.registerTool({
		name: PERMISSION_TOOL_NAME,
		label: "Antigravity ACP Permission",
		description:
			"Presents an Antigravity ACP permission request to the user. Only call IDs emitted by the provider are valid.",
		parameters: Type.Object({ requestId: Type.String({ minLength: 1, maxLength: 128 }) }),
		executionMode: "sequential",
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const request = runtimes()
				.map((owner) => owner.getPermission(params.requestId))
				.find(Boolean);
			if (!request) throw new Error("This Antigravity permission request is missing, expired, or already used");
			const labels = request.options.map(
				(option, index) => `${index + 1}. ${option.label} [${option.kind.replaceAll("_", " ")}]`,
			);
			let selected: string | undefined;
			try {
				selected = await ctx.ui.select(request.title, labels);
			} catch {
				// Print/RPC/headless modes deny when no interactive selector is available.
			}
			const selectedIndex = selected === undefined ? -1 : labels.indexOf(selected);
			const optionId = selectedIndex < 0 ? undefined : request.options[selectedIndex]?.id;
			const details: PermissionToolResult = {
				kind: PERMISSION_RESULT_KIND,
				requestId: request.id,
				...(optionId === undefined ? {} : { optionId }),
				cancelled: optionId === undefined,
			};
			return {
				content: [
					{
						type: "text",
						text: optionId === undefined ? "Permission denied." : `Permission decision recorded: ${selected}`,
					},
				],
				details,
			};
		},
	});

	const commandDefinition = {
		description: "Set up, inspect, update, or configure Google Antigravity ACP",
		getArgumentCompletions: completeAntigravityArguments,
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const command = args.trim() || "doctor";
			if (command === "setup") {
				await runSetupWizard(ctx, runtime);
				return;
			}
			if (command === "update" || command === "update-runtime") {
				const result = await updateAntigravityAcpRuntime((message) => ctx.ui.notify(message, "info"));
				ctx.ui.notify(
					result.changed
						? `Installed verified Antigravity ACP ${result.version}. Restart Pi to move active sessions to it.`
						: `Antigravity ACP ${result.version} is already the latest signed release.`,
					"info",
				);
				return;
			}
			if (command === "updates" || command.startsWith("updates ")) {
				const requested = command.slice("updates".length).trim();
				if (!requested) {
					ctx.ui.notify(`Antigravity runtime updates: ${loadConfig().runtimeUpdates}`, "info");
					return;
				}
				if (!isRuntimeUpdateMode(requested)) {
					ctx.ui.notify("Usage: /antigravity-acp updates [automatic|notify|manual]", "warning");
					return;
				}
				saveRuntimeUpdateMode(requested);
				ctx.ui.notify(`Antigravity runtime updates: ${requested}`, "info");
				return;
			}
			if (command === "logout" || command === "account" || command === "switch-account") {
				await runtime.logout();
				ctx.ui.notify(
					"Cleared this Pi profile's Google login and saved ACP sessions. Use /logout to remove the Pi sign-in record, or /login antigravity-acp to choose another account.",
					"info",
				);
				return;
			}
			if (command === "quota") {
				const quota = await readQuota(ctx.modelRegistry).then(
					formatQuota,
					(error: unknown) => `Antigravity quota: unavailable (${errorMessage(error)})`,
				);
				ctx.ui.notify([quota, formatMetrics((await runtime.snapshot()).metrics)].join("\n"), "info");
				return;
			}
			if (command === "qualify") {
				await runSetupWizard(ctx, runtime);
				return;
			}
			if (command === "permissions" || command.startsWith("permissions ")) {
				let requested = command.slice("permissions".length).trim().replaceAll("-", "_");
				if (!requested) {
					const choices = [
						"yolo — allow commands and edits automatically (default)",
						"auto-edit — allow edits automatically; commands may ask",
						"default — ask before sensitive operations",
					];
					const selected = await ctx.ui.select("Antigravity permission mode", choices);
					if (!selected) return;
					requested = (selected.split(" ", 1)[0] ?? "").replaceAll("-", "_");
				}
				if (!isPermissionMode(requested)) {
					ctx.ui.notify("Usage: /antigravity-acp permissions [default|auto-edit|yolo]", "warning");
					return;
				}
				const mode: PermissionMode = requested;
				await runtime.setPermissionMode(mode);
				savePermissionMode(mode);
				ctx.ui.notify(
					mode === "yolo"
						? "Antigravity permission mode: yolo. Commands and edits may run without confirmation."
						: `Antigravity permission mode: ${permissionModeLabel(mode)}.`,
					mode === "yolo" ? "warning" : "info",
				);
				return;
			}
			if (command === "tool-activity" || command.startsWith("tool-activity ")) {
				let requested = command.slice("tool-activity".length).trim().toLowerCase();
				if (!requested) {
					const choices = [
						"compact — show one line when an Antigravity tool starts (default)",
						"off — hide Antigravity tool activity in thinking blocks",
						"full — show all Antigravity tool calls, updates, and output details",
					];
					const selected = await ctx.ui.select("Antigravity tool activity", choices);
					if (!selected) return;
					requested = selected.split(" ", 1)[0] ?? "";
				}
				if (!isToolActivityMode(requested)) {
					ctx.ui.notify("Usage: /antigravity-acp tool-activity [off|compact|full]", "warning");
					return;
				}
				runtime.setToolActivityMode(requested);
				saveToolActivityMode(requested);
				ctx.ui.notify(`Antigravity tool activity: ${requested}`, "info");
				return;
			}
			const verbose = command === "doctor --verbose";
			if (command !== "doctor" && command !== "status" && !verbose) {
				ctx.ui.notify(
					"Usage: /antigravity-acp [setup|doctor|status|quota|update|updates|logout|account|qualify|permissions|tool-activity]",
					"warning",
				);
				return;
			}
			let entry: string;
			try {
				entry = resolveAntigravityAcpEntry();
			} catch (error) {
				entry = error instanceof Error ? error.message : String(error);
			}
			const snapshot = await runtime.snapshot(verbose);
			const auth = runtime.inspectLocalAuth();
			const setup = inspectRuntimeSetup();
			const update = await checkAntigravityAcpUpdate().catch(() => undefined);
			ctx.ui.notify(
				[
					`Antigravity ACP provider ${PACKAGE_VERSION}`,
					`Runtime: installed=${setup.installedVersion ?? "external/unknown"} approved=${update?.approvedVersion ?? setup.approvedVersion} registry=${update?.latestVersion ?? "unavailable"} updates=${setup.updateMode}; ACP SDK ${ACP_SDK_VERSION}, protocol ${ACP_PROTOCOL_VERSION}`,
					`Antigravity server: ${entry}`,
					`Authentication: ${auth.status}${auth.authType ? ` (${auth.authType})` : ""}`,
					`Credential storage (preflight): ${describeCredentialStorage({ env: providerAcpEnvironment() })}`,
					`Requested permission mode: ${permissionModeLabel(snapshot.permissionMode)}`,
					`Tool activity mode: ${snapshot.toolActivityMode}`,
					`Active bindings: ${snapshot.bindings}`,
					formatMetrics(snapshot.metrics),
					...snapshot.processes.flatMap((item) => [
						`• pid=${item.pid ?? "?"} generation=${item.generation} model=${item.modelId} confirmedMode=${item.confirmedPermissionMode} acpMode=${item.confirmedAcpModeId} alive=${item.alive} restored=${item.restored} agent=${item.agentVersion ?? "?"} mcpHttp=${item.mcpHttp} permission=${item.waitingForPermission} tools=${item.waitingForTools} ignoredStdoutNoise=${item.ignoredStdoutNoiseLines}`,
						`  omitted Pi tools: ${item.omittedTools.length ? item.omittedTools.map((tool) => `${tool.name} (${tool.reason})`).join("; ") : "none"}`,
						...(verbose && item.stderrTail ? [`  stderr (redacted): ${item.stderrTail}`] : []),
						...(item.diagnosticsPath ? [`  diagnostics: ${item.diagnosticsPath}`] : []),
					]),
				].join("\n"),
				"info",
			);
		},
	};
	pi.registerCommand("antigravity-acp", commandDefinition);
	pi.registerCommand("gemini-acp", {
		...commandDefinition,
		description: "Deprecated alias for /antigravity-acp",
	});

	// The broker tool only means something to an Antigravity turn: declare it to the model only while an
	// antigravity-acp model (any account) is selected, so other providers never see it.
	function syncPermissionTool(model: { api: string } | undefined): void {
		const active = pi.getActiveTools();
		const wanted = model?.api === API_ID;
		if (wanted === active.includes(PERMISSION_TOOL_NAME)) return;
		pi.setActiveTools(
			wanted ? [...active, PERMISSION_TOOL_NAME] : active.filter((name) => name !== PERMISSION_TOOL_NAME),
		);
	}
	pi.on("model_select", (event) => syncPermissionTool(event.model));

	pi.on("session_start", async (_event, ctx) => {
		modelRegistry = ctx.modelRegistry;
		syncPermissionTool(ctx.model);
		// Only the interactive TUI has a person typing each turn; print, json and RPC runs are automation.
		human = { sessionId: ctx.sessionManager.getSessionId(), tui: ctx.mode === "tui" };
		for (const owner of runtimes()) owner.markHumanSession(human.sessionId, human.tui);
		if (loadConfig().runtimeUpdates !== "notify") return;
		try {
			const update = await checkAntigravityAcpUpdate();
			if (update.approvalPending) {
				ctx.ui.notify(
					`Antigravity ACP ${update.latestVersion} is published but is still awaiting a signed runtime manifest.`,
					"warning",
				);
			} else if (update.updateAvailable) {
				ctx.ui.notify(
					update.managed
						? `Antigravity ACP ${update.approvedVersion} is available. Run /antigravity-acp update.`
						: `Antigravity ACP ${update.approvedVersion} is available, but the selected external runtime must be updated manually.`,
					"info",
				);
			}
		} catch {
			// Update checks are advisory and must not interrupt Pi startup.
		}
	});

	// The oauth-personal thin client sends exactly what a person typed (raw, before skill/template expansion), never
	// hook/extension/RPC messages. Only recorded while an Antigravity model is selected, so other models' turns never leak.
	pi.on("input", (event, ctx) => {
		const selected = ctx.model?.provider;
		const owner = selected === PROVIDER_ID ? runtime : accounts.get(selected ?? "")?.runtime;
		if (event.source !== "interactive" || ctx.mode !== "tui" || !owner) return;
		const images = event.images?.map((image) => ({ data: image.data, mimeType: image.mimeType }));
		owner.noteHumanInput(ctx.sessionManager.getSessionId(), {
			text: event.text,
			...(images?.length ? { images } : {}),
		});
	});

	pi.on("session_shutdown", async (event, ctx) => {
		unsubscribeQuota();
		unsubscribeAccounts();
		human = undefined;
		for (const owner of [shared, ...accounts.values()]) {
			owner.runtime.markHumanSession(ctx.sessionManager.getSessionId(), false);
			await owner.runtime.closeSession(ctx.sessionManager.getSessionId());
			await releaseSharedRuntime(owner, event.reason);
		}
	});
}

function formatMetrics(metrics: {
	totals: {
		turns: number;
		input: number;
		output: number;
		reasoning: number;
		cacheRead: number;
		cacheWrite: number;
	};
	latestQuota?: { remaining?: number; limit?: number; resetAt?: string; tier?: string; model?: string };
}): string {
	const totalTokens =
		metrics.totals.input + metrics.totals.output + metrics.totals.cacheRead + metrics.totals.cacheWrite;
	const quota = metrics.latestQuota;
	return [
		`Usage this process: turns=${metrics.totals.turns} tokens=${totalTokens} input=${metrics.totals.input} output=${metrics.totals.output} reasoning=${metrics.totals.reasoning} cacheRead=${metrics.totals.cacheRead}`,
		...(quota
			? [
					`Latest quota: remaining=${quota.remaining ?? "unknown"}/${quota.limit ?? "unknown"} reset=${quota.resetAt ?? "unknown"} tier=${quota.tier ?? "unknown"} model=${quota.model ?? "unknown"}`,
				]
			: []),
	].join("\n");
}

function formatQuota(snapshot: AntigravityQuotaSnapshot): string {
	return [
		"Antigravity quota:",
		...snapshot.groups.map(
			(group) =>
				`  ${group.displayName}: ${
					group.buckets.length
						? group.buckets
								.map(
									(bucket) =>
										`${bucket.window} ${Math.round(bucket.remainingFraction * 100)}%${bucket.resetTime ? ` (resets ${bucket.resetTime})` : ""}`,
								)
								.join(", ")
						: "no percentage limits reported"
				}`,
		),
	].join("\n");
}

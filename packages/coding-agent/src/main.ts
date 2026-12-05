/**
 * Main entry point for the coding agent CLI.
 *
 * This file handles CLI argument parsing and translates them into
 * createAgentSession() options. The SDK does the heavy lifting.
 */

import { join } from "node:path";
import { setCapabilityOverrides, takeProgramResumeToken } from "@nycode/tui";
import chalk from "chalk";
import { applyAgentDirArg } from "./cli/agent-dir-arg.ts";
import { isValidThinkingLevel, normalizeSessionName, parseArgs, reconcileExtensionFlags } from "./cli/args/args.ts";
import { printHelp } from "./cli/args/help.ts";
import { listModels } from "./cli/list-models.ts";
import { prepareInitialMessage, readPipedStdin } from "./cli/startup/initial-input.ts";
import { enterWorktreeOrStartBackground, parseBgWorktreeEnv } from "./cli/startup/launch.ts";
import { buildSessionOptions, resolveCliPaths } from "./cli/startup/session-options.ts";
import {
	createSessionManager,
	forkSessionOrExit,
	openSessionOrExit,
	validateForkFlags,
	validateSessionIdFlags,
} from "./cli/startup/session-selection.ts";
import {
	applyStartupFlags,
	isTruthyEnvFlag,
	resolveAppMode,
	resolveOutputSchemaOrExit,
	toPrintOutputMode,
} from "./cli/startup/startup-flags.ts";
import { runAuthCommand, runToolCommand } from "./cli/startup/subcommands.ts";
import { createProjectTrustContext } from "./cli/startup-tui/project-trust.ts";
import { shouldRunFirstTimeSetup, showFirstTimeSetup, showStartupSelector } from "./cli/startup-tui/startup-ui.ts";
import { APP_NAME, ENV_SESSION_DIR, expandTildePath, getAgentDir, getPackageDir, VERSION } from "./config.ts";
import {
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionRuntime,
} from "./core/agent-session/agent-session-runtime.ts";
import {
	type AgentSessionRuntimeDiagnostic,
	type CreateAgentSessionServicesOptions,
	createAgentSessionServices,
} from "./core/agent-session/agent-session-services.ts";
import { createAgentSessionFromServices } from "./core/agent-session/sdk.ts";
import { formatNoModelsAvailableMessage } from "./core/auth/auth-guidance.ts";
import { AuthStorage, InMemoryAuthStorageBackend } from "./core/auth/auth-storage.ts";
import { attachBgSession } from "./core/background-sessions/client.ts";
import { BgDaemonServer } from "./core/background-sessions/daemon.ts";
import { findLiveBgSessionForSessionFile } from "./core/background-sessions/store.ts";
import { exportFromFile } from "./core/export-html/index.ts";
import type { InlineExtension } from "./core/extensions/types.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "./core/http/http-dispatcher.ts";
import { loadLocalEnv, localEnvPath } from "./core/lifecycle/local-env.ts";
import { restoreStdout } from "./core/lifecycle/output-guard.ts";
import { printTimings, resetTimings, time } from "./core/lifecycle/timings.ts";
import { resolveModelScopeWithDiagnostics } from "./core/models/model-resolver.ts";
import { ModelRuntime } from "./core/models/model-runtime.ts";
import { setBypassState } from "./core/permissions/bypass-state.ts";
import type { ProgressEvent } from "./core/resources/package-manager/types.ts";
import {
	formatMissingSessionCwdPrompt,
	getMissingSessionCwdIssue,
	getMissingSessionCwdOptions,
	MissingSessionCwdError,
} from "./core/session/session-cwd.ts";
import { SessionLockError, SessionManager } from "./core/session/session-manager.ts";
import { collectSettingsDiagnostics, deduplicateDiagnostics } from "./core/settings/settings-diagnostics.ts";
import { SettingsManager } from "./core/settings/settings-manager.ts";
import { isToolModifier } from "./core/settings/store/settings-merge.ts";
import { type AppMode, resolveProjectTrusted } from "./core/trust/project-trust.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust/trust-manager.ts";
import { builtInExtensions } from "./extensions/index.ts";
import { sweepExpiredOutputFiles } from "./fs/output-files.ts";
import { normalizePath } from "./fs/paths.ts";
import { isOfflineModeEnabled } from "./management-http/offline-mode.ts";
import { runMigrations, showDeprecationWarnings } from "./migrations.ts";
import { writeDiagnosticsToStderr } from "./modes/diagnostics-stderr.ts";
import { InteractiveMode, runAcpMode, runPrintMode, runRpcMode } from "./modes/index.ts";
import { initTheme, setThemeJsonValidator, stopThemeWatcher } from "./modes/interactive/theme/theme.ts";
import { validateThemeJson } from "./modes/interactive/theme/theme-schema.ts";
import { cleanupManagedInstall } from "./self-update/managed-install.ts";
import { cleanupWindowsSelfUpdateQuarantine } from "./self-update/windows-self-update.ts";

const EXTENSION_LOAD_FAILURE_HINT = `Hint: Start without extensions using "${APP_NAME} -ne".`;
export interface MainOptions {
	extensionFactories?: InlineExtension[];
}

export async function main(cliArgs: string[], options?: MainOptions) {
	resetTimings();
	// First, before anything reads the agent dir, and before subcommands are recognized so the flag works with them.
	// Modules have already loaded at this point: a value they cached from getAgentDir() at load ignores the flag.
	const agentDirArg = applyAgentDirArg(cliArgs);
	if (agentDirArg.kind === "error") {
		console.error(chalk.red(`Error: ${agentDirArg.message}`));
		process.exit(1);
	}
	const args = agentDirArg.args;
	// Taken in every mode, before anything starts a child process: nycode reports its own resume command, and
	// shells, editors and extension processes it starts must not replace it or register commands that later
	// run with the user's rights (OSC 7577).
	const programResumeToken = takeProgramResumeToken();
	// nycode: K12 local.env loader (D-52), before anything reads the environment
	loadLocalEnv(localEnvPath(getAgentDir()));
	// Commands and startup selectors can load user-authored themes before runtime creation.
	setThemeJsonValidator(validateThemeJson);
	const extensionFactories = [...builtInExtensions, ...(options?.extensionFactories ?? [])];
	const offlineMode = args.includes("--offline") || isOfflineModeEnabled();
	if (offlineMode) {
		process.env.NYCODE_OFFLINE = "1";
		process.env.NYCODE_SKIP_VERSION_CHECK = "1";
	}

	if (await runAuthCommand(args)) {
		return;
	}

	if (process.platform === "win32") {
		cleanupWindowsSelfUpdateQuarantine(getPackageDir());
	}
	cleanupManagedInstall();
	setImmediate(() => {
		void sweepExpiredOutputFiles().catch(() => {});
	});

	let cwd: string;
	try {
		cwd = process.cwd();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		console.error(
			chalk.red(
				"Error: The current working directory no longer exists. Change to an existing directory and try again.",
			),
		);
		process.exit(1);
	}
	const agentDir = getAgentDir();
	const bootstrapSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	applyHttpProxySettings(bootstrapSettingsManager.getGlobalSettings().httpProxy);
	configureHttpDispatcher();

	if (await runToolCommand(args, { cwd, agentDir, extensionFactories })) {
		return;
	}

	const parsed = parseArgs(args);
	if (parsed.diagnostics.length > 0) {
		for (const d of parsed.diagnostics) {
			const color = d.type === "error" ? chalk.red : chalk.yellow;
			console.error(color(`${d.type === "error" ? "Error" : "Warning"}: ${d.message}`));
		}
		if (parsed.diagnostics.some((d) => d.type === "error")) {
			process.exit(1);
		}
	}
	time("parseArgs");

	if (parsed.version) {
		console.log(VERSION);
		process.exit(0);
	}

	if (parsed.export) {
		let result: string;
		try {
			const outputPath = parsed.messages.length > 0 ? parsed.messages[0] : undefined;
			result = await exportFromFile(parsed.export, outputPath);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : "Failed to export session";
			console.error(chalk.red(`Error: ${message}`));
			process.exit(1);
		}
		console.log(`Exported to: ${result}`);
		process.exit(0);
	}

	cwd = await enterWorktreeOrStartBackground(parsed, args, cwd, agentDir);

	let appMode = resolveAppMode(parsed, process.stdin.isTTY, process.stdout.isTTY);
	const { bareMode, forkSnapshot, parsedJsonSchema } = applyStartupFlags(parsed, appMode, cwd);

	if ((parsed.mode === "rpc" || parsed.mode === "acp") && parsed.fileArgs.length > 0) {
		console.error(chalk.red(`Error: @file arguments are not supported in ${parsed.mode.toUpperCase()} mode`));
		process.exit(1);
	}

	validateForkFlags(parsed);
	validateSessionIdFlags(parsed);
	const outputSchema = resolveOutputSchemaOrExit(parsed, appMode);

	// Run migrations (pass cwd for project-local migrations)
	const { migratedAuthProviders: migratedProviders, deprecationWarnings } = runMigrations(cwd);
	time("runMigrations");

	const startupSettingsManager = SettingsManager.create(cwd, agentDir);
	// nycode: K11 --bypass/--safe, NYCODE_BYPASS_PERMISSIONS and permissions.bypass set the state both engines read
	setBypassState(startupSettingsManager.getBypassPermissions(parsed.bypassPermissions));
	const startupSettingsDiagnostics = collectSettingsDiagnostics(startupSettingsManager);

	// Experimental first-time setup: analytics opt-in.
	// Runs before any runtime services are created so the chosen settings apply everywhere.
	if (appMode === "interactive" && !parsed.help && parsed.listModels === undefined && shouldRunFirstTimeSetup()) {
		await showFirstTimeSetup(startupSettingsManager);
		time("firstTimeSetup");
	}

	if (appMode === "interactive" && parsed.useTheme !== undefined) {
		startupSettingsManager.applyOverrides({ theme: parsed.useTheme });
	}

	// Decide the final runtime cwd before creating cwd-bound runtime services.
	// --session and --resume may select a session from another project, so project-local
	// settings, resources, provider registrations, and models must be resolved only after
	// the target session cwd is known. The startup-cwd settings manager is used only for
	// sessionDir lookup during session selection.
	const envSessionDir = process.env[ENV_SESSION_DIR];
	const sessionDir =
		(parsed.sessionDir ? normalizePath(parsed.sessionDir) : undefined) ??
		(envSessionDir ? expandTildePath(envSessionDir) : undefined) ??
		startupSettingsManager.getSessionDir();
	let sessionManager: SessionManager;
	try {
		sessionManager = forkSnapshot
			? openSessionOrExit(forkSnapshot.sessionFileSnapshotPath, sessionDir, cwd)
			: await createSessionManager(parsed, cwd, sessionDir, startupSettingsManager, appMode);
	} catch (error: unknown) {
		// Another Nycode process is writing the chosen session (--continue, --resume, --session-id): say so plainly.
		if (!(error instanceof SessionLockError)) throw error;
		console.error(chalk.red(`Error: ${error.message}`));
		process.exit(1);
	}
	const resolvedSessionFile = sessionManager.getSessionFile();
	if (
		resolvedSessionFile &&
		(parsed.session !== undefined || parsed.resume === true || parsed.fromPr !== undefined) &&
		appMode === "interactive" &&
		process.stdin.isTTY &&
		process.stdout.isTTY &&
		process.env.NYCODE_BG_DAEMON !== "1"
	) {
		const liveBg = findLiveBgSessionForSessionFile(agentDir, resolvedSessionFile);
		if (liveBg) {
			console.error(chalk.dim(`Session is owned by live background daemon ${liveBg.id}; attaching...`));
			const attachResult = await attachBgSession({
				agentDir,
				target: liveBg.id,
				input: process.stdin,
				output: process.stdout,
			});
			stopThemeWatcher();
			if (attachResult.kind === "error") {
				console.error(chalk.red(`Error: ${attachResult.error}`));
				process.exitCode = 1;
			} else if (attachResult.kind === "rejected") {
				console.error(chalk.red(`Error: ${attachResult.reason}`));
				process.exitCode = 1;
			}
			return;
		}
	}
	const missingSessionCwdIssue = getMissingSessionCwdIssue(sessionManager, cwd);
	if (missingSessionCwdIssue) {
		if (appMode === "interactive") {
			const sessionFile = missingSessionCwdIssue.sessionFile!;
			const choice = await showStartupSelector(
				startupSettingsManager,
				formatMissingSessionCwdPrompt(missingSessionCwdIssue),
				getMissingSessionCwdOptions(missingSessionCwdIssue),
			);
			switch (choice) {
				case "continue": {
					const reopened = SessionManager.open(sessionFile, sessionDir, cwd);
					// The first manager holds a share of the same file lock; drop it so the lock ends with the session.
					sessionManager.dispose();
					sessionManager = reopened;
					break;
				}
				// Fork like `--session <id>` from another project, so the choice sticks without rewriting history (#11060).
				case "fork": {
					const forked = forkSessionOrExit(sessionFile, cwd, sessionDir);
					sessionManager.dispose();
					sessionManager = forked;
					break;
				}
				case undefined:
					process.exit(0);
			}
		} else {
			console.error(chalk.red(new MissingSessionCwdError(missingSessionCwdIssue).message));
			process.exit(1);
		}
	}
	if (parsed.name !== undefined) {
		const name = normalizeSessionName(parsed.name);
		if (name === undefined) {
			console.error(chalk.red("Error: --name requires a non-empty value"));
			process.exit(1);
		}
		sessionManager.appendSessionInfo(name);
	}
	time("createSessionManager");

	const trustStore = new ProjectTrustStore(agentDir);
	const sessionCwd = sessionManager.getCwd();
	const autoTrustOnReloadCwd =
		parsed.projectTrustOverride === undefined && !hasTrustRequiringProjectResources(sessionCwd)
			? sessionCwd
			: undefined;
	const trustPromptMode: AppMode = parsed.help || parsed.listModels !== undefined ? "print" : appMode;
	const projectTrustByCwd = new Map<string, boolean>();

	const resolvedExtensionPaths = resolveCliPaths(cwd, parsed.extensions);
	const resolvedSkillPaths = resolveCliPaths(cwd, parsed.skills);
	const resolvedPromptTemplatePaths = resolveCliPaths(cwd, parsed.promptTemplates);
	const resolvedThemePaths = resolveCliPaths(cwd, parsed.themes);
	// Interactive mode installs and refreshes packages again on /reload, /new, /resume and /fork while the TUI
	// draws on the terminal, where git and npm output would corrupt its screen (#11264). Their output is
	// captured, and until the TUI starts each install is announced on stderr instead.
	const packageCommandOutput = appMode === "interactive" ? "capture" : "inherit";
	let announcePackageInstalls = packageCommandOutput === "capture";
	const onPackageProgress = (event: ProgressEvent) => {
		if (announcePackageInstalls && event.type === "start" && event.message) {
			console.error(chalk.dim(event.message));
		}
	};
	// The CLI's resource flags; ACP sessions (`--mode acp`) get them too.
	const cliResourceLoaderOptions = {
		packageCommandOutput,
		onPackageProgress,
		additionalExtensionPaths: resolvedExtensionPaths,
		additionalSkillPaths: resolvedSkillPaths,
		additionalPromptTemplatePaths: resolvedPromptTemplatePaths,
		additionalThemePaths: resolvedThemePaths,
		noExtensions: parsed.noExtensions,
		disabledBuiltinExtensions: parsed.noMcp ? ["mcp"] : undefined,
		noSkills: parsed.noSkills || bareMode,
		noPromptTemplates: parsed.noPromptTemplates || bareMode,
		noThemes: parsed.noThemes || bareMode,
		noContextFiles: parsed.noContextFiles || bareMode,
		systemPrompt: forkSnapshot ? forkSnapshot.systemPrompt : parsed.systemPrompt,
		appendSystemPrompt: parsed.appendSystemPrompt,
		extensionFactories,
	} satisfies CreateAgentSessionServicesOptions["resourceLoaderOptions"];
	const createRuntime: CreateAgentSessionRuntimeFactory = async ({
		cwd,
		agentDir,
		sessionManager,
		sessionStartEvent,
		projectTrustContext,
	}) => {
		const isInitialRuntime = sessionStartEvent === undefined;
		const projectTrustDiagnostics: AgentSessionRuntimeDiagnostic[] = [];
		const cachedProjectTrust = projectTrustByCwd.get(cwd);
		const hasTrustRequiringResources = hasTrustRequiringProjectResources(cwd);
		const shouldResolveProjectTrust =
			parsed.projectTrustOverride === undefined && cachedProjectTrust === undefined && hasTrustRequiringResources;
		const projectTrusted = shouldResolveProjectTrust
			? false
			: (cachedProjectTrust ?? parsed.projectTrustOverride ?? trustStore.get(cwd) ?? !hasTrustRequiringResources);
		const runtimeSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted });
		const bareModelRuntime = bareMode
			? await ModelRuntime.create({
					credentials: AuthStorage.fromStorage(new InMemoryAuthStorageBackend()),
					modelsPath: join(agentDir, "models.json"),
					signal: AbortSignal.timeout(15_000),
				})
			: undefined;
		const services = await createAgentSessionServices({
			cwd,
			agentDir,
			settingsManager: runtimeSettingsManager,
			...(bareModelRuntime ? { modelRuntime: bareModelRuntime } : {}),
			modelRuntimeSignal: AbortSignal.timeout(15_000),
			extensionFlagValues: parsed.unknownFlags,
			resourceLoaderReloadOptions: shouldResolveProjectTrust
				? {
						resolveProjectTrust: async ({ extensionsResult }) => {
							const trusted = await resolveProjectTrusted({
								cwd,
								trustStore,
								trustOverride: parsed.projectTrustOverride,
								defaultProjectTrust: startupSettingsManager.getDefaultProjectTrust(),
								extensionsResult,
								projectTrustContext:
									projectTrustContext ??
									createProjectTrustContext({
										cwd,
										mode: isInitialRuntime ? trustPromptMode : appMode,
										settingsManager: startupSettingsManager,
										hasUI: isInitialRuntime && trustPromptMode === "interactive",
									}),
								onExtensionError: (message) => projectTrustDiagnostics.push({ type: "warning", message }),
							});
							projectTrustByCwd.set(cwd, trusted);
							return trusted;
						},
					}
				: undefined,
			resourceLoaderOptions: cliResourceLoaderOptions,
		});
		const { settingsManager, modelRuntime, resourceLoader } = services;
		const diagnostics: AgentSessionRuntimeDiagnostic[] = [
			...projectTrustDiagnostics,
			...services.diagnostics,
			...collectSettingsDiagnostics(settingsManager),
			...resourceLoader.getExtensions().errors.map(({ path, error }) => ({
				type: "error" as const,
				message: `Failed to load extension "${path}": ${error}`,
			})),
			...(resourceLoader.getExtensions().warnings ?? []).map(({ path, warning }) => ({
				type: "warning" as const,
				message: `Extension package "${path}": ${warning}`,
			})),
		];

		const modelPatterns = parsed.models ?? settingsManager.getEnabledModels(cwd);
		const { scopedModels, diagnostics: modelScopeDiagnostics } =
			modelPatterns && modelPatterns.length > 0
				? await resolveModelScopeWithDiagnostics(modelPatterns, modelRuntime, {
						signal: AbortSignal.timeout(15_000),
					})
				: { scopedModels: [], diagnostics: [] };
		// Returned as diagnostics instead of printed: this factory runs again on /new, /resume and /fork,
		// while the interactive TUI draws on the terminal (#11264).
		diagnostics.push(...modelScopeDiagnostics);
		const {
			options: sessionOptions,
			cliThinkingFromModel,
			diagnostics: sessionOptionDiagnostics,
		} = buildSessionOptions(
			parsed,
			scopedModels,
			sessionManager.buildSessionContext().messages.length > 0,
			modelRuntime,
			settingsManager,
			forkSnapshot,
			parsedJsonSchema,
		);
		diagnostics.push(...sessionOptionDiagnostics);

		// Propagate root CLI --tools (explicit allowlist only, never +/- modifiers) and --exclude-tools
		// restrictions monotonically to child subagents (#75).
		if (
			sessionOptions.tools &&
			sessionOptions.tools.length > 0 &&
			!sessionOptions.tools.some(isToolModifier) &&
			process.env.NYCODE_SUBAGENT_ALLOWED_TOOLS === undefined
		) {
			process.env.NYCODE_SUBAGENT_ALLOWED_TOOLS = sessionOptions.tools.join(",");
		}
		if (
			sessionOptions.excludeTools &&
			sessionOptions.excludeTools.length > 0 &&
			process.env.NYCODE_SUBAGENT_DISALLOWED_TOOLS === undefined
		) {
			process.env.NYCODE_SUBAGENT_DISALLOWED_TOOLS = sessionOptions.excludeTools.join(",");
		}

		if (parsed.apiKey) {
			if (!sessionOptions.model) {
				diagnostics.push({
					type: "error",
					message: "--api-key requires a model to be specified via --model, --provider/--model, or --models",
				});
			} else {
				await modelRuntime.setRuntimeApiKey(sessionOptions.model.provider, parsed.apiKey);
			}
		}

		const created = await createAgentSessionFromServices({
			services,
			sessionManager,
			sessionStartEvent,
			model: sessionOptions.model,
			thinkingLevel: sessionOptions.thinkingLevel,
			scopedModels: sessionOptions.scopedModels,
			tools: sessionOptions.tools,
			excludeTools: sessionOptions.excludeTools,
			noTools: sessionOptions.noTools,
			customTools: sessionOptions.customTools,
			maxBudgetUsd: sessionOptions.maxBudgetUsd,
			maxTurns: sessionOptions.maxTurns,
			fallbackModel: sessionOptions.fallbackModel,
			excludeDynamicSystemPromptSections: sessionOptions.excludeDynamicSystemPromptSections,
			outputSchema,
		});
		const cliThinkingOverride =
			parsed.thinking !== undefined ||
			cliThinkingFromModel ||
			(forkSnapshot !== undefined &&
				forkSnapshot.thinkingLevel !== "" &&
				isValidThinkingLevel(forkSnapshot.thinkingLevel));
		if (created.session.model && cliThinkingOverride) {
			created.session.setThinkingLevel(created.session.thinkingLevel);
		}
		// "Could not restore model x/y. Using a/b." is set again on /resume and /fork. As a diagnostic, every
		// mode reports it at startup and after each replacement. Without any model, the message is login
		// guidance instead: interactive mode shows it at startup, the other modes exit with it below.
		if (
			created.modelFallbackMessage &&
			(created.session.model || created.modelFallbackMessage !== formatNoModelsAvailableMessage())
		) {
			diagnostics.push({ type: "warning", message: created.modelFallbackMessage });
		}

		return {
			...created,
			services,
			diagnostics,
		};
	};
	time("createRuntime");
	const runtime = await createAgentSessionRuntime(createRuntime, {
		cwd: sessionManager.getCwd(),
		agentDir,
		sessionManager,
	});
	time("createAgentSessionRuntime");
	const { services, session, modelFallbackMessage } = runtime;
	const { settingsManager, modelRuntime, resourceLoader } = services;
	if (parsed.unknownFlags.size > 0) {
		const loadedExtensions = resourceLoader.getExtensions();
		reconcileExtensionFlags(args, parsed, loadedExtensions.extensions);
		for (const [name, val] of parsed.unknownFlags) {
			if (typeof val === "boolean") {
				loadedExtensions.runtime.flagValues.set(name, val);
			}
		}
	}
	setCapabilityOverrides(settingsManager.getTerminalCapabilityOverrides());
	applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
	configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());

	// Taking them marks them reported, so the modes do not report them again after a session replacement.
	const startupDiagnostics = deduplicateDiagnostics([
		...startupSettingsDiagnostics,
		...runtime.takeUnreportedDiagnostics(),
	]);
	const hasRuntimeErrors = runtime.diagnostics.some((diagnostic) => diagnostic.type === "error");

	if (parsed.help) {
		writeDiagnosticsToStderr(startupDiagnostics);
		const extensionFlags = resourceLoader
			.getExtensions()
			.extensions.flatMap((extension) => Array.from(extension.flags.values()));
		printHelp(extensionFlags);
		process.exit(0);
	}

	if (parsed.listModels !== undefined) {
		writeDiagnosticsToStderr(startupDiagnostics);
		const searchPattern = typeof parsed.listModels === "string" ? parsed.listModels : undefined;
		await listModels(modelRuntime, searchPattern, AbortSignal.timeout(15_000));
		process.exit(0);
	}

	// Read piped stdin content (if any) - skip for RPC mode which uses stdin for JSON-RPC
	let stdinContent: string | undefined;
	if (appMode !== "rpc" && appMode !== "acp") {
		stdinContent = await readPipedStdin();
		if (stdinContent !== undefined && appMode === "interactive") {
			appMode = "print";
		}
	}
	time("readPipedStdin");

	const { initialMessage, initialImages } = await prepareInitialMessage(parsed, stdinContent);
	time("prepareInitialMessage");
	initTheme(settingsManager.getTheme(), appMode === "interactive");
	time("initTheme");

	// Show deprecation warnings in interactive mode
	if (appMode === "interactive" && deprecationWarnings.length > 0) {
		await showDeprecationWarnings(deprecationWarnings);
	}

	time("resolveModelScope");
	if (appMode !== "interactive" || hasRuntimeErrors) {
		writeDiagnosticsToStderr(startupDiagnostics);
	}
	if (hasRuntimeErrors) {
		if (runtime.diagnostics.some((diagnostic) => diagnostic.message.includes("Failed to load extension"))) {
			console.error(chalk.yellow(EXTENSION_LOAD_FAILURE_HINT));
		}
		process.exit(1);
	}
	time("createAgentSession");

	if (appMode !== "interactive" && !session.model) {
		console.error(chalk.red(modelFallbackMessage ?? formatNoModelsAvailableMessage()));
		process.exit(1);
	}

	const startupBenchmark = isTruthyEnvFlag(process.env.NYCODE_STARTUP_BENCHMARK);
	if (startupBenchmark && appMode !== "interactive") {
		console.error(chalk.red("Error: NYCODE_STARTUP_BENCHMARK only supports interactive mode"));
		process.exit(1);
	}

	// RPC refreshes catalogs here in the background; interactive mode starts its refresh after TUI initialization.
	if (!offlineMode && (appMode === "rpc" || appMode === "acp")) {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 15_000);
		void modelRuntime
			.refresh({ signal: controller.signal })
			.catch(() => {})
			.finally(() => clearTimeout(timeout));
	}

	let bgDaemon: BgDaemonServer | undefined;
	const bgSessionFile = sessionManager.getSessionFile();
	if (process.env.NYCODE_BG_DAEMON === "1" && bgSessionFile) {
		bgDaemon = new BgDaemonServer({
			agentDir,
			id: process.env.NYCODE_BG_ID || undefined,
			name: parsed.name,
			sessionId: sessionManager.getSessionId(),
			sessionFile: bgSessionFile,
			cwd: sessionManager.getCwd(),
			version: VERSION,
			worktree: parseBgWorktreeEnv(process.env.NYCODE_BG_WORKTREE),
		});
		await bgDaemon.start();
	}

	try {
		if (appMode === "acp") {
			printTimings();
			await runAcpMode(runtime, {
				resourceLoaderOptions: cliResourceLoaderOptions,
				// Same decision as the CLI's own cwd, without a prompt: ACP has no terminal UI.
				resolveProjectTrust: (acpCwd, extensionsResult) =>
					resolveProjectTrusted({
						cwd: acpCwd,
						trustStore,
						trustOverride: parsed.projectTrustOverride,
						defaultProjectTrust: startupSettingsManager.getDefaultProjectTrust(),
						extensionsResult,
						projectTrustContext: createProjectTrustContext({
							cwd: acpCwd,
							mode: "acp",
							settingsManager: startupSettingsManager,
							hasUI: false,
						}),
					}),
			});
			await runtime.dispose();
			stopThemeWatcher();
			restoreStdout();
			return;
		}
		if (appMode === "rpc") {
			printTimings();
			await runRpcMode(runtime);
		} else if (appMode === "interactive") {
			announcePackageInstalls = false;
			const interactiveMode = new InteractiveMode(runtime, {
				migratedProviders,
				startupDiagnostics,
				// A fallback to another model is already in startupDiagnostics.
				modelFallbackMessage: startupDiagnostics.some((d) => d.message === modelFallbackMessage)
					? undefined
					: modelFallbackMessage,
				autoTrustOnReloadCwd,
				initialMessage,
				initialImages,
				initialMessages: parsed.messages,
				verbose: parsed.verbose,
				tuiMode: parsed.tuiMode,
				initialThemeSetting: parsed.useTheme,
				programResumeToken,
				programResumeFlags: parsed.resumeFlags,
			});
			if (startupBenchmark) {
				await interactiveMode.init();
				time("interactiveMode.init");
				process.stderr.write("NYCODE_STARTUP_BENCHMARK_READY\n");
				// Give the TUI's stdin handler a brief chance to consume terminal query replies
				// (Kitty keyboard protocol, device attributes, cell size) before restoring the terminal.
				await new Promise((resolve) => setTimeout(resolve, 150));
				interactiveMode.stop();
				await runtime.dispose();
				stopThemeWatcher();
				printTimings();
				if (process.stdout.writableLength > 0) {
					await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
				}
				if (process.stderr.writableLength > 0) {
					await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
				}
				return;
			}

			printTimings();
			await interactiveMode.run();
		} else {
			printTimings();
			const exitCode = await runPrintMode(runtime, {
				mode: toPrintOutputMode(appMode),
				outputFormat: parsed.outputFormat,
				jsonSchema: parsedJsonSchema,
				forwardSubagentText: parsed.forwardSubagentText,
				includeHookEvents: parsed.includeHookEvents,
				verbatimPrompts: parsed.verbatimPrompts,
				messages: parsed.messages,
				initialMessage,
				initialImages,
				outputLastMessage: parsed.outputLastMessage,
			});
			stopThemeWatcher();
			restoreStdout();
			if (exitCode !== 0) {
				process.exitCode = exitCode;
			}
			return;
		}
	} finally {
		await bgDaemon?.stop("Session exited", "exited");
	}
}

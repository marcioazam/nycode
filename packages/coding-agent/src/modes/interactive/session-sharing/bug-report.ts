import * as path from "node:path";
import { getAuthCredential } from "../../../cli/auth/auth-command.ts";
import type { AgentSession } from "../../../core/agent-session/agent-session.ts";
import {
	BUG_REPORT_CUSTOM_ENTRY_TYPE,
	type BugReportBundle,
	type BugReportSessionEntryData,
	bugReportArchiveFileName,
	collectBugReportDiagnostics,
	collectBugReportMetadata,
	writeBugReportArchive,
} from "../../../core/bug-report/bug-report.ts";
import { uploadBugReport } from "../../../core/bug-report/bug-report-upload.ts";
import { clearCrashLog, readCrashLog } from "../../../core/bug-report/crash-log.ts";
import type { KeybindingsManager } from "../../../core/keybindings/keybindings.ts";
import { getRadiusGatewayUrl, RADIUS_PROVIDER_ID } from "../../../core/providers/radius/radius.ts";
import { serializeSessionBranch } from "../../../core/session/session-export.ts";
import { isOfflineModeEnabled } from "../../../management-http/offline-mode.ts";
import { ExtensionEditorComponent } from "../components/extension-dialogs/extension-editor.ts";
import { ExtensionSelectorComponent } from "../components/extension-dialogs/extension-selector.ts";
import { BorderedLoader } from "../components/widgets/bordered-loader.ts";
import { theme } from "../theme/instance/theme-instance.ts";
import { errorMessage, type OverlayContext, restoreEditor, showOverlay } from "./flow-ui.ts";
import { createShareTrailingEntries } from "./session-share.ts";

interface BugReportContext extends OverlayContext {
	session: AgentSession;
	keybindings: KeybindingsManager;
	showStatus: (message: string) => void;
	showError: (message: string) => void;
}

interface BugReportOptions {
	hint?: string | undefined;
	includeSession: boolean;
	includeSummary: boolean;
	delivery: "upload" | "zip";
}

const DISCLAIMER =
	"This report goes to the Nycode developers (Earendil) and is not shared publicly. It includes your nycode version, operating system, the current model and provider configuration (without API keys), loaded extensions, settings, and provider error diagnostics from this session.";
const TRANSCRIPT_NOTE =
	"The transcript contains your messages, model output, tool calls and their results, including file contents and command output read during this session.";

/** Run the `/bug` flow: consent, optional summary, then upload or export. */
export async function reportBug(context: BugReportContext, initialHint?: string): Promise<void> {
	const options = await promptForOptions(context, initialHint);
	if (!options) {
		context.showStatus("Bug report cancelled");
		return;
	}
	if (options.delivery === "upload" && isOfflineModeEnabled()) {
		context.showError("Uploading bug reports requires online mode. Use Export as Zip instead.");
		return;
	}

	let summary: string | undefined;
	if (options.includeSummary) {
		const loader = showLoader(
			context,
			`Writing summary with ${context.session.model?.name ?? "the current model"}...`,
		);
		try {
			summary = await context.session.summarizeForBugReport({
				signal: loader.signal,
				...(options.hint === undefined ? {} : { hint: options.hint }),
			});
		} catch (error: unknown) {
			restoreEditor(context, loader);
			if (loader.signal.aborted) context.showStatus("Bug report cancelled");
			else context.showError(`Failed to write bug report summary: ${errorMessage(error)}`);
			return;
		}
		restoreEditor(context, loader);
		if (loader.signal.aborted) {
			context.showStatus("Bug report cancelled");
			return;
		}
	}

	let bundle: BugReportBundle;
	try {
		bundle = buildBundle(context.session, options, summary);
	} catch (error: unknown) {
		context.showError(`Failed to build bug report: ${errorMessage(error)}`);
		return;
	}

	if (options.delivery === "upload") {
		const failure = await upload(context, bundle);
		if (failure === undefined) return;
		const fallback = await choose(
			context,
			"Upload failed",
			["Export as Zip", "Cancel"],
			`${failure}\n\nExport the report as a zip archive instead?`,
		);
		if (fallback !== "Export as Zip") {
			context.showStatus("Bug report cancelled");
			return;
		}
	}
	await exportZip(context, bundle);
}

async function promptForOptions(
	context: BugReportContext,
	initialHint: string | undefined,
): Promise<BugReportOptions | undefined> {
	const hint = await input(context, "Report a bug", `${DISCLAIMER}\n\nWhat went wrong? (optional)`, initialHint);
	if (hint === null) return undefined;
	const transcript = await choose(
		context,
		"Include the session transcript?",
		["Yes, include the transcript", "No"],
		TRANSCRIPT_NOTE,
	);
	if (!transcript) return undefined;
	const includeSession = transcript !== "No";
	let includeSummary = false;
	if (!includeSession) {
		const model = context.session.model;
		const summary = await choose(
			context,
			`Attach a summary written by ${model?.name ?? "the current model"} instead?`,
			["Yes, generate a summary", "No"],
			`The transcript is sent to ${model?.provider ?? "your provider"} with your credentials and tokens. Only the generated summary is attached; the transcript stays on your machine.`,
		);
		if (!summary) return undefined;
		includeSummary = summary !== "No";
	}
	const description = hint.trim();
	const gatewayUrl = getRadiusGatewayUrl();
	const gatewayHost = gatewayUrl && URL.canParse(gatewayUrl) ? new URL(gatewayUrl).host || undefined : undefined;
	const exportNote = "Export writes a zip archive to the current directory";
	const deliveryNote = gatewayHost
		? `Upload sends the report to ${gatewayHost}. ${exportNote} instead.`
		: gatewayUrl
			? `${exportNote}; upload disabled because NYCODE_RADIUS_GATEWAY is not a valid URL.`
			: `${exportNote}; upload needs NYCODE_RADIUS_GATEWAY.`;
	const delivery = await choose(
		context,
		"Bug report",
		gatewayHost ? ["Upload Report", "Export as Zip", "Cancel"] : ["Export as Zip", "Cancel"],
		`Description: ${description || "none"}\nTranscript: ${includeSession ? "included" : "not included"}\nSummary: ${includeSummary ? `written by ${context.session.model?.name ?? "the current model"}` : "none"}\n\n${deliveryNote}`,
	);
	if (!delivery || delivery === "Cancel") return undefined;
	return {
		hint: description || undefined,
		includeSession,
		includeSummary,
		delivery: delivery === "Upload Report" ? "upload" : "zip",
	};
}

function buildBundle(session: AgentSession, options: BugReportOptions, summary: string | undefined): BugReportBundle {
	const extensions = session.resourceLoader.getExtensions();
	return {
		metadata: collectBugReportMetadata({
			sessionId: session.sessionId,
			cwd: session.sessionManager.getCwd(),
			includeSession: options.includeSession,
			includeSummary: summary !== undefined,
			messageCount: session.messages.length,
			modelRuntime: session.modelRuntime,
			thinkingLevel: session.thinkingLevel,
			extensions: extensions.extensions,
			extensionErrors: extensions.errors,
			globalSettings: session.settingsManager.getGlobalSettings(),
			projectSettings: session.settingsManager.getProjectSettings(),
			...(options.hint === undefined ? {} : { hint: options.hint }),
			...(session.model === undefined ? {} : { model: session.model }),
		}),
		diagnostics: collectBugReportDiagnostics(session.sessionManager, readCrashLog()),
		...(summary === undefined ? {} : { summary }),
		...(options.includeSession
			? {
					sessionJsonl: serializeSessionBranch(session.sessionManager, (parentId, timestamp) =>
						createShareTrailingEntries(session, parentId, timestamp),
					),
				}
			: {}),
	};
}

async function upload(context: BugReportContext, bundle: BugReportBundle): Promise<string | undefined> {
	const loader = showLoader(context, "Uploading bug report...");
	try {
		const provider = context.session.modelRuntime.getProvider(RADIUS_PROVIDER_ID);
		const token = provider
			? getAuthCredential(
					await context.session.modelRuntime.getAuth(RADIUS_PROVIDER_ID, { minOAuthValidityMs: 5 * 60_000 }),
				)
			: undefined;
		const result = await uploadBugReport(bundle, {
			signal: loader.signal,
			...(token === undefined ? {} : { token }),
		});
		restoreEditor(context, loader);
		recordInSession(context.session, bundle, { delivery: "upload" });
		context.showStatus(`Bug report uploaded. Report ID: ${result.id}`);
		return undefined;
	} catch (error: unknown) {
		restoreEditor(context, loader);
		if (loader.signal.aborted) {
			context.showStatus("Bug report cancelled");
			return undefined;
		}
		return errorMessage(error);
	}
}

async function exportZip(context: BugReportContext, bundle: BugReportBundle): Promise<void> {
	const archivePath = path.join(process.cwd(), bugReportArchiveFileName(bundle.metadata.id));
	try {
		await writeBugReportArchive(bundle, archivePath);
	} catch (error: unknown) {
		context.showError(`Failed to write bug report: ${errorMessage(error)}`);
		return;
	}
	recordInSession(context.session, bundle, { delivery: "zip", path: archivePath });
	context.showStatus(`Bug report exported to: ${archivePath}\nReport ID: ${bundle.metadata.id}`);
}

function recordInSession(
	session: AgentSession,
	bundle: BugReportBundle,
	delivery: Pick<BugReportSessionEntryData, "delivery" | "path">,
): void {
	session.sessionManager.appendCustomEntry(BUG_REPORT_CUSTOM_ENTRY_TYPE, {
		id: bundle.metadata.id,
		createdAt: bundle.metadata.createdAt,
		hint: bundle.metadata.hint,
		sessionIncluded: bundle.metadata.session.included,
		summaryIncluded: bundle.metadata.session.summaryIncluded,
		...delivery,
	} satisfies BugReportSessionEntryData);
	if (bundle.diagnostics.crashes.length > 0) clearCrashLog();
}

function input(
	context: BugReportContext,
	title: string,
	description: string,
	initialValue?: string,
): Promise<string | null> {
	return new Promise((resolve) => {
		let component: ExtensionEditorComponent;
		const finish = (value: string | null) => {
			restoreEditor(context, component);
			resolve(value);
		};
		component = new ExtensionEditorComponent(
			context.ui,
			context.keybindings,
			title,
			initialValue,
			(value) => finish(value),
			() => finish(null),
			{ description },
			context.session.settingsManager.getExternalEditorCommand(),
		);
		showOverlay(context, component);
	});
}

function choose(
	context: BugReportContext,
	title: string,
	options: string[],
	description?: string,
): Promise<string | undefined> {
	return new Promise((resolve) => {
		let component: ExtensionSelectorComponent;
		const finish = (value?: string) => {
			restoreEditor(context, component);
			resolve(value);
		};
		component = new ExtensionSelectorComponent(title, options, finish, () => finish(), {
			tui: context.ui,
			...(description === undefined ? {} : { description }),
		});
		showOverlay(context, component);
	});
}

function showLoader(context: BugReportContext, message: string): BorderedLoader {
	const loader = new BorderedLoader(context.ui, theme, message);
	showOverlay(context, loader);
	return loader;
}

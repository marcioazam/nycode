import { spawn, spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { hyperlink } from "@nycode/tui";
import { getAuthCredential } from "../../../cli/auth/auth-command.ts";
import { getShareViewerUrl } from "../../../config.ts";
import type { AgentSession } from "../../../core/agent-session/agent-session.ts";
import { getRadiusGatewayUrl, RADIUS_PROVIDER_ID } from "../../../core/providers/radius/radius.ts";
import { exportSessionToJsonl } from "../../../core/session/session-export.ts";
import { BorderedLoader } from "../components/widgets/bordered-loader.ts";
import { sanitizeDisplayLine } from "../mode-ui/display-text/sanitize-display-text.ts";
import { theme } from "../theme/instance/theme-instance.ts";
import { errorMessage, type OverlayContext, restoreEditor, showOverlay } from "./flow-ui.ts";

interface SessionShareContext extends OverlayContext {
	session: AgentSession;
	showStatus: (message: string) => void;
	/** For text built here around sanitized parts (the share links); see `linkTo`. */
	showTrustedStatus: (message: string) => void;
	showError: (message: string) => void;
}

/** A terminal hyperlink to a URL from outside the process (gh output, the gateway reply), sanitized first. */
function linkTo(url: string): string {
	const safe = sanitizeDisplayLine(url);
	return hyperlink(safe, safe);
}

const GH_NOT_INSTALLED = "GitHub CLI (gh) is not installed. Install it from https://cli.github.com/";

/** Trailing `nycode.share` entry carrying the system prompt and tool schemas for the session viewer. */
export function createShareTrailingEntries(
	session: AgentSession,
	parentId: string | null,
	timestamp: string,
): object[] {
	return [
		{
			type: "custom",
			customType: "nycode.share",
			id: crypto.randomUUID().slice(0, 8),
			parentId,
			timestamp,
			data: {
				systemPrompt: session.state.systemPrompt,
				tools: session.state.tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					parameters: tool.parameters,
				})),
			},
		},
	];
}

/** Export the current branch with presentation metadata for Radius. */
export function exportSessionForShare(filePath: string, session: AgentSession): void {
	exportSessionToJsonl(session.sessionManager, filePath, (parentId, timestamp) =>
		createShareTrailingEntries(session, parentId, timestamp),
	);
}

/** Share the current session through Radius, falling back to a private gist. */
export async function shareSession(context: SessionShareContext): Promise<void> {
	let tempDir: string;
	try {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-share-"));
	} catch (error: unknown) {
		// /share runs from the editor's submit handler, where a thrown error would crash nycode.
		context.showError(`Failed to export session: ${error instanceof Error ? error.message : "Unknown error"}`);
		return;
	}
	const jsonlFile = path.join(tempDir, "session.jsonl");
	const htmlFile = path.join(tempDir, "session.html");

	try {
		try {
			exportSessionForShare(jsonlFile, context.session);
		} catch (error: unknown) {
			context.showError(`Failed to export session: ${errorMessage(error)}`);
			return;
		}
		const destination = context.session.settingsManager.getSessionShareDestination();
		if (destination !== "gist") {
			if (await tryShareViaRadius(jsonlFile, context)) return;
			if (destination === "radius") {
				context.showError("Radius authentication is not configured. Run '/login radius' first.");
				return;
			}
		}

		// spawnSync does not throw when the binary is missing: it reports it in `error`.
		const authResult = spawnSync("gh", ["auth", "status"], { encoding: "utf-8" });
		if (authResult.error) {
			const missing = "code" in authResult.error && authResult.error.code === "ENOENT";
			context.showError(missing ? GH_NOT_INSTALLED : `Failed to run GitHub CLI (gh): ${authResult.error.message}`);
			return;
		}
		if (authResult.status !== 0) {
			context.showError("GitHub CLI is not logged in. Run 'gh auth login' first.");
			return;
		}

		try {
			await context.session.exportToHtml(htmlFile, {
				...(theme.name === undefined ? {} : { themeName: theme.name }),
			});
		} catch (error: unknown) {
			context.showError(`Failed to export session: ${errorMessage(error)}`);
			return;
		}
		await shareViaGist(htmlFile, context);
	} finally {
		try {
			fs.rmSync(tempDir, { recursive: true, force: true });
		} catch {
			// Best-effort cleanup of a temp directory: a failure must not replace the share result.
		}
	}
}

/** The Radius reply is untrusted wire input: accept only a non-empty string URL and a string error. */
function readArtifactReply(json: unknown): { url: string | undefined; error: string | undefined } {
	const reply: object = typeof json === "object" && json !== null ? json : {};
	const artifact: object =
		"artifact" in reply && typeof reply.artifact === "object" && reply.artifact !== null ? reply.artifact : {};
	const url =
		"canonical_url" in artifact && typeof artifact.canonical_url === "string" && artifact.canonical_url !== ""
			? artifact.canonical_url
			: undefined;
	const error = "error" in reply && typeof reply.error === "string" ? reply.error : undefined;
	return { url, error };
}

async function tryShareViaRadius(tmpFile: string, context: SessionShareContext): Promise<boolean> {
	const provider = context.session.modelRuntime.getProvider(RADIUS_PROVIDER_ID);
	const gateway = getRadiusGatewayUrl();
	if (!provider || !gateway) return false;

	let token: string | undefined;
	try {
		token = getAuthCredential(
			await context.session.modelRuntime.getAuth(RADIUS_PROVIDER_ID, { minOAuthValidityMs: 5 * 60_000 }),
		);
	} catch (error: unknown) {
		context.showError(`Radius authentication failed: ${errorMessage(error)}`);
		return true;
	}
	if (!token) return false;

	const loader = new BorderedLoader(context.ui, theme, "Uploading to Radius...");
	showOverlay(context, loader);
	loader.onAbort = () => {
		restoreEditor(context, loader);
		context.showStatus("Share cancelled");
	};

	try {
		const body = fs.readFileSync(tmpFile);
		const url = new URL("/v1/artifacts", gateway);
		url.searchParams.set("visibility", "organization");
		url.searchParams.set("title", "Nycode session");
		const response = await fetch(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/x-ndjson",
				"Content-Length": String(body.byteLength),
			},
			body,
			signal: loader.signal,
		});
		if (loader.signal.aborted) return true;
		const reply = readArtifactReply(await response.json().catch(() => null));
		if (loader.signal.aborted) return true;
		restoreEditor(context, loader);
		if (!response.ok || reply.url === undefined) {
			context.showError(
				`Failed to upload Radius artifact: ${reply.error || response.statusText || response.status}`,
			);
			return true;
		}
		context.showTrustedStatus(`Share URL: ${linkTo(reply.url)}`);
		return true;
	} catch (error: unknown) {
		if (!loader.signal.aborted) {
			restoreEditor(context, loader);
			context.showError(`Failed to upload Radius artifact: ${errorMessage(error)}`);
		}
		return true;
	}
}

async function shareViaGist(tmpFile: string, context: SessionShareContext): Promise<void> {
	const loader = new BorderedLoader(context.ui, theme, "Creating gist...");
	showOverlay(context, loader);

	let proc: ReturnType<typeof spawn> | null = null;
	loader.onAbort = () => {
		proc?.kill();
		restoreEditor(context, loader);
		context.showStatus("Share cancelled");
	};

	try {
		const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
			proc = spawn("gh", ["gist", "create", "--public=false", tmpFile]);
			let stdout = "";
			let stderr = "";
			proc.stdout?.on("data", (data) => {
				stdout += data.toString();
			});
			proc.stderr?.on("data", (data) => {
				stderr += data.toString();
			});
			// A failed spawn emits 'error' and may never emit 'close'; without a listener it crashes Nycode.
			proc.on("error", (error) => resolve({ stdout, stderr: stderr || error.message, code: null }));
			proc.on("close", (code) => resolve({ stdout, stderr, code }));
		});

		if (loader.signal.aborted) return;
		restoreEditor(context, loader);

		if (result.code !== 0) {
			context.showError(`Failed to create gist: ${result.stderr.trim() || "Unknown error"}`);
			return;
		}

		const gistUrl = result.stdout.trim();
		const gistId = gistUrl.split("/").pop();
		if (!gistId) {
			context.showError("Failed to parse gist ID from gh output");
			return;
		}

		const previewUrl = getShareViewerUrl(gistId);
		const gistLine = `Gist: ${linkTo(gistUrl)}`;
		context.showTrustedStatus(
			previewUrl
				? `Share URL: ${linkTo(previewUrl)}\n${gistLine}`
				: `${gistLine}\nSet NYCODE_SHARE_VIEWER_URL to also get a viewer link.`,
		);
	} catch (error: unknown) {
		if (!loader.signal.aborted) {
			restoreEditor(context, loader);
			context.showError(`Failed to create gist: ${errorMessage(error)}`);
		}
	}
}

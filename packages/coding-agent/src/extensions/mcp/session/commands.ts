/**
 * Registers the `/mcp` slash command, argument completions, plain-text status formatting, and subcommands.
 */

import { resolve } from "node:path";
import { getAgentDir } from "../../../config.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../../core/extensions/types.ts";
import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";
import type { McpSignInPrompt } from "../oauth/oauth.ts";
import { isMcpToolModelVisible } from "../tools.ts";
import { type McpUi, showMcpManager } from "../ui.ts";
import { describeState, exposureOf, isEnabled, type McpServer, usesOAuth } from "./state.ts";

const MCP_USAGE = "Usage: /mcp, /mcp login [server], /mcp logout [server], /mcp reconnect [server]";
const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/[\t\n]+/g, " ");

export interface McpCommandDeps {
	nycode: ExtensionAPI;
	getServers: () => readonly McpServer[];
	findServer: (name: string) => McpServer | undefined;
	getConfigErrors: () => readonly string[];
	getOverridden: () => readonly string[];
	getPending: () => Promise<unknown> | undefined;
	getSessionSignal: () => AbortSignal;
	openUrl: (url: string) => void;
	signIn: (server: McpServer, prompt: McpSignInPrompt, cancel?: AbortSignal) => Promise<string | undefined>;
	signOut: (server: McpServer) => Promise<boolean>;
	reconnect: (server: McpServer) => Promise<string | undefined>;
	ensureDiscoveryActive: (ctx: ExtensionContext) => void;
	manage: (ui: McpUi, ctx: ExtensionContext) => Promise<void>;
	signInWithUi: (ui: McpUi, server: McpServer) => Promise<string | undefined>;
}

export function registerMcpCommand(deps: McpCommandDeps): void {
	const {
		nycode,
		getServers,
		findServer,
		getConfigErrors,
		getOverridden,
		getPending,
		getSessionSignal,
		openUrl,
		signIn,
		signOut,
		reconnect,
		ensureDiscoveryActive,
		manage,
		signInWithUi,
	} = deps;

	const formatStatus = (): string => {
		const servers = getServers();
		const configErrors = getConfigErrors();
		const overridden = getOverridden();
		if (servers.length === 0 && configErrors.length === 0 && overridden.length === 0) {
			return `No MCP servers configured. Add them to ${resolve(getAgentDir(), "mcp.json")} or .nycode/mcp.json.`;
		}
		const lines = servers.map((server) => {
			const name = safeLine(server.entry.name);
			const exposure = exposureOf(server.entry);
			const connection = server.connection;
			if (connection?.state === "needs-auth") return `${name}: needs sign-in, run /mcp login ${name} (${exposure})`;
			const tools =
				connection?.state === "connected" ? `, ${connection.tools.filter(isMcpToolModelVisible).length} tools` : "";
			const state = !isEnabled(server)
				? "disabled"
				: connection?.state === "disconnected"
					? "disconnected, reconnects on next call"
					: (connection?.state ?? "starting");
			const error =
				connection?.error && connection.state !== "connected"
					? `\n    ${sanitizarTextoPlano(connection.error).split("\n").join("\n    ")}`
					: "";
			return `${name}: ${state}${tools} (${exposure})${error}`;
		});
		for (const error of configErrors) lines.push(`config error: ${sanitizarTextoPlano(error)}`);
		for (const line of overridden) lines.push(`overridden: ${sanitizarTextoPlano(line)}`);
		return lines.join("\n");
	};

	/** Resolve the server for a subcommand, asking when the name is omitted and ambiguous. */
	const pickServer = async (
		name: string | undefined,
		ctx: ExtensionCommandContext,
		pickOptions: {
			eligible: (server: McpServer) => boolean;
			preferred: (server: McpServer) => boolean;
			none: string;
		},
	): Promise<McpServer | undefined> => {
		if (name) {
			const server = findServer(name);
			if (!server) ctx.ui.notify(`No MCP server named "${safeLine(name)}".`, "error");
			else if (!pickOptions.eligible(server)) ctx.ui.notify(pickOptions.none, "error");
			return server && pickOptions.eligible(server) ? server : undefined;
		}
		const candidates = getServers().filter(pickOptions.eligible);
		if (candidates.length === 0) {
			ctx.ui.notify(pickOptions.none, "info");
			return undefined;
		}
		const preferred = candidates.filter(pickOptions.preferred);
		if (candidates.length === 1) return candidates[0];
		if (preferred.length === 1) return preferred[0];
		const choice = await ctx.ui.select(
			"MCP server",
			candidates.map((server) => server.entry.name),
		);
		return candidates.find((server) => server.entry.name === choice);
	};

	const oauthPick = {
		eligible: usesOAuth,
		preferred: (server: McpServer) => server.connection?.state === "needs-auth",
		none: "No enabled MCP server uses OAuth. Only HTTP servers without an Authorization header do.",
	};

	const loginCommand = async (server: McpServer, ctx: ExtensionCommandContext) => {
		const safeName = safeLine(server.entry.name);
		if (!ctx.hasUI) {
			ctx.ui.notify(`Signing in to MCP server "${safeName}" requires interactive mode.`, "error");
			return;
		}
		const signal = getSessionSignal();
		let failure: string | undefined;
		if (ctx.mode === "tui") {
			await showMcpManager(ctx, async (ui) => {
				failure = await signInWithUi(ui, server);
			});
		} else {
			failure = await signIn(server, {
				showAuthorizationUrl: (url) => {
					ctx.ui.notify(`Sign in to MCP server "${safeName}" in your browser:\n${safeLine(url.href)}`, "info");
					openUrl(url.href);
				},
				promptForRedirectUrl: (promptSignal) =>
					ctx.ui.input(
						`Waiting for sign-in to "${safeName}". If the browser cannot reach this machine, paste the URL it was redirected to.`,
						"http://127.0.0.1:.../callback?code=...",
						{ signal: promptSignal },
					),
			});
		}
		// The session ended meanwhile, which cancelled the sign-in and made ctx stale.
		if (signal.aborted) return;
		if (failure) {
			ctx.ui.notify(sanitizarTextoPlano(failure), failure === "Sign-in cancelled." ? "info" : "error");
			return;
		}
		ensureDiscoveryActive(ctx);
		ctx.ui.notify(
			`Signed in to MCP server "${safeName}" (${server.connection?.tools.filter(isMcpToolModelVisible).length ?? 0} tools).`,
			"info",
		);
	};

	nycode.registerCommand("mcp", {
		description: "Manage MCP servers: sign in, reconnect, enable or disable, and change exposure",
		getArgumentCompletions: (prefix) => {
			const [action, server, ...rest] = prefix.trimStart().split(/\s+/);
			if (rest.length > 0) return null;
			if (server === undefined) {
				return ["login", "logout", "reconnect"]
					.filter((item) => item.startsWith(action ?? ""))
					.map((item) => ({ value: `${item} `, label: item }));
			}
			if (action !== "login" && action !== "logout" && action !== "reconnect") return null;
			const items = getServers()
				.filter((candidate) => (action === "reconnect" ? candidate.connection !== undefined : usesOAuth(candidate)))
				.filter((candidate) => candidate.entry.name.startsWith(server))
				.map((candidate) => ({
					value: `${action} ${candidate.entry.name}`,
					label: safeLine(candidate.entry.name),
					description: safeLine(describeState(candidate)),
				}));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const [action, name, ...extra] = args.trim().split(/\s+/).filter(Boolean);
			if (action === undefined) {
				if (ctx.mode === "tui") await showMcpManager(ctx, (ui) => manage(ui, ctx));
				else {
					await getPending();
					ctx.ui.notify(formatStatus(), "info");
				}
				return;
			}
			if (extra.length > 0) {
				ctx.ui.notify(MCP_USAGE, "warning");
				return;
			}
			await getPending();
			switch (action) {
				case "login": {
					const server = await pickServer(name, ctx, oauthPick);
					if (server) await loginCommand(server, ctx);
					return;
				}
				case "logout": {
					const server = await pickServer(name, ctx, oauthPick);
					if (!server) return;
					const removed = await signOut(server);
					ctx.ui.notify(
						removed
							? `Signed out of MCP server "${safeLine(server.entry.name)}".`
							: `No stored credentials for MCP server "${safeLine(server.entry.name)}".`,
						"info",
					);
					return;
				}
				case "reconnect": {
					const server = await pickServer(name, ctx, {
						eligible: (candidate) => candidate.connection !== undefined,
						preferred: (candidate) =>
							candidate.connection?.state === "failed" || candidate.connection?.state === "disconnected",
						none: "No enabled MCP server to reconnect.",
					});
					if (!server) return;
					const failure = await reconnect(server);
					if (failure) ctx.ui.notify(sanitizarTextoPlano(failure), "error");
					else {
						ensureDiscoveryActive(ctx);
						ctx.ui.notify(
							`Reconnected to MCP server "${safeLine(server.entry.name)}" (${safeLine(describeState(server))}).`,
							"info",
						);
					}
					return;
				}
				default:
					ctx.ui.notify(MCP_USAGE, "warning");
			}
		},
	});
}

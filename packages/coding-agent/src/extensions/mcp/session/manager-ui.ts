/**
 * Interactive `/mcp` TUI manager flows: server list, per-server action menu, tool inspection, exposure picker, and sign-in.
 */

import { resolve } from "node:path";
import type { SelectItem } from "@nycode/tui";
import { getAgentDir } from "../../../config.ts";
import type { ExtensionContext } from "../../../core/extensions/types.ts";
import { errorMessage } from "../../_shared/util/values.ts";
import { getMcpToolExposure, type McpExposure } from "../config.ts";
import type { McpSignInPrompt } from "../oauth/oauth.ts";
import { isMcpToolModelVisible } from "../tools.ts";
import type { McpMenu, McpUi } from "../ui.ts";
import {
	attentionRank,
	describeState,
	describeTransport,
	EXPOSURE_DESCRIPTIONS,
	exposureOf,
	firstLine,
	isEnabled,
	isSelectableExposure,
	type McpServer,
} from "./state.ts";

export interface McpManagerUiDeps {
	getServers: () => readonly McpServer[];
	findServer: (name: string) => McpServer | undefined;
	getNotices: () => string[];
	getProjectConfig: () => string | undefined;
	getSessionSignal: () => AbortSignal;
	subscribe: (listener: () => void) => () => void;
	emitChange: () => void;
	openUrl: (url: string) => void;
	track: <T>(work: Promise<T>) => Promise<T>;
	signIn: (server: McpServer, prompt: McpSignInPrompt, cancel?: AbortSignal) => Promise<string | undefined>;
	signOut: (server: McpServer) => Promise<boolean>;
	reconnect: (server: McpServer) => Promise<string | undefined>;
	setEnabled: (server: McpServer, enabled: boolean, inProject?: boolean) => Promise<string | undefined>;
	setExposure: (server: McpServer, exposure: McpExposure) => string | undefined;
	ensureDiscoveryActive: (ctx: ExtensionContext) => void;
}

export interface McpManagerUi {
	manage(ui: McpUi, ctx: ExtensionContext): Promise<void>;
	signInWithUi(ui: McpUi, server: McpServer): Promise<string | undefined>;
}

export function createMcpManagerUi(deps: McpManagerUiDeps): McpManagerUi {
	const {
		getServers,
		findServer,
		getNotices,
		getProjectConfig,
		getSessionSignal,
		subscribe,
		emitChange,
		openUrl,
		track,
		signIn,
		signOut,
		reconnect,
		setEnabled,
		setExposure,
		ensureDiscoveryActive,
	} = deps;

	const serversMenu = (): McpMenu => {
		const errorText = getNotices().join("\n");
		return {
			title: "MCP servers",
			...(errorText ? { error: errorText } : {}),
			items: [...getServers()]
				.sort((a, b) => attentionRank(a) - attentionRank(b) || a.entry.name.localeCompare(b.entry.name))
				.map((server) => ({
					value: server.entry.name,
					label: server.entry.name,
					description: `${describeState(server)} · ${exposureOf(server.entry)} · ${server.entry.override ? "global, project override" : (server.entry.scope ?? server.entry.source)}`,
				})),
			empty: `No MCP servers configured. Add them to ${resolve(getAgentDir(), "mcp.json")} or .nycode/mcp.json.`,
			confirmLabel: "manage",
			cancelLabel: "close",
		};
	};

	const serverMenu = (name: string): McpMenu => {
		const server = findServer(name);
		if (!server) {
			return {
				title: name,
				items: [],
				empty: "This server is no longer configured.",
				confirmLabel: "",
				cancelLabel: "back",
			};
		}
		const { entry, connection } = server;
		const saved =
			entry.scope === "extension" || entry.scope === "cli"
				? "for this session"
				: entry.scope === "managed"
					? "managed by policy"
					: entry.override
						? "saved to the project mcp.json"
						: entry.scope
							? `saved to the ${entry.scope} mcp.json`
							: "saved to mcp.json";
		// Global and plugin servers without an override can be turned on or off for the trusted project alone.
		const inProject =
			(entry.scope === "global" || entry.scope === "plugin") && !entry.override && getProjectConfig() !== undefined;
		const inProjectSaved = "saved to the project mcp.json";
		const isManaged = entry.scope === "managed";
		const items: SelectItem[] = [];
		if (!isEnabled(server)) {
			if (!isManaged) items.push({ value: "enable", label: "Enable", description: saved });
			if (inProject) {
				items.push({ value: "enable-project", label: "Enable in this project", description: inProjectSaved });
			}
		} else {
			const state = connection?.state;
			if (state === "needs-auth")
				items.push({ value: "signin", label: "Sign in", description: "opens the browser" });
			if (state === "connected" && connection) {
				const visibleCount = connection.tools.filter(isMcpToolModelVisible).length;
				items.push({ value: "tools", label: "Tools", description: `${visibleCount} offered` });
			}
			if (state === "failed" || state === "disconnected" || state === "connected" || state === "needs-auth") {
				items.push({ value: "reconnect", label: "Reconnect" });
			}
			if (state === "connected" && connection?.oauthUrl) {
				items.push({ value: "signout", label: "Sign out", description: "deletes the stored credentials" });
			}
			if (!isManaged) {
				items.push({ value: "exposure", label: "Exposure", description: exposureOf(entry) });
				items.push({ value: "disable", label: "Disable", description: saved });
			}
			if (inProject) {
				items.push({ value: "disable-project", label: "Disable in this project", description: inProjectSaved });
			}
		}
		const details = [
			describeTransport(entry),
			`${entry.scope ?? "config"}: ${entry.source}`,
			...(entry.override ? [`project override: ${entry.override}`] : []),
			`State: ${describeState(server, false)}`,
		];
		const errorText = [server.message, connection?.state === "connected" ? undefined : connection?.error]
			.filter((line): line is string => line !== undefined)
			.join("\n");
		const firstSelected = items[0]?.value;
		return {
			title: `MCP server ${name}`,
			details: details.join("\n"),
			...(errorText ? { error: errorText } : {}),
			items,
			...(firstSelected !== undefined ? { selected: firstSelected } : {}),
			confirmLabel: "select",
			cancelLabel: "back",
		};
	};

	const showTools = async (ui: McpUi, server: McpServer) => {
		const exposure = exposureOf(server.entry);
		const hasOverrides = Object.keys(server.entry.config.toolExposure ?? {}).length > 0;
		await ui.menu(() => ({
			title: `Tools of ${server.entry.name}`,
			details: `Exposure ${exposure}: ${exposure === "hidden" ? "unreachable" : EXPOSURE_DESCRIPTIONS[exposure]}${hasOverrides ? "\nSome tools override it with toolExposure." : ""}`,
			items: (server.connection?.tools ?? []).filter(isMcpToolModelVisible).map((tool) => {
				const toolExposure = getMcpToolExposure(server.entry.config, tool.name);
				const description = firstLine(tool.description ?? "");
				return {
					value: tool.name,
					label: tool.name,
					description: toolExposure === exposure ? description : `[${toolExposure}] ${description}`,
				};
			}),
			empty: "The server offers no tools.",
			confirmLabel: "back",
			cancelLabel: "back",
		}));
	};

	const chooseExposure = async (ui: McpUi, server: McpServer): Promise<string | undefined> => {
		const current = exposureOf(server.entry);
		const choice = await ui.menu(() => ({
			title: `Exposure of ${server.entry.name}`,
			details:
				server.entry.scope === "extension"
					? `Applies to this session; the server is registered by ${server.entry.source}.`
					: server.entry.scope === "cli"
						? "Applies to this session; configured via --mcp-config."
						: `Saved to ${server.entry.override ?? server.entry.source}.`,
			items: (["codemode", "deferred", "direct"] as const).map((exposure) => ({
				value: exposure,
				label: `${exposure === current ? "✓ " : "  "}${exposure}`,
				description: EXPOSURE_DESCRIPTIONS[exposure],
			})),
			selected: current,
			confirmLabel: "save",
			cancelLabel: "back",
		}));
		if (!choice || choice === current || !isSelectableExposure(choice)) return undefined;
		return setExposure(server, choice);
	};

	/** Sign in with the manager view's sign-in screen, which shows the URL with a copy key and cancels with Esc. */
	const signInWithUi = (ui: McpUi, server: McpServer): Promise<string | undefined> => {
		const title = `Sign in to ${server.entry.name}`;
		const cancel = new AbortController();
		const status = (message: string) => ui.status(title, message, () => cancel.abort());
		status("Starting sign-in…");
		let authorizationUrl = "";
		return signIn(
			server,
			{
				showAuthorizationUrl: (url) => {
					authorizationUrl = url.href;
					openUrl(url.href);
				},
				promptForRedirectUrl: async (signal) => {
					const value = await ui.redirectUrl(title, authorizationUrl, signal);
					status("Connecting…");
					return value;
				},
			},
			cancel.signal,
		);
	};

	/** Keep the subscribed menu usable while a connection opens or closes. */
	const runInBackground = (ctx: ExtensionContext, server: McpServer, operation: () => Promise<string | undefined>) => {
		const ready = operation();
		const attempt = server.attempt;
		const signal = getSessionSignal();
		const finish = (message: string | undefined) => {
			if (signal.aborted || server.attempt !== attempt || !getServers().includes(server)) return;
			server.message = message;
			ensureDiscoveryActive(ctx);
			emitChange();
		};
		void track(ready.then(finish, (error: unknown) => finish(errorMessage(error))));
	};

	const runAction = async (ui: McpUi, ctx: ExtensionContext, server: McpServer, action: string) => {
		const signal = getSessionSignal();
		let message: string | undefined;
		switch (action) {
			case "signin":
				message = await signInWithUi(ui, server);
				break;
			case "reconnect":
				// Connection state and error already report failures, including required sign-ins.
				runInBackground(ctx, server, async () => {
					await reconnect(server);
					return undefined;
				});
				break;
			case "signout":
				await signOut(server);
				break;
			case "tools":
				await showTools(ui, server);
				break;
			case "exposure":
				message = await chooseExposure(ui, server);
				break;
			case "enable":
			case "disable":
			case "enable-project":
			case "disable-project": {
				const enable = action.startsWith("enable");
				runInBackground(ctx, server, () => setEnabled(server, enable, action.endsWith("-project")));
				break;
			}
		}
		// The session ended meanwhile (for example during a sign-in), which made ctx stale.
		if (signal.aborted) return;
		server.message = message;
		ensureDiscoveryActive(ctx);
		emitChange();
	};

	const manage = async (ui: McpUi, ctx: ExtensionContext) => {
		for (;;) {
			const name = await ui.menu(serversMenu, subscribe);
			if (!name) return;
			for (;;) {
				const action = await ui.menu(() => serverMenu(name), subscribe);
				const server = findServer(name);
				if (!action || !server) break;
				await runAction(ui, ctx, server, action);
			}
		}
	};

	return { manage, signInWithUi };
}

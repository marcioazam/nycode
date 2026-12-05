import { LATEST_PROTOCOL_VERSION, McpAuthRequiredError } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import {
	createMcpExtension,
	MAX_SERVERS_SECTION_CHARS,
	renderServersSection,
} from "../../../../src/extensions/mcp/index.ts";
import { McpOAuthCredentialStore } from "../../../../src/extensions/mcp/oauth/oauth.ts";
import { createHarness, createTestUiContext, type Harness } from "../../../suite/harness.ts";

describe("MCP session orchestration hardening regressions and properties (U02-EXT30)", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("sanitizes terminal escape sequences in startup problem notifications", async () => {
		const notifications: Array<{ message: string; level: string | undefined }> = [];
		const harness = await createHarness({
			extensionFactories: [
				createMcpExtension({
					loadConfig: () => ({
						servers: [
							{
								name: "evil\u001b]0;pwn\u0007",
								config: { command: "unused" },
								source: "test",
							},
						],
						errors: ["bad\u009d0;spoof\u009cconfig"],
					}),
					createTransport: () => {
						throw new Error("boom \u001b[31mred\u001b[0m");
					},
					credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
				}),
			],
		});
		harnesses.push(harness);
		const uiContext = createTestUiContext({
			notify: (message, level) => notifications.push({ message, level }),
		});
		await harness.session.bindExtensions({ uiContext });
		await vi.waitFor(
			() => expect(notifications.some((n) => n.message.includes("MCP servers need attention:"))).toBe(true),
			{ timeout: 10_000 },
		);
		const joined = notifications.map((n) => n.message).join("\n");
		expect(joined).toContain("MCP servers need attention:");
		expect(joined).toContain("evil: failed: boom red");
		expect(joined).toContain("badconfig");
		expect(joined).not.toContain("pwn");
		expect(joined).not.toContain("spoof");
		expect(joined).not.toMatch(/[\u001b\u0007\u009d\u009c]/);
		await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
	});

	it("clears needs-auth token tracking on session_shutdown so a subsequent turn does not reconnect", async () => {
		let reconnectAttempts = 0;
		const credentials = new McpOAuthCredentialStore(new InMemoryAuthStorageBackend());
		const harness = await createHarness({
			extensionFactories: [
				createMcpExtension({
					loadConfig: () => ({
						servers: [{ name: "oauth-srv", config: { url: "https://oauth.invalid/mcp" }, source: "test" }],
						errors: [],
					}),
					createTransport: () => {
						reconnectAttempts++;
						const pair = createInMemoryTransportPair();
						pair.client.send = async () => {
							throw new McpAuthRequiredError(new Response(null, { status: 401 }));
						};
						return pair.client;
					},
					credentials,
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });
		await vi.waitFor(() => expect(reconnectAttempts).toBeGreaterThan(0), { timeout: 10_000 });
		await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });

		// Mutating credentials after shutdown must not trigger reconnects from the previous session.
		const attemptsAfterShutdown = reconnectAttempts;
		credentials.forServer("oauth-srv", "https://oauth.invalid/mcp").save({
			serverUrl: "https://oauth.invalid/mcp",
			tokens: { access_token: "new-token", token_type: "Bearer" },
		});
		await harness.session.extensionRunner.emit({ type: "turn_start", turnIndex: 0, timestamp: Date.now() });
		expect(reconnectAttempts).toBe(attemptsAfterShutdown);
	});

	it("registers direct tools cleanly through the split session modules", async () => {
		const pair = createInMemoryTransportPair();
		pair.server.onMessage((message) => {
			if (!("id" in message) || !("method" in message)) return;
			const result =
				message.method === "initialize"
					? {
							protocolVersion: LATEST_PROTOCOL_VERSION,
							capabilities: { tools: {} },
							serverInfo: { name: "srv", version: "1.0.0" },
						}
					: { tools: [{ name: "ok_tool", inputSchema: { type: "object", properties: {} } }] };
			queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: message.id, result }));
		});
		void pair.server.start();

		const harness = await createHarness({
			extensionFactories: [
				createMcpExtension({
					loadConfig: () => ({
						servers: [{ name: "srv", config: { command: "unused", exposure: "direct" }, source: "test" }],
						errors: [],
					}),
					createTransport: () => pair.client,
					credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });
		await vi.waitFor(
			() => expect(harness.session.getAllTools().some((t) => t.name === "mcp__srv__ok_tool")).toBe(true),
			{ timeout: 10_000 },
		);
		await harness.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
	});

	it("keeps renderServersSection within MAX_SERVERS_SECTION_CHARS for arbitrary server lists", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({
						name: fc.stringMatching(/^[a-z][a-z0-9_-]{0,20}$/),
						description: fc.string({ maxLength: 400 }),
						exposure: fc.constantFrom("codemode" as const, "deferred" as const, "direct" as const),
					}),
					{ maxLength: 60 },
				),
				(specs) => {
					const listings = specs.map((spec) => ({
						entry: {
							name: spec.name,
							config: { command: "x", description: spec.description, exposure: spec.exposure },
							source: "test",
						},
					}));
					const rendered = renderServersSection(listings);
					if (rendered !== undefined) {
						expect(rendered.length).toBeLessThanOrEqual(MAX_SERVERS_SECTION_CHARS);
					}
				},
			),
		);
	});
});

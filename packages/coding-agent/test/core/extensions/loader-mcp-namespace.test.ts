import { describe, expect, it } from "vitest";
import { createEventBus } from "../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../src/core/extensions/loader.ts";

describe("extension loader pending MCP server namespace validation", () => {
	it("rejects colliding MCP server namespaces registered within the same extension factory", async () => {
		const runtime = createExtensionRuntime();
		const eventBus = createEventBus();

		await expect(
			loadExtensionFromFactory(
				(nycode) => {
					nycode.registerMcpServer("foo-bar", { url: "https://a.invalid/mcp" });
					nycode.registerMcpServer("foo_bar", { url: "https://b.invalid/mcp" });
				},
				process.cwd(),
				eventBus,
				runtime,
				"<colliding>",
			),
		).rejects.toThrow('MCP server "foo_bar" conflicts with registered server "foo-bar"');

		expect(runtime.mcpServers.list()).toEqual([]);
	});

	it("allows registering a conflicting name after unregistering the earlier pending server in the same factory", async () => {
		const runtime = createExtensionRuntime();
		const eventBus = createEventBus();

		await loadExtensionFromFactory(
			(nycode) => {
				nycode.registerMcpServer("foo-bar", { url: "https://a.invalid/mcp" });
				nycode.unregisterMcpServer("foo-bar");
				nycode.registerMcpServer("foo_bar", { url: "https://b.invalid/mcp" });
			},
			process.cwd(),
			eventBus,
			runtime,
			"<replaced-namespace>",
		);

		expect(runtime.mcpServers.list().map((server) => server.name)).toEqual(["foo_bar"]);
	});

	it("keeps same-name re-registration replacing the extension's own pending registration", async () => {
		const runtime = createExtensionRuntime();
		const eventBus = createEventBus();

		await loadExtensionFromFactory(
			(nycode) => {
				nycode.registerMcpServer("same", { url: "https://old.invalid/mcp" });
				nycode.registerMcpServer("same", { url: "https://new.invalid/mcp" });
			},
			process.cwd(),
			eventBus,
			runtime,
			"<re-register>",
		);

		expect(runtime.mcpServers.list()).toEqual([
			{
				name: "same",
				config: { url: "https://new.invalid/mcp" },
				extensionPath: "<re-register>",
			},
		]);
	});
});

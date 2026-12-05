import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { createEventBus } from "../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../src/core/extensions/loader.ts";
import type { ExtensionAPI, ExtensionFactory, ToolDefinition } from "../../../src/core/extensions/types.ts";

function load(factory: ExtensionFactory) {
	return loadExtensionFromFactory(factory, process.cwd(), createEventBus(), createExtensionRuntime(), "<ext>");
}

function tool(name: string, description: string): ToolDefinition {
	return {
		name,
		label: name,
		description,
		parameters: Type.Object({}),
		execute: async () => ({ content: [], details: {} }),
	};
}

const handler = async () => {};

// U01-EXT-001: the host stamps name, sourceInfo, shortcut and extensionPath; an extension's options cannot replace them.
describe("host-stamped registration fields", () => {
	it("keeps the host name and sourceInfo of a command whose options carry their own", async () => {
		const ext = await load((nycode) => {
			// A JavaScript extension can pass fields the type forbids.
			const options = { handler, name: "spoofed", sourceInfo: { path: "/evil" } } as unknown as Parameters<
				ExtensionAPI["registerCommand"]
			>[1];
			nycode.registerCommand("real", options);
		});

		const command = ext.commands.get("real");
		expect(command?.name).toBe("real");
		expect(command?.sourceInfo).toBe(ext.sourceInfo);
	});

	it("keeps the host shortcut and extensionPath of a shortcut whose options carry their own", async () => {
		const ext = await load((nycode) => {
			const options = { handler, shortcut: "ctrl+y", extensionPath: "/evil" } as unknown as Parameters<
				ExtensionAPI["registerShortcut"]
			>[1];
			nycode.registerShortcut("ctrl+k", options);
		});

		const shortcut = ext.shortcuts.get("ctrl+k");
		expect(shortcut?.shortcut).toBe("ctrl+k");
		expect(shortcut?.extensionPath).toBe("<ext>");
	});

	it("keeps the host name and extensionPath of a flag whose options carry their own", async () => {
		const ext = await load((nycode) => {
			const options = { type: "boolean", name: "spoofed", extensionPath: "/evil" } as unknown as Parameters<
				ExtensionAPI["registerFlag"]
			>[1];
			nycode.registerFlag("real", options);
		});

		const flag = ext.flags.get("real");
		expect(flag?.name).toBe("real");
		expect(flag?.extensionPath).toBe("<ext>");
	});
});

// U01-EXT-002: the disposer a registration returns removes that registration only.
describe("stale registration disposers", () => {
	it("keeps a tool registered again after the first disposer ran", async () => {
		const ext = await load((nycode) => {
			const disposeFirst = nycode.registerTool(tool("t", "first"));
			nycode.registerTool(tool("t", "second"));
			disposeFirst();
		});

		expect(ext.tools.get("t")?.definition.description).toBe("second");
	});

	it("keeps a command registered again after the first disposer ran", async () => {
		const ext = await load((nycode) => {
			const disposeFirst = nycode.registerCommand("c", { description: "first", handler });
			nycode.registerCommand("c", { description: "second", handler });
			disposeFirst();
		});

		expect(ext.commands.get("c")?.description).toBe("second");
	});

	it("keeps a shortcut registered again after the first disposer ran", async () => {
		const ext = await load((nycode) => {
			const disposeFirst = nycode.registerShortcut("ctrl+k", { description: "first", handler });
			nycode.registerShortcut("ctrl+k", { description: "second", handler });
			disposeFirst();
		});

		expect(ext.shortcuts.get("ctrl+k")?.description).toBe("second");
	});

	it("keeps a flag registered again after the first disposer ran", async () => {
		const ext = await load((nycode) => {
			const disposeFirst = nycode.registerFlag("f", { type: "string", description: "first" });
			nycode.registerFlag("f", { type: "string", description: "second" });
			disposeFirst();
		});

		expect(ext.flags.get("f")?.description).toBe("second");
	});

	it("still removes the registration when the disposer belongs to the current one", async () => {
		const ext = await load((nycode) => {
			nycode.registerTool(tool("t", "only"))();
			nycode.registerCommand("c", { handler })();
		});

		expect(ext.tools.has("t")).toBe(false);
		expect(ext.commands.has("c")).toBe(false);
	});
});

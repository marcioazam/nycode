import { type JsonRpcMessage, LATEST_PROTOCOL_VERSION, McpConnectionClosedError } from "@nycode/mcp";
import { McpOAuthAuthorizationRequiredError } from "@nycode/mcp/oauth";
import { createInMemoryTransportPair, type InMemoryTransport } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import { McpOAuthCredentialStore, McpServerConnection } from "../../../../src/extensions/mcp/runtime/runtime.ts";

const servers: InMemoryTransport[] = [];
const connections: McpServerConnection[] = [];

/** In-memory server; `dropOn` makes the client's transport fail the first send of those methods. */
function fakeServer(methods: string[], dropOn: string[] = [], pingErrorCode?: number) {
	const pair = createInMemoryTransportPair();
	servers.push(pair.server);
	pair.server.onMessage((message) => {
		if (!("id" in message) || !("method" in message)) return;
		methods.push(message.method);
		const result =
			message.method === "initialize"
				? {
						protocolVersion: LATEST_PROTOCOL_VERSION,
						capabilities: { tools: {} },
						serverInfo: { name: "fake", version: "1" },
					}
				: message.method === "tools/list"
					? { tools: [] }
					: message.method === "ping"
						? {}
						: { content: [{ type: "text", text: "ok" }] };
		const response: JsonRpcMessage =
			message.method === "ping" && pingErrorCode !== undefined
				? { jsonrpc: "2.0", id: message.id, error: { code: pingErrorCode, message: "Method not found" } }
				: { jsonrpc: "2.0", id: message.id, result };
		queueMicrotask(() => void pair.server.send(response));
	});
	void pair.server.start();
	const dropped = new Set(dropOn);
	const send = pair.client.send.bind(pair.client);
	pair.client.send = async (message: JsonRpcMessage) => {
		if ("method" in message && dropped.delete(message.method)) {
			methods.push(`dropped:${message.method}`);
			throw new McpConnectionClosedError(`dropped ${message.method}`);
		}
		return send(message);
	};
	return pair.client;
}

function connect(transports: (() => ReturnType<typeof fakeServer>)[]) {
	let opened = 0;
	const connection = new McpServerConnection({
		entry: { name: "fake", config: { command: "unused" }, source: "test" },
		cwd: process.cwd(),
		createTransport: () => transports[opened++](),
		credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
		onTools: () => {},
	});
	connections.push(connection);
	return { connection, opened: () => opened };
}

describe("MCP ping before declaring a server down", () => {
	afterEach(async () => {
		await Promise.all(connections.splice(0).map((connection) => connection.close()));
		servers.length = 0;
	});

	it("pings the reconnected server and retries the call once when the transport dropped", async () => {
		const methods: string[] = [];
		const { connection, opened } = connect([() => fakeServer(methods, ["tools/call"]), () => fakeServer(methods)]);
		const result = await connection.callTool("echo", {}, { retryOnTransportDrop: true });
		expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
		expect(opened()).toBe(2);
		expect(methods.filter((method) => method === "ping")).toHaveLength(1);
		// Order on the second connection: handshake, ping, then the retried call.
		expect(methods.slice(-2)).toEqual(["ping", "tools/call"]);
	});

	it("surfaces the original error after one failed ping and does not loop", async () => {
		const methods: string[] = [];
		const { connection, opened } = connect([
			() => fakeServer(methods, ["tools/call"]),
			() => fakeServer(methods, ["ping"]),
			() => fakeServer(methods),
		]);
		await expect(connection.callTool("echo", {}, { retryOnTransportDrop: true })).rejects.toThrow(
			"dropped tools/call",
		);
		expect(opened()).toBe(2);
		// One ping attempt (it failed), and the call is not sent again.
		expect(methods.filter((method) => method === "dropped:ping")).toHaveLength(1);
		expect(methods.filter((method) => method === "tools/call")).toHaveLength(0);
		expect(connection.state).toBe("disconnected");
		expect(connection.error).toContain("dropped tools/call");
	});

	it("never retries a call that may have run: a mutating tool surfaces the transport error", async () => {
		const methods: string[] = [];
		const { connection, opened } = connect([() => fakeServer(methods, ["tools/call"]), () => fakeServer(methods)]);
		await expect(connection.callTool("write", {}, { retryOnTransportDrop: false })).rejects.toThrow(
			"dropped tools/call",
		);
		expect(opened()).toBe(1);
		expect(methods).not.toContain("ping");
	});

	it("keeps the sign-in state and message when the reconnect needs the user to sign in again", async () => {
		const methods: string[] = [];
		const { connection } = connect([
			() => fakeServer(methods, ["tools/call"]),
			() => {
				throw new McpOAuthAuthorizationRequiredError();
			},
		]);
		await expect(connection.callTool("echo", {}, { retryOnTransportDrop: true })).rejects.toThrow(
			'MCP server "fake" requires sign-in',
		);
		expect(connection.state).toBe("needs-auth");
		expect(connection.error).toBeUndefined();
	});

	it("treats a JSON-RPC error reply to the ping (method not found) as a live server and retries", async () => {
		const methods: string[] = [];
		const { connection, opened } = connect([
			() => fakeServer(methods, ["tools/call"]),
			() => fakeServer(methods, [], -32601),
		]);
		const result = await connection.callTool("echo", {}, { retryOnTransportDrop: true });
		expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
		expect(opened()).toBe(2);
		expect(connection.state).toBe("connected");
		expect(methods.slice(-2)).toEqual(["ping", "tools/call"]);
	});
});

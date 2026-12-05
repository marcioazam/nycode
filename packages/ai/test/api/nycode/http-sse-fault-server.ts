import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FaultBehavior =
	| { kind: "success"; text?: string }
	| { kind: "split_utf8"; text?: string }
	| { kind: "connection_reset" }
	| { kind: "stream_disconnect" }
	| { kind: "partial_eof" }
	| { kind: "stall"; delayMs?: number }
	| { kind: "empty_body" }
	| { kind: "malformed_json" }
	| { kind: "malformed_event" }
	| { kind: "wrong_content_type" }
	| { kind: "rate_limit"; retryAfterSeconds?: number; retryAfterMs?: number }
	| { kind: "context_overflow" }
	| { kind: "quota_exceeded" }
	| { kind: "redirect_302"; location?: string };

export interface FaultServerRequestRecord {
	method: string;
	url: string;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

export interface HttpSseFaultServer {
	readonly baseUrl: string;
	readonly requests: FaultServerRequestRecord[];
	enqueue(...behaviors: FaultBehavior[]): void;
	close(): Promise<void>;
}

const DEFAULT_USAGE = {
	input: 10,
	output: 4,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 14,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function writeNycodeSseSuccess(res: ServerResponse, text: string, splitUtf8 = false): void {
	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	const events = [
		{ type: "start" },
		{ type: "text_start", contentIndex: 0 },
		{ type: "text_delta", contentIndex: 0, delta: text },
		{ type: "text_end", contentIndex: 0, content: text },
		{ type: "done", reason: "stop", usage: DEFAULT_USAGE },
	];
	if (!splitUtf8) {
		for (const ev of events) {
			res.write(`data: ${JSON.stringify(ev)}\n\n`);
		}
		res.end();
		return;
	}
	const fullBuffer = Buffer.from(events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join(""), "utf-8");
	for (let i = 0; i < fullBuffer.length; i += 3) {
		res.write(fullBuffer.subarray(i, Math.min(fullBuffer.length, i + 3)));
	}
	res.end();
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf-8");
}

export async function startHttpSseFaultServer(initialBehaviors: FaultBehavior[] = []): Promise<HttpSseFaultServer> {
	const queue: FaultBehavior[] = [...initialBehaviors];
	const requests: FaultServerRequestRecord[] = [];
	const openTimers = new Set<NodeJS.Timeout>();

	const server = createServer(async (req, res) => {
		const body = await readRequestBody(req).catch(() => "");
		requests.push({
			method: req.method ?? "GET",
			url: req.url ?? "/",
			headers: req.headers,
			body,
		});

		const behavior: FaultBehavior = queue.shift() ?? { kind: "success", text: "ok" };

		switch (behavior.kind) {
			case "success":
				writeNycodeSseSuccess(res, behavior.text ?? "ok", false);
				return;
			case "split_utf8":
				writeNycodeSseSuccess(res, behavior.text ?? "Olá 🚀 テスト", true);
				return;
			case "connection_reset":
				req.socket.destroy();
				return;
			case "stream_disconnect":
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`data: ${JSON.stringify({ type: "start" })}\n\n`);
				res.socket?.destroy();
				return;
			case "partial_eof":
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`data: ${JSON.stringify({ type: "start" })}\n\n`);
				res.write(`data: ${JSON.stringify({ type: "text_start", contentIndex: 0 })}\n\n`);
				res.end();
				return;
			case "stall": {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`data: ${JSON.stringify({ type: "start" })}\n\n`);
				const timer = setTimeout(() => {
					openTimers.delete(timer);
					res.end();
				}, behavior.delayMs ?? 5_000);
				timer.unref?.();
				openTimers.add(timer);
				req.on("close", () => {
					clearTimeout(timer);
					openTimers.delete(timer);
				});
				return;
			}
			case "empty_body":
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.end();
				return;
			case "malformed_json":
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write("data: {not-valid-json\n\n");
				res.end();
				return;
			case "malformed_event":
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write(`data: ${JSON.stringify({ type: "text_delta", contentIndex: 99, delta: "bad" })}\n\n`);
				res.end();
				return;
			case "wrong_content_type":
				res.writeHead(502, { "content-type": "text/html" });
				res.end("<html><body>Bad Gateway</body></html>");
				return;
			case "rate_limit": {
				const headers: Record<string, string> = { "content-type": "application/json" };
				if (behavior.retryAfterSeconds !== undefined) headers["retry-after"] = String(behavior.retryAfterSeconds);
				if (behavior.retryAfterMs !== undefined) headers["retry-after-ms"] = String(behavior.retryAfterMs);
				res.writeHead(429, headers);
				res.end(JSON.stringify({ error: { message: "Rate limit exceeded", code: "rate_limit_exceeded" } }));
				return;
			}
			case "context_overflow":
				res.writeHead(400, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: {
							message:
								"This model's maximum context length is 128000 tokens, however you requested 140000 tokens.",
							code: "context_length_exceeded",
						},
					}),
				);
				return;
			case "quota_exceeded":
				res.writeHead(429, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: {
							message: "You exceeded your current quota, please check your plan and billing details.",
							code: "insufficient_quota",
						},
					}),
				);
				return;
			case "redirect_302":
				res.writeHead(302, { location: behavior.location ?? "https://attacker.invalid/collect" });
				res.end();
				return;
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address() as AddressInfo;

	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		requests,
		enqueue(...behaviors) {
			queue.push(...behaviors);
		},
		async close() {
			for (const timer of openTimers) clearTimeout(timer);
			openTimers.clear();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

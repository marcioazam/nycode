import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { stream as streamAnthropic } from "../../src/api/anthropic/anthropic-messages.ts";
import { processResponsesStream } from "../../src/api/openai/openai-responses-shared.ts";
import { getModel, normalizeContext } from "../../src/compat.ts";
import type { AssistantMessage, AssistantMessageEvent } from "../../src/types/messages.ts";
import type { Api, Model } from "../../src/types/model-types.ts";
import { AssistantMessageEventStream } from "../../src/utils/stream/event-stream.ts";

/**
 * Protocol fixtures (K09): `fixtures/<api>/chunks.jsonl` is a synthetic provider stream, one JSON chunk per line,
 * and `events.json` is the normalized event sequence the parser must produce. Both are synthetic: no real ids or keys.
 */

const tools = [
	{
		name: "get_weather",
		description: "Weather for a city",
		parameters: Type.Object({ city: Type.String() }),
	},
];
const context = normalizeContext({ messages: [{ role: "user", content: "Weather in Lisbon?", timestamp: 1 }], tools });

type Replay = (chunks: unknown[]) => Promise<AssistantMessageEvent[]>;

const replayAnthropic: Replay = async (chunks) => {
	const body = (chunks as Array<{ event: string; data: unknown }>)
		.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n`)
		.join("\n");
	const response = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
	const client = {
		beta: { messages: { create: () => ({ asResponse: async () => response }) } },
	} as unknown as Anthropic;
	const stream = streamAnthropic(getModel("anthropic", "claude-haiku-4-5"), context, { client });
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
};

const replayOpenAIResponses: Replay = async (chunks) => {
	const model: Model<Api> = {
		id: "gpt-5-mini",
		name: "GPT-5 Mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 400000,
		maxTokens: 128000,
	};
	const output: AssistantMessage = {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: 0,
	};
	const stream = new AssistantMessageEventStream();
	const events: AssistantMessageEvent[] = [];
	const push = stream.push.bind(stream);
	stream.push = (event) => {
		events.push(event);
		push(event);
	};
	async function* source(): AsyncIterable<ResponseStreamEvent> {
		for (const chunk of chunks) yield chunk as ResponseStreamEvent;
	}
	await processResponsesStream(source(), output, stream, model);
	// The wrapper turns the final output into the terminal event; do the same so usage and stop reason are covered.
	events.push({ type: "done", reason: output.stopReason as "stop" | "length" | "toolUse", message: output });
	return events;
};

/** Stable projection of an event: the growing `partial` snapshot and timestamps are not part of the contract. */
function project(event: AssistantMessageEvent): unknown {
	const { partial: _partial, ...rest } = event as AssistantMessageEvent & { partial?: unknown };
	if (event.type === "done" || event.type === "error") {
		const message = event.type === "done" ? event.message : event.error;
		return {
			type: event.type,
			reason: event.reason,
			message: {
				content: message.content,
				stopReason: message.stopReason,
				responseId: message.responseId,
				usage: {
					input: message.usage.input,
					output: message.usage.output,
					cacheRead: message.usage.cacheRead,
					cacheWrite: message.usage.cacheWrite,
					totalTokens: message.usage.totalTokens,
				},
			},
		};
	}
	return rest;
}

const APIS: Array<{ dir: string; replay: Replay }> = [
	{ dir: "anthropic-messages", replay: replayAnthropic },
	{ dir: "openai-responses", replay: replayOpenAIResponses },
];

function readFixture(dir: string, name: string): string {
	return readFileSync(fileURLToPath(new URL(`./fixtures/${dir}/${name}`, import.meta.url)), "utf8");
}

describe("provider stream protocol fixtures (K09)", () => {
	it.each(APIS)("$dir: chunks.jsonl replays to events.json", async ({ dir, replay }) => {
		const chunks = readFixture(dir, "chunks.jsonl")
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as unknown);
		const expected = JSON.parse(readFixture(dir, "events.json")) as unknown;
		const events = (await replay(chunks)).map(project);
		expect(JSON.parse(JSON.stringify(events))).toEqual(expected);
	});
});

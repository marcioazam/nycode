// Tracked harness setup and replies shared by the durable telemetry tests of this directory.

import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Harness, type Storage } from "@nycode/durable";
import type { InMemoryTelemetryContext } from "@nycode/telemetry";
import type { ChatSetup } from "../../support/chat-support.ts";
import { context } from "../../support/session-support.ts";

export async function openTracked(storage: Storage, setup: ChatSetup, telemetry: InMemoryTelemetryContext) {
	const harness = await Harness.open(
		storage,
		{
			models: setup.models,
			registry: setup.registry,
			settings: setup.settings,
			now: () => setup.now(),
			telemetry,
			onReport: ({ error }) => setup.reports.push(error),
		},
		context,
	);
	const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
	return { harness, root };
}

export const toolReply = (name: string, args: Record<string, string> = {}) =>
	fauxAssistantMessage([fauxToolCall(name, args, { id: "call-1" })], { stopReason: "toolUse" });

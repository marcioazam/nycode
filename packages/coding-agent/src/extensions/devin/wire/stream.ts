// The provider's `streamSimple`: maps a Nycode transcript to a Devin chat call and emits assistant events.
// Ported from an MIT-licensed Devin provider extension, see ../LICENSE.
import {
	type Api,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@nycode/ai";
import { resolveModelUid } from "../catalog/models.ts";
import { mapContextToChat } from "../context/context-map.ts";
import { streamChatEvents } from "../transport/chat-call.ts";
import { createAssistantAssembler } from "./assistant.ts";

/** Env variable that supplies a Devin session token without `/login`. */
export const DEVIN_API_KEY_ENV = "DEVIN_LLM_API_KEY";

/** Message for a stream that closed cleanly with nothing in it. */
export const EMPTY_STREAM_MESSAGE = "Devin stream ended without content";

function topPOf(model: Model<Api>, options?: SimpleStreamOptions): number | undefined {
	// samplingParams is free-form per key: the value is only trusted when it is a number.
	const value = { ...model.samplingParams, ...options?.samplingParams }.top_p;
	return typeof value === "number" ? value : undefined;
}

/** The provider's `streamSimple`: maps the transcript, calls Devin and emits Nycode assistant events. */
export function streamDevin(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();

	void (async () => {
		const assembler = createAssistantAssembler(model, stream);
		const { output } = assembler;
		try {
			const apiKey = options?.apiKey ?? process.env[DEVIN_API_KEY_ENV]?.trim();
			if (!apiKey) throw new Error(`No Devin credentials. Run /login devin, or set ${DEVIN_API_KEY_ENV}.`);
			const modelUid = resolveModelUid(model.id, model.thinkingLevelMap, options?.reasoning);
			const mapped = mapContextToChat(context);
			if (mapped.hasImages && !model.input.includes("image")) {
				throw new Error(
					`Devin model ${model.id} does not accept images; pick a model that does or remove the image.`,
				);
			}
			stream.push({ type: "start", partial: output });

			const topP = topPOf(model, options);
			for await (const event of streamChatEvents({
				apiKey,
				modelUid,
				...(mapped.systemPrompt !== undefined ? { systemPrompt: mapped.systemPrompt } : {}),
				messages: mapped.messages,
				...(mapped.tools.length > 0 ? { tools: mapped.tools } : {}),
				// The upstream answers a max_tokens above the context window with an opaque internal error.
				maxTokens: Math.min(options?.maxTokens ?? model.maxTokens, model.contextWindow),
				...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
				...(topP !== undefined ? { topP } : {}),
				...(options?.toolChoice !== undefined ? { toolChoice: options.toolChoice } : {}),
				...(options?.signal !== undefined ? { signal: options.signal } : {}),
			})) {
				assembler.apply(event);
			}

			assembler.close();
			if (output.stopReason === "error") throw new Error(output.errorMessage ?? "Devin request failed");
			if (assembler.isEmpty()) throw new Error(EMPTY_STREAM_MESSAGE);
			stream.push({ type: "done", reason: output.stopReason as "stop" | "length" | "toolUse", message: output });
			stream.end();
		} catch (error) {
			output.stopReason = options?.signal?.aborted ? "aborted" : "error";
			output.errorMessage = error instanceof Error ? error.message : String(error);
			stream.push({ type: "error", reason: output.stopReason as "aborted" | "error", error: output });
			stream.end();
		}
	})();

	return stream;
}

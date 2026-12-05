import type { ChatCompletionAssistantMessageParam } from "openai/resources/chat/completions.js";
import type { JsonValue } from "../../../../types/json.ts";
import type { OpenAICompletionsReasoningField } from "./openai-completions-reasoning.ts";

export {
	appendOpenAIReasoningDetail,
	type CompletionsThinkingSignature,
	decodeLegacyToolCallReasoningDetail,
	decodeThinkingSignature,
	encodeThinkingSignature,
	OPENAI_COMPLETIONS_REASONING_FIELDS,
	type OpenAICompletionsReasoningField,
	type OpenAIEncryptedReasoningDetail,
	type OpenAIReasoningDetail,
	parseOpenAIReasoningDetail,
} from "./openai-completions-reasoning.ts";

export type ChatCompletionAssistantMessageParamWithReasoning = ChatCompletionAssistantMessageParam &
	Partial<Record<OpenAICompletionsReasoningField, string>> & {
		reasoning_details?: JsonValue[];
		reasoning_opaque?: string;
	};

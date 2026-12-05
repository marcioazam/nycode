// Gate for the Responses `text.verbosity` request field on the OpenAI and Azure OpenAI APIs.
import type { Api, Model } from "../../types/model-types.ts";

/** GPT-5 and later accept `text.verbosity` (OpenAI's GPT-5 family and its successors). */
const GPT_MAJOR_VERSION = /^gpt-(\d+)/;
const FIRST_VERBOSITY_GPT_VERSION = 5;

/**
 * The `text.verbosity` to send, or undefined to send none. Only OpenAI direct and the Azure Responses API on GPT-5 or
 * later qualify; `openai-responses` also serves xAI, Copilot and others, which stay out. Without a request there is
 * nothing to send, so today's payload is unchanged.
 */
export function resolveTextVerbosity(
	model: Pick<Model<Api>, "api" | "provider" | "id">,
	requested: "low" | "medium" | "high" | undefined,
): "low" | "medium" | "high" | undefined {
	if (requested === undefined) return undefined;
	const servedByOpenAI =
		(model.api === "openai-responses" && model.provider === "openai") || model.api === "azure-openai-responses";
	if (!servedByOpenAI) return undefined;
	const major = GPT_MAJOR_VERSION.exec(model.id)?.[1];
	return major !== undefined && Number(major) >= FIRST_VERBOSITY_GPT_VERSION ? requested : undefined;
}

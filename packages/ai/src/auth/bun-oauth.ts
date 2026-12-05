import { anthropicOAuth } from "./oauth/authorization-code/anthropic.ts";
import { openaiChatGPTOAuth } from "./oauth/authorization-code/openai-chatgpt.ts";
import { openRouterOAuth } from "./oauth/authorization-code/openrouter.ts";
import { githubCopilotOAuth } from "./oauth/device-code/github-copilot.ts";
import { kimiCodingOAuth } from "./oauth/device-code/kimi-coding.ts";
import { metaOAuth } from "./oauth/device-code/meta.ts";
import { xaiOAuth } from "./oauth/device-code/xai.ts";
import { registerBundledOAuthFlowLoaders } from "./oauth/load.ts";
import { openaiCodexOAuth } from "./oauth/openai-codex.ts";
import { createRadiusOAuth } from "./oauth/radius.ts";

/** Register OAuth flows statically embedded in the standalone Bun binary. */
export function registerBunOAuthFlows(): void {
	registerBundledOAuthFlowLoaders({
		anthropic: () => anthropicOAuth,
		openaiCodex: () => openaiCodexOAuth,
		openaiChatGPT: () => openaiChatGPTOAuth,
		githubCopilot: () => githubCopilotOAuth,
		openrouter: () => openRouterOAuth,
		kimiCoding: () => kimiCodingOAuth,
		meta: () => metaOAuth,
		xai: () => xaiOAuth,
		radius: createRadiusOAuth,
	});
}

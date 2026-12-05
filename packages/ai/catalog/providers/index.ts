// Every built-in provider catalog. Add new providers here.

import type { ProviderDefinition } from "../define.ts";
import amazonBedrock from "./clouds/amazon-bedrock.ts";
import cloudflareWorkersAi from "./clouds/cloudflare-workers-ai.ts";
import googleVertex from "./clouds/google-vertex.ts";
import cloudflareAiGateway from "./gateways/cloudflare-ai-gateway.ts";
import githubCopilot from "./gateways/github-copilot.ts";
import opencode from "./gateways/opencode.ts";
import opencodeGo from "./gateways/opencode-go.ts";
import openrouter from "./gateways/openrouter.ts";
import vercelAiGateway from "./gateways/vercel-ai-gateway.ts";
import anthropic from "./labs/anthropic.ts";
import google from "./labs/google.ts";
import meta from "./labs/meta.ts";
import mistral from "./labs/mistral.ts";
import typesafe from "./labs/typesafe.ts";
import xai from "./labs/xai.ts";
import antLing from "./labs-cn/ant-ling.ts";
import deepseek from "./labs-cn/deepseek.ts";
import minimax from "./labs-cn/minimax.ts";
import minimaxCn from "./labs-cn/minimax-cn.ts";
import zai from "./labs-cn/zai.ts";
import zaiCodingCn from "./labs-cn/zai-coding-cn.ts";
import kimiCoding from "./moonshot/kimi-coding.ts";
import moonshotai from "./moonshot/moonshotai.ts";
import moonshotaiCn from "./moonshot/moonshotai-cn.ts";
import baseten from "./open-model-hosts/baseten.ts";
import cerebras from "./open-model-hosts/cerebras.ts";
import fireworks from "./open-model-hosts/fireworks.ts";
import groq from "./open-model-hosts/groq.ts";
import huggingface from "./open-model-hosts/huggingface.ts";
import nvidia from "./open-model-hosts/nvidia.ts";
import together from "./open-model-hosts/together.ts";
import azure from "./openai/azure.ts";
import openai from "./openai/openai.ts";
import openaiCodex from "./openai/openai-codex.ts";
import qwenTokenPlan from "./qwen/qwen-token-plan.ts";
import qwenTokenPlanCn from "./qwen/qwen-token-plan-cn.ts";
import qwenTokenPlanIndividual from "./qwen/qwen-token-plan-individual.ts";
import qwenTokenPlanIndividualCn from "./qwen/qwen-token-plan-individual-cn.ts";
import xiaomi from "./xiaomi/xiaomi.ts";
import xiaomiTokenPlanAms from "./xiaomi/xiaomi-token-plan-ams.ts";
import xiaomiTokenPlanCn from "./xiaomi/xiaomi-token-plan-cn.ts";
import xiaomiTokenPlanSgp from "./xiaomi/xiaomi-token-plan-sgp.ts";

export const PROVIDERS: readonly ProviderDefinition[] = [
	amazonBedrock,
	antLing,
	anthropic,
	azure,
	baseten,
	cerebras,
	cloudflareAiGateway,
	cloudflareWorkersAi,
	deepseek,
	fireworks,
	githubCopilot,
	googleVertex,
	google,
	groq,
	huggingface,
	kimiCoding,
	meta,
	minimaxCn,
	minimax,
	mistral,
	moonshotaiCn,
	moonshotai,
	nvidia,
	openaiCodex,
	openai,
	opencodeGo,
	opencode,
	openrouter,
	qwenTokenPlanCn,
	qwenTokenPlanIndividual,
	qwenTokenPlanIndividualCn,
	qwenTokenPlan,
	together,
	typesafe,
	vercelAiGateway,
	xai,
	xiaomiTokenPlanAms,
	xiaomiTokenPlanCn,
	xiaomiTokenPlanSgp,
	xiaomi,
	zaiCodingCn,
	zai,
];

/** Comandos locais do Claude Code sem equivalente nativo (docs/specs/claude-code-parity/local-commands.md). */
import { type AdvisorRegisterAPI, registerAdvisor } from "./agents/advisor.ts";
import { type ListingRegisterAPI, registerListing } from "./agents/listing.ts";
import { type LoopRegisterAPI, registerLoop } from "./agents/loop.ts";
import { type AddDirRegisterAPI, registerAddDir } from "./session/adddir.ts";
import { type BranchRegisterAPI, registerBranch } from "./session/branch.ts";
import { type CopyRegisterAPI, registerCopy } from "./session/copy.ts";
import { type HeapdumpRegisterAPI, registerHeapdump } from "./session/heapdump.ts";
import { type InsightsRegisterAPI, registerInsights } from "./session/insights.ts";
import { type ConfigRegisterAPI, registerConfig } from "./settings/config.ts";
import {
	type PermissionsEvents,
	type PermissionsRegisterAPI,
	registerPermissions,
	trackPlanMode,
} from "./settings/permissions.ts";
import { type PluginRegisterAPI, registerPlugin } from "./settings/plugin.ts";
import { registerSandbox, type SandboxRegisterAPI } from "./settings/sandbox.ts";
import { type DoctorRegisterAPI, registerDoctor } from "./skills/doctor.ts";
import { registerSkillPrompts, type SkillPromptsRegisterAPI } from "./skills/prompts.ts";

export type LocalCommandsAPI = ConfigRegisterAPI &
	PermissionsEvents &
	PermissionsRegisterAPI &
	PluginRegisterAPI &
	SandboxRegisterAPI &
	AddDirRegisterAPI &
	BranchRegisterAPI &
	CopyRegisterAPI &
	HeapdumpRegisterAPI &
	InsightsRegisterAPI &
	AdvisorRegisterAPI &
	LoopRegisterAPI &
	ListingRegisterAPI &
	DoctorRegisterAPI &
	SkillPromptsRegisterAPI;

export default function registerLocalCommands(nycode: LocalCommandsAPI): void {
	const planActive = trackPlanMode(nycode);
	registerConfig(nycode);
	registerPermissions(nycode, planActive);
	registerPlugin(nycode);
	registerSandbox(nycode);
	registerAddDir(nycode);
	registerBranch(nycode);
	registerCopy(nycode);
	registerHeapdump(nycode);
	registerInsights(nycode);
	registerAdvisor(nycode);
	registerLoop(nycode, planActive);
	registerListing(nycode);
	registerDoctor(nycode);
	registerSkillPrompts(nycode);
}

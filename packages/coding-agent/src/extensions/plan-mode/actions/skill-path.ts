import { existsSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, getPackageDir } from "../../../config.ts";
import { builtinResourceDir } from "../../../core/resources/builtin-resources.ts";

const PLAN_WORKFLOW_REL = join("plan-workflow", "SKILL.md");

/**
 * Resolves the plan-workflow skill file path:
 * 1. User override under `<agentDir>/skills/plan-workflow/SKILL.md` when present.
 * 2. Built-in package resource `<package>/resources/skills/plan-workflow/SKILL.md`
 *    (works in source checkouts, npm installs, and standalone binaries).
 */
export function resolvePlanWorkflowSkillPath(agentDir: string = getAgentDir(), resourcesRoot?: string): string {
	const userOverride = join(agentDir, "skills", PLAN_WORKFLOW_REL);
	if (existsSync(userOverride)) return userOverride;
	const builtinSkills =
		builtinResourceDir("skills", resourcesRoot) ??
		join(resourcesRoot ?? join(getPackageDir(), "resources"), "skills");
	return join(builtinSkills, PLAN_WORKFLOW_REL);
}

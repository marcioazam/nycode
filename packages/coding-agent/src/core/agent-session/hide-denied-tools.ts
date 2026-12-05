// experimental.hideDeniedTools: tools a `deny` rule without a specifier removes never become active, so the system
// prompt and the tool schema never carry them. The session applies it wherever it sets the active tools.
import { isProjectApprovedSilently } from "../../extensions/_shared/project/project-approval.ts";
import { fullyDeniedToolNames } from "../permissions/policy.ts";

/** `names` without the tools that are fully denied for `cwd`; the layered policy is cached per file state. */
export function withoutDeniedTools(names: string[], cwd: string, isProjectTrusted: () => boolean): string[] {
	if (names.length === 0) return names;
	const projectApproved = isProjectApprovedSilently({ cwd, isProjectTrusted });
	const denied = new Set(fullyDeniedToolNames({ cwd, projectApproved }, names));
	return denied.size === 0 ? names : names.filter((name) => !denied.has(name));
}

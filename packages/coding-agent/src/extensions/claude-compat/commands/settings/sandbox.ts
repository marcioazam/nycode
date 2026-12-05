/**
 * `/sandbox [status|on|off|violations]` — inspect and control the OS sandbox runtime.
 */

import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import { resolveSandboxConfig, type SandboxConfig, type SandboxLocks } from "../../../../core/sandbox/config.ts";
import type { SandboxViolation } from "../../../../core/sandbox/egress-proxy.ts";
import { getActiveSandboxRuntime, type SandboxRuntime, type SandboxStatus } from "../../../../core/sandbox/runtime.ts";
import { echo } from "../../interface/controls.ts";

export type SandboxContext = Pick<ExtensionCommandContext, "ui" | "cwd">;
type Ctx = SandboxContext;

export interface SandboxCommandDeps {
	getRuntime?: () => SandboxRuntime | undefined;
}

function summarizeList(items: readonly string[], max = 6): string {
	if (items.length === 0) return "(none)";
	if (items.length <= max) return items.join(", ");
	return `${items.slice(0, max).join(", ")} (+${items.length - max} more)`;
}

function formatLocks(locks: SandboxLocks): string {
	const active: string[] = [];
	if (locks.enabledLocked) active.push("enabled");
	if (locks.failIfUnavailableLocked) active.push("failIfUnavailable");
	if (locks.allowUnsandboxedCommandsLocked) active.push("allowUnsandboxedCommands=false");
	if (locks.allowManagedReadPathsOnly) active.push("allowManagedReadPathsOnly");
	if (locks.allowManagedDomainsOnly) active.push("allowManagedDomainsOnly");
	return active.length > 0 ? active.join(", ") : "none";
}

function formatCredentialSummary(config: SandboxConfig): string {
	const envDeny = config.credentials.envVars.filter((r) => r.mode === "deny").length;
	const envMask = config.credentials.envVars.filter((r) => r.mode === "mask").length;
	const fileDeny = config.credentials.files.filter((r) => r.mode === "deny").length;
	const fileMask = config.credentials.files.filter((r) => r.mode === "mask").length;
	return `env(mask=${envMask}, deny=${envDeny}), files(mask=${fileMask}, deny=${fileDeny}), plaintextInject=${config.credentials.allowPlaintextInject}`;
}

function formatStatus(status: SandboxStatus): string {
	const lines = [
		`Sandbox: ${status.enabled ? (status.active ? "ON (active)" : "ON (lazy/standby)") : "OFF"}`,
		`Backend: ${status.backend}${status.unavailableReason ? ` (${status.unavailableReason})` : ""}`,
		`Policy: failIfUnavailable=${status.failIfUnavailable}, allowUnsandboxedCommands=${status.allowUnsandboxedCommands}, locks=[${formatLocks(status.locks)}]`,
		`Filesystem: ${status.config.filesystem.disabled ? "disabled" : "enforced"} | allowWrite=${summarizeList(status.config.filesystem.allowWrite)} | denyRead=${status.config.filesystem.denyRead.length} paths | allowRead=${status.config.filesystem.allowRead.length} paths`,
		`Network: allowedDomains=${summarizeList(status.config.network.allowedDomains)} | deniedDomains=${summarizeList(status.config.network.deniedDomains)} | strictAllowlist=${status.config.network.strictAllowlist} | tlsTerminate=${status.config.network.tlsTerminate?.enabled ?? false}`,
		`Credentials: ${formatCredentialSummary(status.config)}`,
		`Violations: ${status.violationCount}${status.lastViolation ? ` (last: [${status.lastViolation.kind}] ${status.lastViolation.host}:${status.lastViolation.port} — ${status.lastViolation.reason})` : ""}`,
	];
	if (status.diagnostics.length > 0) {
		lines.push(`Diagnostics: ${status.diagnostics.join("; ")}`);
	}
	return lines.join("\n");
}

function formatViolations(violations: readonly SandboxViolation[]): string {
	if (violations.length === 0) return "Sandbox violations: none recorded in this session.";
	const lines = [`Sandbox violations (${violations.length}):`];
	for (const v of violations.slice(-20)) {
		const ts = new Date(v.timestamp).toISOString();
		lines.push(`  ${ts} [${v.kind}] ${v.host}:${v.port} — ${v.reason}`);
	}
	return lines.join("\n");
}

function fallbackStatus(cwd: string): SandboxStatus {
	const resolved = resolveSandboxConfig({ cwd });
	return {
		enabled: resolved.config.enabled,
		active: false,
		backend: "none",
		failIfUnavailable: resolved.config.failIfUnavailable,
		allowUnsandboxedCommands: resolved.config.allowUnsandboxedCommands,
		locks: resolved.locks,
		config: resolved.config,
		violationCount: 0,
		diagnostics: resolved.diagnostics,
	};
}

export async function sandboxCommand(args: string, ctx: Ctx, deps: SandboxCommandDeps = {}): Promise<void> {
	const sub = args.trim().toLowerCase() || "status";
	const runtime = (deps.getRuntime ?? getActiveSandboxRuntime)();

	if (sub === "status") {
		const status = runtime ? runtime.getStatus() : fallbackStatus(ctx.cwd);
		ctx.ui.notify(formatStatus(status), "info");
		return;
	}

	if (sub === "violations") {
		if (!runtime) {
			ctx.ui.notify("Sandbox violations: no active sandbox runtime in this session.", "info");
			return;
		}
		ctx.ui.notify(formatViolations(runtime.getViolations()), "info");
		return;
	}

	if (sub === "on" || sub === "off") {
		const next = sub === "on";
		if (!runtime) {
			const status = fallbackStatus(ctx.cwd);
			if (!next && status.locks.enabledLocked) {
				ctx.ui.notify("Cannot disable sandbox: locked enabled by managed settings or --settings.", "error");
				return;
			}
			ctx.ui.notify(
				`No active sandbox runtime attached to this session. Configure "sandbox": { "enabled": ${next} } in settings.json and reload.`,
				"warning",
			);
			return;
		}
		const res = runtime.setEnabled(next);
		if (!res.ok) {
			ctx.ui.notify(res.reason, "error");
			return;
		}
		if (next) {
			try {
				await runtime.ensureStarted();
			} catch (err) {
				ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
				return;
			}
		}
		ctx.ui.notify(formatStatus(runtime.getStatus()), "info");
		return;
	}

	ctx.ui.notify(`Unknown /sandbox subcommand "${echo(sub, 60)}". Usage: /sandbox [status|on|off|violations]`, "error");
}

export interface SandboxRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: SandboxContext) => Promise<void> },
	): void;
}

export function registerSandbox(nycode: SandboxRegisterAPI, deps: SandboxCommandDeps = {}): void {
	nycode.registerCommand("sandbox", {
		description: "OS sandbox status and controls: status|on|off|violations",
		handler: (args, ctx) => sandboxCommand(args, ctx, deps),
	});
}

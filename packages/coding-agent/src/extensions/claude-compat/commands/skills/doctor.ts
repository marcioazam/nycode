/** /doctor (/checkup) e /skill-doctor: verificações locais e somente leitura; nunca imprimem valores de arquivos de configuração. */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ExtensionCommandContext } from "../../../../core/extensions/types.ts";
import { parseFrontmatter } from "../../../../text/frontmatter.ts";
import { agentDir } from "../settings/store.ts";

type Ctx = Pick<ExtensionCommandContext, "ui">;
type Check = { ok: boolean; text: string };

/** Parse de JSON sem expor conteúdo: só presença, validade e contagem de chaves. */
export function jsonCheck(label: string, file: string, countKey?: string): Check {
	if (!existsSync(file)) return { ok: true, text: `${label}: ausente (ok, opcional)` };
	try {
		const d: unknown = JSON.parse(readFileSync(file, "utf8"));
		const sub: unknown =
			countKey && d && typeof d === "object" && Object.hasOwn(d, countKey) ? Reflect.get(d, countKey) : undefined;
		const n = sub && typeof sub === "object" ? Object.keys(sub).length : undefined;
		return { ok: true, text: `${label}: JSON válido${n === undefined ? "" : ` (${n} em ${countKey})`}` };
	} catch (e) {
		return { ok: false, text: `${label}: JSON inválido (${e instanceof Error ? e.message.slice(0, 80) : "erro"})` };
	}
}

export function doctorChecks(
	dir = agentDir(),
	commandCount = 0,
	skillCount = 0,
	nodeVersion = process.versions.node,
): Check[] {
	const major = Number(nodeVersion.split(".")[0]);
	return [
		{ ok: major >= 20, text: `Node ${nodeVersion}${major >= 20 ? "" : " (< 20: atualize)"}` },
		{ ok: existsSync(dir), text: `diretório do agente: ${existsSync(dir) ? "existe" : "ausente"}` },
		jsonCheck("settings.json", join(dir, "settings.json")),
		jsonCheck("keybindings.json", join(dir, "keybindings.json")),
		jsonCheck("mcp.json", join(dir, "mcp.json"), "mcpServers"),
		{ ok: skillCount > 0, text: `skills carregadas: ${skillCount}` },
		{ ok: commandCount > 0, text: `comandos carregados: ${commandCount}` },
	];
}

export function doctorText(checks: Check[]): string {
	const bad = checks.filter((c) => !c.ok).length;
	return [
		`Diagnóstico local (somente leitura, sem rede): ${bad ? `${bad} problema(s)` : "tudo certo"}`,
		...checks.map((c) => `  ${c.ok ? "✓" : "✕"} ${c.text}`),
	].join("\n");
}

export interface SkillRef {
	name: string;
	path: string;
}

const MAX_SKILL_LINES = 500;
const EXTERNAL_OR_ANCHOR_LINK = /^(?:https?:|mailto:|#)/i;

/** Extract relative markdown link targets from a skill body outside fenced and inline code. */
function relativeMarkdownLinks(body: string): string[] {
	const stripped = body.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "").replace(/`[^`\n]+`/g, "");
	const targets: string[] = [];
	for (const match of stripped.matchAll(/\[[^\]]+\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
		const raw = match[1]?.trim();
		if (!raw || EXTERNAL_OR_ANCHOR_LINK.test(raw) || raw.includes("<") || raw.includes("{")) continue;
		const beforeHash = raw.split("#", 1)[0] ?? "";
		const clean = beforeHash.split("?", 1)[0] ?? "";
		if (clean) targets.push(clean);
	}
	return targets;
}

export function skillDoctor(skills: SkillRef[]): string[] {
	const problems: string[] = [];
	const seen = new Map<string, number>();
	for (const s of skills) {
		const name = s.name.replace(/^skill:/, "");
		seen.set(name, (seen.get(name) ?? 0) + 1);
		let raw: string;
		try {
			raw = readFileSync(s.path, "utf8");
		} catch {
			problems.push(`${name}: arquivo ilegível (${s.path})`);
			continue;
		}
		const lineCount = raw.split(/\r?\n/).length - (raw.endsWith("\n") ? 1 : 0);
		if (lineCount > MAX_SKILL_LINES) {
			problems.push(`${name}: ${lineCount} linhas (> ${MAX_SKILL_LINES})`);
		}
		const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
		if (!/^---\n[\s\S]*?\n---/.test(normalized)) {
			problems.push(`${name}: sem frontmatter`);
			continue;
		}
		let frontmatter: Record<string, unknown>;
		let body: string;
		try {
			({ frontmatter, body } = parseFrontmatter<Record<string, unknown>>(raw));
		} catch (e) {
			problems.push(`${name}: frontmatter inválido (${e instanceof Error ? e.message.slice(0, 80) : "erro"})`);
			continue;
		}
		if (typeof frontmatter !== "object" || frontmatter === null || Array.isArray(frontmatter)) {
			problems.push(`${name}: frontmatter não é mapeamento YAML`);
			continue;
		}
		const fmName = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
		const desc = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
		if (!fmName) problems.push(`${name}: frontmatter sem name`);
		else if (basename(s.path) === "SKILL.md" && fmName !== basename(dirname(s.path)))
			problems.push(`${name}: name "${fmName}" difere do diretório "${basename(dirname(s.path))}"`);
		if (!desc) problems.push(`${name}: sem description`);
		else if (desc.length > 1024) problems.push(`${name}: description com ${desc.length} caracteres (> 1024)`);
		const skillRoot = resolve(dirname(s.path));
		for (const target of relativeMarkdownLinks(body)) {
			const resolved = resolve(skillRoot, target);
			if (resolved !== skillRoot && !resolved.startsWith(`${skillRoot}${sep}`)) {
				problems.push(`${name}: referência escapa diretório da skill (${target})`);
				continue;
			}
			if (!existsSync(resolved)) {
				problems.push(`${name}: referência ausente (${target})`);
			}
		}
	}
	for (const [n, c] of seen) if (c > 1) problems.push(`${n}: carregada ${c} vezes`);
	return problems;
}

export interface DoctorRegisterAPI {
	registerCommand(
		name: string,
		options: { description?: string; handler: (args: string, ctx: Ctx) => Promise<void> },
	): void;
	getCommands(): readonly { source: string; name: string; sourceInfo: { path: string } }[];
}

export function registerDoctor(nycode: DoctorRegisterAPI, dir?: string): void {
	for (const n of ["doctor", "checkup"])
		nycode.registerCommand(n, {
			description: "Diagnóstico local: Node, configs JSON, guarda, skills e comandos",
			handler: async (_a, ctx: Ctx) => {
				const cmds = nycode.getCommands();
				// Com a extensão diagnostico carregada, o /doctor completo é dela; estas checagens entram como itens.
				const completo: unknown = Reflect.get(globalThis, Symbol.for("nycode:doctor"));
				if (typeof completo === "function") {
					Reflect.apply(completo, undefined, [
						ctx,
						doctorChecks(dir, cmds.length, cmds.filter((c) => c.source === "skill").length),
					]);
					return;
				}
				ctx.ui.notify(
					doctorText(doctorChecks(dir, cmds.length, cmds.filter((c) => c.source === "skill").length)),
					"info",
				);
			},
		});
	nycode.registerCommand("skill-doctor", {
		description: "Valida frontmatter e duplicatas das skills carregadas",
		handler: async (_a, ctx: Ctx) => {
			const skills = nycode
				.getCommands()
				.filter((c) => c.source === "skill")
				.map((c) => ({ name: c.name, path: c.sourceInfo.path }));
			const p = skillDoctor(skills);
			ctx.ui.notify(
				p.length
					? `skill-doctor: ${p.length} problema(s) em ${skills.length} skills:\n${p.map((x) => `  ✕ ${x}`).join("\n")}`
					: `skill-doctor: ${skills.length} skills sem problemas.`,
				p.length ? "warning" : "info",
			);
		},
	});
}

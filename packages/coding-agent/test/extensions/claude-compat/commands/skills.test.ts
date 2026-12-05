import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import {
	doctorChecks,
	doctorText,
	skillDoctor,
} from "../../../../src/extensions/claude-compat/commands/skills/doctor.ts";
import {
	registerSkillPrompts,
	SKILL_MAP,
	type SkillPromptsCommandContext,
	type SkillPromptsRegisterAPI,
} from "../../../../src/extensions/claude-compat/commands/skills/prompts.ts";
import { mkCtx, tmp } from "./command-fixtures.ts";

test("skill-prompts: expande a skill instalada com argumentos, só pelo usuário; ausente → erro sem turno", async () => {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: SkillPromptsCommandContext) => Promise<void> | void }
	> = {};
	const sent: [string, unknown][] = [];
	const have = [{ source: "skill", name: "skill:code-simplification" }];
	const nycode: SkillPromptsRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
		getCommands: () => have,
		sendUserMessage: (t, o) => {
			sent.push([t, o]);
		},
	};
	registerSkillPrompts(nycode);
	assert.deepEqual(Object.keys(commands).sort(), Object.keys(SKILL_MAP).sort());
	const c = mkCtx();
	const simplify = commands.simplify;
	const secReview = commands["security-review"];
	assert.ok(simplify && secReview);
	await simplify.handler("  src/a.ts  e src/b.ts ", c.ctx);
	assert.deepEqual(sent, [["/skill:code-simplification src/a.ts  e src/b.ts", { expandPromptTemplates: true }]]);
	const busy = mkCtx({ idle: false });
	await simplify.handler("", busy.ctx);
	assert.deepEqual(sent[1], ["/skill:code-simplification", { deliverAs: "followUp", expandPromptTemplates: true }]);
	await secReview.handler("x", c.ctx);
	assert.equal(sent.length, 2);
	assert.match(c.last(), /security-audit.*não está instalada/);
});

test("doctor: JSON corrompido reportado, valores nunca impressos", () => {
	const dir = tmp();
	writeFileSync(join(dir, "settings.json"), "{ruim");
	writeFileSync(
		join(dir, "mcp.json"),
		JSON.stringify({ mcpServers: { a: { env: { TOKEN: "SEGREDO-123" } }, b: {} } }),
	);
	const checks = doctorChecks(dir, 3, 2, "24.1.0");
	const text = doctorText(checks);
	assert.match(text, /✕ settings\.json: JSON inválido/);
	assert.match(text, /mcp\.json: JSON válido \(2 em mcpServers\)/);
	assert.doesNotMatch(text, /SEGREDO/);
	assert.match(doctorText(doctorChecks(dir, 0, 0, "18.0.0")), /Node 18\.0\.0 \(< 20/);
});

test("skill-doctor: frontmatter, nome vs diretório, descrição e duplicatas", () => {
	const root = tmp();
	const mk = (dir: string, body: string) => {
		mkdirSync(join(root, dir), { recursive: true });
		writeFileSync(join(root, dir, "SKILL.md"), body);
		return { name: `skill:${dir}`, path: join(root, dir, "SKILL.md") };
	};
	const good = mk("boa", "---\nname: boa\ndescription: ok\n---\n");
	const p = skillDoctor([
		good,
		mk("semfm", "texto"),
		mk("nome", "---\nname: outro\ndescription: d\n---\n"),
		mk("semdesc", "---\nname: semdesc\n---\n"),
		mk("longa", `---\nname: longa\ndescription: ${"x".repeat(1025)}\n---\n`),
		{ name: "skill:sumiu", path: join(root, "sumiu", "SKILL.md") },
		good,
	]);
	const j = p.join("\n");
	for (const re of [
		/semfm: sem frontmatter/,
		/nome: name "outro" difere/,
		/semdesc: sem description/,
		/longa: description com 1025/,
		/sumiu: arquivo ilegível/,
		/boa: carregada 2 vezes/,
	])
		assert.match(j, re);
	assert.deepEqual(skillDoctor([good]), []);

	const multi = mk(
		"multi",
		"---\nname: multi\ndescription: >-\n  linha 1\n  linha 2\n---\n[ok](references/a.md)\n[falta](references/missing.md#sec)\n[escape](../outside.md)\n`[inline](references/inline-ignored.md)`\n```md\n[ignored](references/in-fence.md)\n```\n[ext](https://example.com)\n",
	);
	mkdirSync(join(root, "multi", "references"), { recursive: true });
	writeFileSync(join(root, "multi", "references", "a.md"), "ok");
	const mp = skillDoctor([multi]).join("\n");
	assert.match(mp, /multi: referência ausente \(references\/missing\.md\)/);
	assert.match(mp, /multi: referência escapa diretório da skill \(\.\.\/outside\.md\)/);
	assert.doesNotMatch(mp, /references\/a\.md/);
	assert.doesNotMatch(mp, /in-fence\.md/);
	assert.doesNotMatch(mp, /inline-ignored\.md/);
	assert.doesNotMatch(mp, /example\.com/);
});

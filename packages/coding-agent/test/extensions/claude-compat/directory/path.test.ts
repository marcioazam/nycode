import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, test } from "vitest";
import {
	completeDirs,
	escapePath,
	MAX_ITEMS,
	parseArg,
	resolveTarget,
} from "../../../../src/extensions/claude-compat/directory/path.ts";

const root = mkdtempSync(join(tmpdir(), "cd-path-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const agent = join(home, ".nycode", "agent");
for (const d of [
	"home/proj ã é",
	"home/proj b",
	"home/.ssh",
	"home/.hidden",
	"home/.nycode/agent",
	"home/projx",
	"home/w/real",
	"dotfiles-aws/profiles",
])
	mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(home, "file.txt"), "x");
symlinkSync(join(home, "w/real"), join(home, "link"));
symlinkSync(join(home, "file.txt"), join(home, "linkfile"));
symlinkSync(join(root, "dotfiles-aws"), join(home, ".aws"));

test("parseArg: aspas, espaço escapado, unicode, vazio, controle, aspas abertas", () => {
	assert.deepEqual(parseArg('  "a b" '), { ok: true, value: "a b" });
	assert.deepEqual(parseArg("a\\ b/ã"), { ok: true, value: "a b/ã" });
	assert.deepEqual(parseArg("'a\\b'"), { ok: true, value: "a\\b" });
	for (const bad of ["", "   ", "a\u0000b", "a\tb", '"abc', "abc\\"])
		assert.equal(parseArg(bad).ok, false, JSON.stringify(bad));
	assert.equal(escapePath("a b'\"\\"), "a\\ b\\'\\\"\\\\");
});

test("parseArg/escapePath propriedade: roundtrip para nomes seguros não vazios", () => {
	const safeChar = fc.integer({ min: 0x20, max: 0x7e }).map((code) => String.fromCharCode(code));
	const safeName = fc
		.array(safeChar, { minLength: 1, maxLength: 24 })
		.map((chars) => chars.join(""))
		.filter((s) => s.trim().length > 0 && s === s.trim());
	fc.assert(
		fc.property(safeName, (name) => {
			assert.deepEqual(parseArg(escapePath(name)), { ok: true, value: name });
		}),
	);
});

test("resolveTarget: relativo, ~, symlink -> realpath, unicode, escapado", () => {
	const real = (p: string) => join(root, p);
	assert.deepEqual(resolveTarget("proj\\ b", home, home, agent), { ok: true, dir: real("home/proj b") });
	assert.deepEqual(resolveTarget('"proj ã é"', home, home, agent), { ok: true, dir: real("home/proj ã é") });
	assert.deepEqual(resolveTarget("~/projx", "/", home, agent), { ok: true, dir: real("home/projx") });
	assert.deepEqual(resolveTarget("link", home, home, agent), { ok: true, dir: real("home/w/real") });
	assert.deepEqual(resolveTarget(join(home, "projx"), "/", home, agent), { ok: true, dir: real("home/projx") });
	assert.deepEqual(resolveTarget("~", "/", home, agent), { ok: true, dir: home });
});

test("resolveTarget recusa: inexistente, arquivo, link p/ arquivo, segredos (incluindo symlink), controle", () => {
	for (const bad of ["nada", "file.txt", "linkfile", ".ssh", "~/.nycode/agent", "x\u0000y", ""])
		assert.equal(resolveTarget(bad, home, home, agent).ok, false, bad);
	const viaLink = join(root, "toagent");
	symlinkSync(agent, viaLink); // symlink para o agentDir: o realpath é o que vale
	const viaLinkRes = resolveTarget(viaLink, "/", home, agent);
	assert.equal(viaLinkRes.ok, false);
	assert.match(viaLinkRes.error, /segredos/);

	// ~/.aws é symlink para dotfiles-aws: ambos o symlink e o alvo real são recusados
	for (const awsPath of [
		"~/.aws",
		"~/.aws/profiles",
		join(root, "dotfiles-aws"),
		join(root, "dotfiles-aws/profiles"),
	]) {
		const res = resolveTarget(awsPath, home, home, agent);
		assert.equal(res.ok, false, awsPath);
		assert.match(res.error, /segredos/);
	}
});

test("completeDirs: só diretórios, ocultos só com ponto, espaço escapado, ~/ e relativo preservados", () => {
	assert.deepEqual(
		completeDirs("proj", home, home)?.map((i) => i.value),
		["proj\\ b/", "proj\\ ã\\ é/", "projx/"],
	);
	assert.deepEqual(
		completeDirs("proj\\ ", home, home)?.map((i) => i.label),
		["proj b/", "proj ã é/"],
	);
	assert.deepEqual(
		completeDirs("~/proj\\ b", "/", home)?.map((i) => i.value),
		["~/proj\\ b/"],
	);
	assert.deepEqual(
		completeDirs(`${home}/w/`, "/", home)?.map((i) => i.value),
		[`${home}/w/real/`],
	);
	const allItems = completeDirs("", home, home);
	assert.ok(allItems);
	const all = allItems.map((i) => i.label);
	assert.ok(
		!all.includes(".hidden/") && !all.includes("file.txt/") && !all.includes("linkfile/") && all.includes("link/"),
	);
	const hiddenItems = completeDirs(".", home, home);
	assert.ok(hiddenItems?.some((i) => i.label === ".hidden/"));
	assert.deepEqual(
		completeDirs('"proj ', home, home)?.map((i) => i.value),
		["proj\\ b/", "proj\\ ã\\ é/"],
	);
});

test("completeDirs: falha vira null e a leitura é limitada", () => {
	assert.equal(completeDirs("nada/x", home, home), null);
	const big = join(root, "big");
	for (let i = 0; i < MAX_ITEMS + 20; i++) mkdirSync(join(big, `d${String(i).padStart(3, "0")}`), { recursive: true });
	assert.equal(completeDirs("", big, home)?.length, MAX_ITEMS);
});

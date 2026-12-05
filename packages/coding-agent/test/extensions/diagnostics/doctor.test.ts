import assert from "node:assert/strict";
import fc from "fast-check";
import { afterEach, beforeEach, test, vi } from "vitest";
import {
	type Achado,
	abreviarHome,
	codigoSaida,
	type Entrada as DoctorEntrada,
	type Estado,
	formatarDoctor,
	verificar,
} from "../../../src/extensions/diagnostics/doctor.ts";

// The rendering reads TERM: pin it so the suite does not depend on the shell it runs in.
beforeEach(() => {
	vi.stubEnv("TERM", "xterm-256color");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const A = "/ag";
const TOKEN = "sk-SEGREDO-123"; // gitleaks:allow (fake token the test asserts never leaks)
type Cfg = {
	files?: Record<string, string>;
	exec?: DoctorEntrada["exec"];
	env?: Record<string, string>;
	sessao?: DoctorEntrada["sessao"];
	exe?: string[];
	sizes?: Record<string, number>;
	ro?: string[];
	versao?: string;
};

// fs em memória: files = existentes (conteúdo); exe = executáveis; sizes = tamanhos
function montar(c: Cfg = {}): DoctorEntrada {
	const files: Record<string, string> = {
		[`${A}/diag`]: "",
		...c.files,
	};
	const exe = new Set(c.exe ?? []);
	const fs: DoctorEntrada["fs"] = {
		existsSync: (p: string) => p in files,
		readFileSync: (p: string) => {
			const content = files[p];
			if (content === undefined) throw new Error("ENOENT");
			return content;
		},
		statSync: (p: string) => {
			const content = files[p];
			if (content === undefined) throw new Error("ENOENT");
			return { size: c.sizes?.[p] ?? content.length };
		},
		accessSync: (p: string, m?: number) => {
			if (!(p in files) || (m === 1 && !exe.has(p)) || c.ro?.includes(p)) throw new Error("EACCES");
		},
	};
	const exec: DoctorEntrada["exec"] = c.exec ?? (async () => ({ code: 0, stdout: "tudo bem\n", stderr: "" }));
	const env: Record<string, string | undefined> = {
		PATH: "/bin:/usr/bin",
		HOME: "/home/u",
		NYCODE_DIAG_INBOX: "/x",
		...c.env,
	};
	return {
		env,
		agentDir: A,
		exec,
		fs,
		...(c.sessao !== undefined ? { sessao: c.sessao } : {}),
		...(c.versao !== undefined ? { versao: c.versao } : {}),
	};
}
const get = (r: Achado[], id: string): Achado[] => r.filter((x) => x.id === id);
const first = (r: Achado[], id: string): Achado => {
	const x = get(r, id)[0];
	assert.ok(x, `expected finding ${id}`);
	return x;
};

test("versoes: versão do pacote do core + node; NYCODE_VERSION como reserva; faltando = aviso", async () => {
	const v = first(await verificar(montar({ versao: "0.9.1", env: { NYCODE_DOCTOR_NODE: "v22.1.0" } })), "versoes");
	assert.equal(v.estado, "ok");
	assert.equal(v.titulo, "Nycode 0.9.1 · node v22.1.0");
	assert.match(first(await verificar(montar({ env: { NYCODE_VERSION: "7.7.7" } })), "versoes").titulo, /7\.7\.7/);
	assert.equal(first(await verificar(montar()), "versoes").estado, "aviso");
});

const settings = (cmd: string) =>
	JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: cmd }] }] } });
test("hooks: ok, caminho ausente, não executável, PATH, ~, e sem segredo", async () => {
	const ok = await verificar(
		montar({
			files: { [`${A}/settings.json`]: settings("python3 /h/g.py"), "/bin/python3": "" },
			exe: ["/bin/python3"],
		}),
	);
	assert.equal(first(ok, "hooks").estado, "ok");
	const r = await verificar(montar({ files: { [`${A}/settings.json`]: settings(`/h/falta.sh --token ${TOKEN}`) } }));
	const h = first(r, "hooks");
	assert.equal(h.estado, "erro");
	assert.match(h.titulo, /PreToolUse/);
	assert.match(h.titulo, /\/h\/falta\.sh/);
	assert.ok(!JSON.stringify(r).includes(TOKEN));
	const ne = await verificar(
		montar({ files: { [`${A}/settings.json`]: settings("~/b/h.sh"), "/home/u/b/h.sh": "" } }),
	);
	assert.equal(first(ne, "hooks").estado, "erro");
	const ex = await verificar(
		montar({
			files: { [`${A}/settings.json`]: settings("$HOME/b/h.sh"), "/home/u/b/h.sh": "" },
			exe: ["/home/u/b/h.sh"],
		}),
	);
	assert.equal(first(ex, "hooks").estado, "ok");
	const np = await verificar(montar({ files: { [`${A}/settings.json`]: settings("nada --x") } }));
	assert.equal(first(np, "hooks").estado, "erro");
});

test("mcp: ok conta, ausente avisa, URL ignorada, env secreto não vaza", async () => {
	const cfg = JSON.stringify({
		mcpServers: {
			a: { command: "bin-a", env: { K: TOKEN } },
			b: { command: "/opt/b" },
			c: { url: "https://x", headers: { Authorization: TOKEN } },
		},
	});
	const r = await verificar(montar({ files: { [`${A}/mcp.json`]: cfg, "/bin/bin-a": "" }, exe: ["/bin/bin-a"] }));
	assert.equal(first(r, "mcp").estado, "ok");
	assert.match(first(r, "mcp").titulo, /1/);
	const b = first(r, "mcp:b");
	assert.equal(b.estado, "aviso");
	assert.match(b.titulo, /b/);
	assert.equal(get(r, "mcp:c").length, 0);
	assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test("credencial", async () => {
	assert.equal(get(await verificar(montar()), "credencial").length, 0);
	const s = { modelo: "p/m", temAuth: false, erros: 0, avisos: 0, crashes: 0 };
	const e = first(await verificar(montar({ sessao: s })), "credencial");
	assert.equal(e.estado, "erro");
	assert.match(e.titulo, /sem credencial para p\/m/);
	assert.equal(first(await verificar(montar({ sessao: { ...s, temAuth: true } })), "credencial").estado, "ok");
});

test("diag: ok, não gravável, log grande", async () => {
	assert.equal(first(await verificar(montar()), "diag").estado, "ok");
	assert.equal(first(await verificar(montar({ ro: [`${A}/diag`] })), "diag").estado, "erro");
	const g = montar({ files: { [`${A}/diag/diag.jsonl`]: "" }, sizes: { [`${A}/diag/diag.jsonl`]: 21 * 1024 * 1024 } });
	assert.ok((await verificar(g)).some((x) => x.id === "diag:diag.jsonl" && x.estado === "aviso"));
	const m = montar();
	m.fs.existsSync = (p: string) => p !== `${A}/diag` && p.length > 0;
	assert.equal(first(await verificar(m), "diag").estado, "erro");
});

test("trava", async () => {
	assert.equal(get(await verificar(montar()), "trava").length, 0);
	const v = first(
		await verificar(montar({ env: { NYCODE_MODEL_LOCK: '{"version":1,"models":{"p/m":["low"]}}' } })),
		"trava",
	);
	assert.equal(v.estado, "ok");
	assert.match(v.titulo + (v.detalhe ?? ""), /p\/m/);
	assert.equal(first(await verificar(montar({ env: { NYCODE_MODEL_LOCK: "{nope" } })), "trava").estado, "erro");
	assert.equal(
		first(await verificar(montar({ env: { NYCODE_MODEL_LOCK: '{"version":2,"models":{}}' } })), "trava").estado,
		"erro",
	);
});

test("otlp: local, inválido, válido só com origem", async () => {
	assert.match(first(await verificar(montar()), "otlp").titulo, /só local/);
	assert.equal(
		first(await verificar(montar({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://x" } })), "otlp").estado,
		"erro",
	);
	assert.equal(
		first(await verificar(montar({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: "lixo" } })), "otlp").estado,
		"erro",
	);
	const r = await verificar(
		montar({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: `https://u:${TOKEN}@h.io:4318/v1/x?k=${TOKEN}` } }),
	);
	assert.equal(first(r, "otlp").estado, "ok");
	assert.match(first(r, "otlp").titulo, /https:\/\/h\.io:4318/);
	assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test("crashes e sessao", async () => {
	const s = { erros: 2, avisos: 3, crashes: 1 };
	const r = await verificar(montar({ sessao: s }));
	const c = first(r, "crashes");
	assert.deepEqual(
		[c.estado, c.titulo, c.correcao],
		["aviso", "1 crash nas últimas 24 h", "veja os erros no /diagnostico"],
	);
	const x = first(r, "sessao");
	assert.deepEqual(
		[x.estado, x.titulo, x.detalhe, x.correcao],
		["aviso", "2 erros e 3 avisos nesta sessão", undefined, "veja as abas erros e avisos do /diagnostico"],
	);
	assert.equal(get(await verificar(montar({ sessao: { erros: 0, avisos: 0, crashes: 0 } })), "crashes").length, 0);
});

test("crashes e sessao: plurais e só as partes diferentes de zero", async () => {
	const titulo = async (s: NonNullable<DoctorEntrada["sessao"]>, id: string) =>
		get(await verificar(montar({ sessao: s })), id)[0]?.titulo;
	assert.equal(await titulo({ erros: 0, avisos: 0, crashes: 4 }, "crashes"), "4 crashes nas últimas 24 h");
	assert.equal(await titulo({ erros: 0, avisos: 2, crashes: 0 }, "sessao"), "2 avisos nesta sessão");
	assert.equal(await titulo({ erros: 0, avisos: 1, crashes: 0 }, "sessao"), "1 aviso nesta sessão");
	assert.equal(await titulo({ erros: 1, avisos: 2, crashes: 0 }, "sessao"), "1 erro e 2 avisos nesta sessão");
	assert.equal(await titulo({ erros: 3, avisos: 0, crashes: 0 }, "sessao"), "3 erros nesta sessão");
	assert.equal(await titulo({ erros: 0, avisos: 0, crashes: 0 }, "sessao"), undefined);
});

const G = (e: Estado) => ({ ok: "✓", aviso: "▲", erro: "✕" })[e];
test("home abreviado em detalhe (log grande) e intocado sem HOME", async () => {
	const H = "/home/u/.nycode/agent";
	const base = {
		files: { [`${H}/diag`]: "", [`${H}/diag/diag.jsonl`]: "" },
		sizes: { [`${H}/diag/diag.jsonl`]: 21 * 1024 * 1024 },
	};
	const d = montar(base);
	d.agentDir = H;
	assert.equal(first(await verificar(d), "diag:diag.jsonl").detalhe, "~/.nycode/agent/diag/diag.jsonl");
	const s = montar(base);
	s.agentDir = H;
	delete s.env.HOME;
	assert.equal(first(await verificar(s), "diag:diag.jsonl").detalhe, `${H}/diag/diag.jsonl`);
	const o = montar({ ...base, env: { HOME: "/home/uu" } });
	o.agentDir = H; // prefixo parecido não casa
	assert.equal(first(await verificar(o), "diag:diag.jsonl").detalhe, `${H}/diag/diag.jsonl`);
});

test("formatarDoctor: agrupa consecutivos com mesmo id e mesma correção", () => {
	const a: Achado[] = [
		{ id: "hooks", estado: "erro", titulo: "hook Stop: /a ausente", correcao: "corrija settings.json" },
		{
			id: "hooks",
			estado: "erro",
			titulo: "hook Stop: /b ausente",
			detalhe: "det b",
			correcao: "corrija settings.json",
		},
		{ id: "hooks", estado: "erro", titulo: "hook Stop: /a ausente", correcao: "corrija settings.json" }, // sufixo repetido
		{ id: "x", estado: "erro", titulo: "sem prefixo", correcao: "mesma" },
		{ id: "x", estado: "erro", titulo: "outro: titulo", correcao: "mesma" },
		{ id: "x", estado: "erro", titulo: "outra correção", correcao: "diferente" },
		{ id: "y", estado: "aviso", titulo: "p: um" },
		{ id: "y", estado: "aviso", titulo: "p: dois" }, // sem correção não agrupa
		{ id: "z", estado: "ok", titulo: "bom" },
	];
	assert.deepEqual(formatarDoctor(a, G), [
		"✕ hook Stop (2)",
		"  /a ausente",
		"  /b ausente",
		"  det b",
		"  → corrija settings.json",
		"✕ sem prefixo",
		"✕ outro: titulo",
		"  → mesma",
		"✕ outra correção",
		"  → diferente",
		"▲ p: um",
		"▲ p: dois",
		"✓ bom",
		"6 erros · 2 avisos · 1 ok",
	]);
});

test("verificar nunca lança: env inválido vira erro por check", async () => {
	const d = montar();
	d.fs.readFileSync = () => {
		throw new Error("quebrou");
	};
	const r = await verificar(d);
	assert.ok(Array.isArray(r));
	// fault-injection test verifying verificar catches runtime null env without throwing
	const r2 = await verificar({ env: null, agentDir: A } as unknown as DoctorEntrada);
	assert.ok(r2.length > 0 && r2.every((x) => x.estado === "erro"));
});

test("formatarDoctor e codigoSaida", () => {
	const a: Achado[] = [
		{ id: "a", estado: "ok", titulo: "bom" },
		{ id: "b", estado: "aviso", titulo: "meh", detalhe: "d", correcao: "c" },
		{ id: "c", estado: "erro", titulo: "ruim" },
	];
	const l = formatarDoctor(a, G);
	assert.deepEqual(l, ["✕ ruim", "▲ meh", "  d", "  → c", "✓ bom", "1 erro · 1 aviso · 1 ok"]);
	assert.equal(codigoSaida(a), 1);
	assert.equal(codigoSaida(a.slice(0, 2)), 0);
});

test("F21: settings.json inválido vira erro do check de hooks, sem derrubar a verificação", async () => {
	const r = await verificar(montar({ files: { [`${A}/settings.json`]: "{ quebrado" } }));
	const h = get(r, "hooks");
	assert.ok(
		h.some((x) => x.estado === "erro" && /settings\.json/.test(x.titulo)),
		JSON.stringify(h),
	);
	assert.ok(!h.some((x) => /verificação hooks falhou/.test(x.titulo)));
});

test(`hooks: $HOME_DIR e \${HOME sem fechar não expandem como $HOME; \${HOME}/b/h.sh expande`, async () => {
	const braceOk = await verificar(
		montar({
			files: { [`${A}/settings.json`]: settings(`\${HOME}/b/h.sh`), "/home/u/b/h.sh": "" },
			exe: ["/home/u/b/h.sh"],
		}),
	);
	assert.equal(first(braceOk, "hooks").estado, "ok");

	const homeDir = await verificar(
		montar({
			files: { [`${A}/settings.json`]: settings("$HOME_DIR/h.sh"), "/home/u_DIR/h.sh": "" },
			exe: ["/home/u_DIR/h.sh"],
		}),
	);
	assert.equal(first(homeDir, "hooks").estado, "erro");
	assert.ok(first(homeDir, "hooks").titulo.includes("$HOME_DIR/h.sh"));

	const unclosed = await verificar(
		montar({
			files: { [`${A}/settings.json`]: settings("${HOME/h.sh"), "/home/u/h.sh": "" },
			exe: ["/home/u/h.sh"],
		}),
	);
	assert.equal(first(unclosed, "hooks").estado, "erro");
	assert.ok(first(unclosed, "hooks").titulo.includes("${HOME/h.sh"));
});

test("property: abreviarHome abrevia caminhos dentro de HOME e preserva prefixos irmãos", () => {
	const seg = fc.stringMatching(/^[a-z0-9_-]{1,12}$/);
	fc.assert(
		fc.property(seg, seg, seg, (user, suffix, child) => {
			const home = `/home/${user}`;
			assert.equal(abreviarHome(`${home}/${child}`, home), `~/${child}`);
			assert.equal(abreviarHome(home, home), "~");
			const sibling = `${home}${suffix}/${child}`;
			assert.equal(abreviarHome(sibling, home), sibling);
		}),
		{ numRuns: 100 },
	);
});

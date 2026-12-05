import assert from "node:assert/strict";
import { test } from "vitest";
import registerLocalCommands, {
	type LocalCommandsAPI,
} from "../../../../src/extensions/claude-compat/commands/index.ts";
import { type CommandTestCtx, mkCtx, tmp } from "./command-fixtures.ts";

test("registerLocalCommands: todo handler registrado responde sem exceção e sem tocar fora do diretório isolado", async () => {
	const prevDir = process.env.NYCODE_CODING_AGENT_DIR;
	process.env.NYCODE_CODING_AGENT_DIR = tmp();
	try {
		type Registered = { description?: string; handler: (args: string, ctx: CommandTestCtx) => Promise<void> };
		const commands: Record<string, Registered> = {};
		const tools: string[] = [];
		const nycode: LocalCommandsAPI = {
			registerCommand: (n: string, o: Registered) => {
				commands[n] = o;
			},
			registerTool: (t) => {
				tools.push(t.name);
			},
			on: () => {},
			events: { on: () => () => {} },
			appendEntry: () => {},
			getActiveTools: () => ["read"],
			getAllTools: () => [{ name: "read" }],
			setActiveTools: () => {},
			getThinkingLevel: () => "medium",
			setThinkingLevel: () => {},
			getCommands: () => [{ source: "skill", name: "skill:x", sourceInfo: { path: "/inexistente/SKILL.md" } }],
			sendUserMessage: () => {},
			setSessionName: () => {},
		};
		registerLocalCommands(nycode);
		assert.deepEqual(tools, ["advisor"]);
		const skip = new Set(["heapdump", "stop", "loop", "clone-as", "simplify", "security-review", "deep-research"]); // com efeitos: cobertos em testes próprios
		for (const [name, def] of Object.entries(commands)) {
			if (skip.has(name)) continue;
			const c = mkCtx({ confirm: false });
			await def.handler("", c.ctx);
			assert.ok(c.notes.length >= 1, `/${name} deve responder`);
		}
		const heapdump = commands.heapdump;
		const stop = commands.stop;
		const skillDoctor = commands["skill-doctor"];
		assert.ok(heapdump && stop && skillDoctor);
		const hd = mkCtx({ hasUI: false });
		await heapdump.handler("", hd.ctx);
		assert.match(hd.last(), /exige confirmação/);
		const st = mkCtx();
		await stop.handler("", st.ctx);
		assert.match(st.last(), /Nada em execução/);
		const sd = mkCtx();
		await skillDoctor.handler("", sd.ctx);
		assert.match(sd.last(), /ilegível/);
	} finally {
		if (prevDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = prevDir;
	}
});

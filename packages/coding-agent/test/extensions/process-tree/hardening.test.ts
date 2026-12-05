import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { killSubtree } from "../../../src/extensions/process-tree/index.ts";
import {
	formatTree,
	type Proc,
	type ProcReader,
	readProc,
	sessionTree,
} from "../../../src/extensions/process-tree/tree.ts";

describe("process-tree hardening", () => {
	it("terminates on cyclic ppid and self-parent graphs in sessionTree", () => {
		const reader: ProcReader = {
			pids: () => [10, 20],
			read: (pid, file) => {
				if (file === "stat") return pid === 10 ? "10 (a) S 20 0" : "20 (b) S 10 0";
				if (file === "status") return "VmRSS:\t1024 kB\n";
				return `proc-${pid}`;
			},
		};
		expect(sessionTree(reader, 10).map((p) => p.pid)).toEqual([10, 20]);
	});

	it("returns undefined from readProc on malformed /proc/<pid>/stat", () => {
		const broken = (stat: string): ProcReader => ({
			pids: () => [5],
			read: (_pid, file) => (file === "stat" ? stat : file === "status" ? "VmRSS:\t0 kB\n" : ""),
		});
		expect(readProc(broken("truncated"), 5)).toBeUndefined();
		expect(readProc(broken("5 (cmd) S notanumber"), 5)).toBeUndefined();
		expect(readProc(broken("5 )("), 5)).toBeUndefined();
	});

	it("sanitizes terminal control sequences from cmd in formatTree and clamps tiny widths", () => {
		const procs: Proc[] = [{ pid: 1, ppid: 0, rssKb: 2048, swapKb: 0, cmd: "evil\x1b]52;c;YQ==\x07\x1b[31m\nnext" }];
		const lines = formatTree(procs, 1, 80);
		expect(lines[0]).not.toContain("\x1b");
		expect(lines[0]).not.toContain("\x07");
		expect(lines[0]).not.toContain("\n");
		const tiny = formatTree(procs, 1, 1);
		expect(tiny[0]?.length).toBe(1);
	});

	it("killSubtree extracts targets from a single /proc scan without rescanning", () => {
		let scans = 0;
		const reader: ProcReader = {
			pids: () => {
				scans++;
				return [1, 2, 3];
			},
			read: (pid, file) => {
				if (file === "stat") {
					const ppid = pid === 1 ? 0 : pid === 2 ? 1 : 2;
					return `${pid} (p${pid}) S ${ppid} 0`;
				}
				if (file === "status") return "VmRSS:\t1024 kB\n";
				return `cmd-${pid}`;
			},
		};
		const killed: number[] = [];
		const reply = killSubtree(reader, 1, 2, (pid) => killed.push(pid));
		expect(scans).toBe(1);
		expect(killed).toEqual([3, 2]);
		expect(reply).toContain("2 processo(s)");
	});

	it("property: sessionTree always terminates and formatTree never emits ESC or exceeds width", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({
						pid: fc.integer({ min: 1, max: 12 }),
						ppid: fc.integer({ min: 0, max: 12 }),
						rssKb: fc.integer({ min: 0, max: 1_000_000 }),
						swapKb: fc.integer({ min: 0, max: 1_000_000 }),
						cmd: fc.string({ maxLength: 40 }),
					}),
					{ minLength: 1, maxLength: 10 },
				),
				fc.integer({ min: 1, max: 120 }),
				(rawProcs, width) => {
					const byPid = new Map<number, Proc>();
					for (const p of rawProcs) byPid.set(p.pid, p);
					const unique = [...byPid.values()];
					const root = unique[0]?.pid ?? 1;
					const reader: ProcReader = {
						pids: () => unique.map((p) => p.pid),
						read: (pid, file) => {
							const p = byPid.get(pid);
							if (!p) return undefined;
							if (file === "stat") return `${p.pid} (x) S ${p.ppid} 0`;
							if (file === "status") return `VmRSS:\t${p.rssKb} kB\nVmSwap:\t${p.swapKb} kB\n`;
							return p.cmd;
						},
					};
					const tree = sessionTree(reader, root);
					expect(tree.length).toBeLessThanOrEqual(unique.length);
					const formatted = formatTree(tree, root, width);
					for (const line of formatted.slice(0, -1)) {
						expect(line.length).toBeLessThanOrEqual(width);
						expect(line).not.toContain("\x1b");
					}
				},
			),
		);
	});
});

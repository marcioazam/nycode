import type { PlanTask } from "../plan-tasks.ts";

/** `after:` lines of plan tasks: self references, unknown task numbers and dependency cycles. */
export function planDependencyProblems(tasks: readonly PlanTask[]): string[] {
	const problems: string[] = [];
	const validNums = new Set(tasks.map((t) => t.num));
	const deps = new Map<string, string[]>();
	for (const task of tasks) {
		for (const line of task.lines) {
			const raw = /^after\s*:\s*(.+)$/i.exec(line)?.[1]?.trim();
			if (!raw || /^(?:\(?(?:nenhum|none|n\/a)\)?|-|—|–)$/i.test(raw)) continue;
			const head = raw.replace(/\s*(?:\([^)]*\)|[—–-]\s+.*)$/g, "").trim();
			for (const [, dep] of head.matchAll(/(?:^|[\s,;])(?:T|#)?(\d+)(?=$|[\s,;])/gi)) {
				if (!dep) continue;
				if (dep === task.num) problems.push(`task ${task.num} cannot depend on itself (after: ${dep})`);
				else if (!validNums.has(dep)) problems.push(`task ${task.num} references unknown dependency task ${dep}`);
				else deps.set(task.num, [...new Set([...(deps.get(task.num) ?? []), dep])]);
			}
		}
	}
	const color = new Map<string, number>();
	const visit = (node: string): boolean => {
		color.set(node, 1);
		for (const next of deps.get(node) ?? []) {
			const state = color.get(next) ?? 0;
			if (state === 1) {
				problems.push(`dependency cycle in plan tasks involving task ${node} -> ${next}`);
				return true;
			}
			if (state === 0 && visit(next)) return true;
		}
		color.set(node, 2);
		return false;
	};
	for (const task of tasks) if ((color.get(task.num) ?? 0) === 0 && visit(task.num)) break;
	return problems;
}

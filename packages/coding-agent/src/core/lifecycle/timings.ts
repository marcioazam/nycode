/**
 * Central timing instrumentation for startup profiling.
 * Enable with NYCODE_TIMING=1 environment variable.
 */

const ENABLED = process.env.NYCODE_TIMING === "1";
interface TimingNamespace {
	timings: Array<{ label: string; ms: number }>;
	lastTime: number;
}

type TimingLabel = "main" | "extensions";

const timingNamespaces = new Map<TimingLabel, TimingNamespace>();

export function resetTimings(namespace: TimingLabel = "main"): void {
	if (!ENABLED) return;
	timingNamespaces.set(namespace, { timings: [], lastTime: Date.now() });
}

export function time(label: string, namespace: TimingLabel = "main"): void {
	if (!ENABLED) return;
	const now = Date.now();

	let timingNamespace = timingNamespaces.get(namespace);
	if (!timingNamespace) {
		timingNamespace = { timings: [], lastTime: now };
		timingNamespaces.set(namespace, timingNamespace);
	}
	timingNamespace.timings.push({ label, ms: now - timingNamespace.lastTime });
	timingNamespace.lastTime = now;
}

function printTimingGroup(title: string, timings: TimingNamespace["timings"]): void {
	const printableTimings = timings.filter((timing) => timing.ms >= 0);
	if (printableTimings.length === 0) return;
	console.error(`\n--- ${title} ---`);
	for (const t of printableTimings) {
		console.error(`  ${t.label}: ${t.ms}ms`);
	}
	console.error(`  TOTAL: ${printableTimings.reduce((a, b) => a + b.ms, 0)}ms`);
	console.error(`${"-".repeat(title.length + 8)}\n`);
}

export function printTimings(): void {
	if (!ENABLED) return;
	for (const [namespace, timingNamespace] of timingNamespaces) {
		printTimingGroup(`Startup Timings: ${namespace}`, timingNamespace.timings);
	}
}

/** Print one model call's time to first token and stream duration (NYCODE_TIMING=1). */
export function timeRequest(usage: { firstTokenMs?: number; streamMs?: number }): void {
	if (!ENABLED || usage.streamMs === undefined) return;
	const first = usage.firstTokenMs === undefined ? "n/a" : `${usage.firstTokenMs}ms`;
	console.error(`  request: first token ${first}, stream ${usage.streamMs}ms`);
}

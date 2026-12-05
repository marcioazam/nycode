// The documents, transcript entries, watches, scenarios and pure builders the conversation view benchmark worker drives.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Draft } from "../../../../src/delta/draft.ts";
import { type JsonValue, type NonEmptyPath, type Op, type Path, track } from "../../../../src/delta/index.ts";

// Provisional Pico5 benchmark schemas. They intentionally model architecture and
// workload shape, not a committed public API or persisted wire format.
export const PROVISIONAL_SCHEMA = "pico5.conversation-view.provisional.v0";

export const MiB = 1024 * 1024;

export const MOUNTED_KEYS = ["config", "inbox", "turn", "preferences", "live"] as const;

export const DOCUMENT_WATCH_KEYS = ["config", "inbox", "preferences", "live"] as const;

export type Mode = "tracker";

export type Scenario =
	| "projection-control"
	| "normal"
	| "fanout"
	| "delayed-start-lag"
	| "churn-reconnect"
	| "overflow-reset"
	| "branch-head-replacement";

export type MountedKey = (typeof MOUNTED_KEYS)[number];

export type DocumentKey = MountedKey | "audit";

export type JsonObject = Record<string, JsonValue>;

type ConfigDoc = {
	schema: string;
	model: { provider: string; modelId: string };
	thinkingLevel: string;
	selectedTools: string[];
	sections: Array<{ id: string; title: string; instructions: string }>;
	tools: Array<{ name: string; description: string; inputSchema: JsonObject }>;
	temperature: number;
	revision: number;
};

type InboxItem = { id: number; mode: string; text: string };

type InboxDoc = { schema: string; items: InboxItem[]; revision: number };

type TurnDoc = {
	schema: string;
	stage: string;
	message: string;
	toolSlots: Array<{ callId: string; name: string; status: string; preview: string }>;
	revision: number;
};

type PreferencesDoc = {
	schema: string;
	theme: string;
	keymap: string;
	compactTools: boolean;
	fontScale: number;
	editorProfile: string;
	shortcuts: Record<string, string>;
	revision: number;
};

type LiveDoc = {
	schema: string;
	status: string;
	tokens: number;
	cost: number;
	heartbeat: number;
	generation: { stage: string; attempt: number; partial: string; retryAt?: number };
	tools: Array<{ callId: string; name: string; status: string; progress: number; output: string }>;
};

type AuditDoc = { schema: string; commits: number; note: string };

export type TranscriptEntry = {
	id: number;
	parent: number | null;
	kind: "user" | "assistant" | "tool-result" | "application";
	data: JsonObject;
};

export type ConversationView = {
	schema: string;
	conversation: { id: string; head: number | null };
	docs: Record<MountedKey, JsonObject>;
	entries: TranscriptEntry[];
};

type PreparedLike<T extends object> = {
	readonly base: T;
	readonly value: T;
	readonly ops: readonly Op[];
	abort(): void;
};

export type ChangeLike<T extends object> = { readonly state: Draft<T>; prepare(): PreparedLike<T>; abort(): void };

export type TrackerLike<T extends object> = {
	readonly value: T;
	beginChange(): ChangeLike<T>;
	adopt(prepared: PreparedLike<T>): void;
};

export type DeltaFrame = { readonly kind: "delta"; readonly sequence: number; readonly ops: readonly Op[] };

export type WatchType = "conversation" | "document";

export type Watch<T extends object> = {
	readonly snapshot: T;
	readonly baseSequence: number;
	readonly baseHash: string;
	deliveredSequence: number;
	pendingOperationCount: number;
	readonly queue: DeltaFrame[];
	readonly started: boolean;
	readonly watchType: WatchType;
};

export type DocumentWatch = Watch<JsonObject> & { readonly key: DocumentKey };

export type Distribution = {
	count: number;
	totalMs: number;
	medianMs: number;
	p95Ms: number;
	p99Ms: number;
	minMs: number;
	maxMs: number;
};

export type PhaseName =
	| "mutation"
	| "prepare"
	| "adopt"
	| "synthesize"
	| "projectApply"
	| "project"
	| "enqueue"
	| "sessionLine"
	| "delivery"
	| "opSerialize"
	| "resetSerialize"
	| "conversationAcquire"
	| "documentAcquire"
	| "conversationSerialize"
	| "documentSerialize"
	| "resetClone";

export type PhaseSamples = Record<PhaseName, number[]>;

export type ScenarioConfig = {
	conversationWatchCount: 0 | 1 | 8;
	documentWatchCount: 0 | 4 | 16;
	started: boolean;
	queueCapacity: number | undefined;
};

type DocMutation = { readonly key: DocumentKey; readonly mutate: (draft: Draft<JsonObject>) => void };

type CommitPlan = {
	readonly docs: readonly DocMutation[];
	readonly entryKind?: TranscriptEntry["kind"] | undefined;
	readonly branch?: boolean;
	readonly unmountedOnly: boolean;
	readonly expectedConversationNoop: boolean;
};

export const MODES = new Set<Mode>(["tracker"]);

export const SCENARIOS = new Set<Scenario>([
	"projection-control",
	"normal",
	"fanout",
	"delayed-start-lag",
	"churn-reconnect",
	"overflow-reset",
	"branch-head-replacement",
]);

export function cloneTrusted<T>(value: T): T {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((child) => cloneTrusted(child)) as T;
	const result = Object.create(Object.getPrototypeOf(value)) as Record<string, unknown>;
	for (const key of Object.keys(value)) {
		Object.defineProperty(result, key, {
			value: cloneTrusted((value as Record<string, unknown>)[key]),
			writable: true,
			enumerable: true,
			configurable: true,
		});
	}
	return result as T;
}

function hashJson(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function payloadText(length: number, seed: number): string {
	const bytes = Buffer.allocUnsafe(length);
	let state = (seed ^ 0x9e3779b9) >>> 0;
	for (let index = 0; index < length; index++) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		bytes[index] = 32 + ((state >>> 0) % 95);
	}
	return bytes.toString("ascii");
}

export function makeEntry(id: number, parent: number | null, kind: TranscriptEntry["kind"]): TranscriptEntry {
	switch (kind) {
		case "user":
			return {
				id,
				parent,
				kind,
				data: { role: "user", content: payloadText(2_400 + (id % 600), id), timestamp: id * 10 },
			};
		case "assistant":
			return {
				id,
				parent,
				kind,
				data: {
					role: "assistant",
					content: [{ type: "text", text: payloadText(5_500 + (id % 2_000), id) }],
					model: "claude-sonnet-provisional",
					usage: { input: 2_048 + id, output: 512 + (id % 256), cached: id % 1_024 },
				},
			};
		case "tool-result":
			return {
				id,
				parent,
				kind,
				data: {
					callId: `call-${id}`,
					tool: id % 2 === 0 ? "read" : "bash",
					status: "completed",
					output: payloadText(11_000 + (id % 5_000), id),
				},
			};
		case "application":
			return {
				id,
				parent,
				kind,
				data: {
					namespace: "pico5.provisional",
					event: "artifact.updated",
					payload: payloadText(3_200 + (id % 1_000), id),
				},
			};
	}
}

export function entryKindAt(index: number): TranscriptEntry["kind"] {
	const cycle: readonly TranscriptEntry["kind"][] = [
		"user",
		"assistant",
		"assistant",
		"tool-result",
		"application",
		"assistant",
		"tool-result",
	];
	return cycle[index % cycle.length]!;
}

export function createTracker<T extends object>(value: T): TrackerLike<T> {
	return track(value) as unknown as TrackerLike<T>;
}

export function prefixDocumentOperations(key: MountedKey, operations: readonly Op[]): Op[] {
	const prefix: Path = ["docs", key];
	return operations.map((operation): Op => {
		if (operation[0] === "r") return ["s", prefix as NonEmptyPath, operation[1]];
		const path = [...prefix, ...operation[1]];
		switch (operation[0]) {
			case "s":
				return ["s", path as unknown as NonEmptyPath, operation[2]];
			case "d":
				return ["d", path as unknown as NonEmptyPath];
			case "a":
				return ["a", path as unknown as NonEmptyPath, operation[2]];
			case "t":
				return ["t", path as unknown as NonEmptyPath, operation[2]];
			case "p":
				return ["p", path, operation[2], operation[3], operation[4]];
			case "m":
				return ["m", path, operation[2]];
			default:
				throw new TypeError(`Unknown operation ${(operation as readonly [unknown])[0]}`);
		}
	});
}

export function commonEntryPrefix(left: readonly TranscriptEntry[], right: readonly TranscriptEntry[]): number {
	let index = 0;
	while (index < left.length && index < right.length && left[index]!.id === right[index]!.id) index += 1;
	return index;
}

export function initialDocuments(): Record<DocumentKey, JsonObject> {
	const sections = Array.from({ length: 32 }, (_, index) => ({
		id: `section-${index}`,
		title: `Configuration section ${index}`,
		instructions: payloadText(1_850 + (index % 5) * 80, 10_000 + index),
	}));
	const tools = Array.from({ length: 24 }, (_, index) => ({
		name: `tool_${index}`,
		description: payloadText(320 + (index % 4) * 40, 20_000 + index),
		inputSchema: {
			type: "object",
			properties: {
				path: { type: "string", description: payloadText(120, 30_000 + index) },
				query: { type: "string", description: payloadText(120, 31_000 + index) },
			},
			required: ["path"],
		},
	}));
	const inboxItems = Array.from(
		{ length: 16 },
		(_, index): InboxItem => ({
			id: index + 1,
			mode: index % 3 === 0 ? "steer" : "followUp",
			text: payloadText(960 + (index % 4) * 48, 40_000 + index),
		}),
	);
	const liveTools = Array.from({ length: 8 }, (_, index) => ({
		callId: `initial-call-${index}`,
		name: index % 2 === 0 ? "read" : "bash",
		status: index < 2 ? "running" : "waiting",
		progress: index < 2 ? 0.25 : 0,
		output: payloadText(640 + index * 96, 50_000 + index),
	}));
	return {
		config: {
			schema: "pico5.doc.config.provisional.v0",
			model: { provider: "anthropic", modelId: "claude-sonnet-provisional" },
			thinkingLevel: "medium",
			selectedTools: tools.slice(0, 12).map((tool) => tool.name),
			sections,
			tools,
			temperature: 0.2,
			revision: 0,
		} as unknown as JsonObject,
		inbox: { schema: "pico5.doc.inbox.provisional.v0", items: inboxItems, revision: 0 } as unknown as JsonObject,
		turn: {
			schema: "pico5.doc.turn.provisional.v0",
			stage: "streaming",
			message: payloadText(640, 60_000),
			toolSlots: [{ callId: "initial-call-0", name: "read", status: "running", preview: "reading" }],
			revision: 0,
		} as unknown as JsonObject,
		preferences: {
			schema: "pico5.doc.preferences.provisional.v0",
			theme: "dark",
			keymap: "default",
			compactTools: false,
			fontScale: 1,
			editorProfile: payloadText(2_400, 70_000),
			shortcuts: Object.fromEntries(
				Array.from({ length: 24 }, (_, index) => [`command.${index}`, `ctrl+${String.fromCharCode(97 + index)}`]),
			),
			revision: 0,
		} as unknown as JsonObject,
		live: {
			schema: "pico5.doc.live.provisional.v0",
			status: "streaming",
			tokens: 8_192,
			cost: 0.024,
			heartbeat: 0,
			generation: { stage: "streaming", attempt: 1, partial: payloadText(8_192, 80_000) },
			tools: liveTools,
		} as unknown as JsonObject,
		audit: { schema: "pico5.doc.audit.unmounted.provisional.v0", commits: 0, note: "" } as unknown as JsonObject,
	};
}

export function distribution(values: readonly number[]): Distribution {
	if (values.length === 0) return { count: 0, totalMs: 0, medianMs: 0, p95Ms: 0, p99Ms: 0, minMs: 0, maxMs: 0 };
	const ordered = [...values].sort((left, right) => left - right);
	return {
		count: ordered.length,
		totalMs: ordered.reduce((total, value) => total + value, 0),
		medianMs: ordered[Math.floor(ordered.length / 2)]!,
		p95Ms: ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.95))]!,
		p99Ms: ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.99))]!,
		minMs: ordered[0]!,
		maxMs: ordered.at(-1)!,
	};
}

function snapshotHash(value: object): string {
	return hashJson(value);
}

export function verifySnapshotUnchanged(watch: Watch<object>): void {
	assert.equal(snapshotHash(watch.snapshot), watch.baseHash);
}

export function planCommit(index: number, scenarioName: Scenario): CommitPlan {
	const docs: DocMutation[] = [];
	const cycle = index % 100;
	if (cycle < 70) {
		docs.push({
			key: "live",
			mutate: (draft) => {
				const live = draft as unknown as Draft<LiveDoc>;
				const limit = 4_096 + (index % 8) * 4_096;
				const chunk = payloadText(384 + (index % 5) * 64, 100_000 + index);
				live.generation.partial = `${live.generation.partial}${chunk}`.slice(-limit);
				live.generation.stage = "streaming";
				live.status = "streaming";
				live.tokens += 24 + (index % 17);
				live.cost += 0.0002;
				live.heartbeat = index;
			},
		});
	} else if (cycle < 90) {
		docs.push({
			key: "live",
			mutate: (draft) => {
				const live = draft as unknown as Draft<LiveDoc>;
				const slot = live.tools[index % live.tools.length]!;
				slot.status = cycle % 4 === 0 ? "completed" : "running";
				slot.progress = Math.min(1, slot.progress + 0.125);
				slot.output = `${slot.output.slice(-2_048)}${payloadText(512, 110_000 + index)}`;
				live.heartbeat = index;
			},
		});
	} else if (cycle < 94) {
		docs.push({
			key: "inbox",
			mutate: (draft) => {
				const inbox = draft as unknown as Draft<InboxDoc>;
				inbox.items.push({
					id: 1_000_000 + index,
					mode: cycle % 2 === 0 ? "steer" : "followUp",
					text: payloadText(1_024, 120_000 + index),
				});
				if (inbox.items.length > 20) inbox.items.shift();
				inbox.revision += 1;
			},
		});
	} else if (cycle < 96) {
		docs.push(
			{
				key: "live",
				mutate: (draft) => {
					const live = draft as unknown as Draft<LiveDoc>;
					live.status = cycle === 94 ? "admitting" : "ready";
					live.generation.stage = cycle === 94 ? "requesting" : "completed";
					live.heartbeat = index;
				},
			},
			{
				key: "turn",
				mutate: (draft) => {
					const turn = draft as unknown as Draft<TurnDoc>;
					turn.stage = cycle === 94 ? "requesting" : "idle";
					turn.message = cycle === 94 ? payloadText(720, 130_000 + index) : "";
					turn.revision += 1;
				},
			},
		);
	} else if (cycle === 96) {
		docs.push({
			key: "config",
			mutate: (draft) => {
				const configDoc = draft as unknown as Draft<ConfigDoc>;
				configDoc.thinkingLevel = index % 200 === 96 ? "high" : "medium";
				configDoc.temperature = 0.15 + (Math.floor(index / 100) % 4) * 0.05;
				const section = configDoc.sections[Math.floor(index / 100) % configDoc.sections.length]!;
				section.instructions = payloadText(section.instructions.length, 140_000 + index);
				configDoc.revision += 1;
			},
		});
	} else if (cycle === 97) {
		docs.push(
			{
				key: "preferences",
				mutate: (draft) => {
					const preferences = draft as unknown as Draft<PreferencesDoc>;
					preferences.theme = index % 200 === 97 ? "dim" : "dark";
					preferences.compactTools = !preferences.compactTools;
					preferences.editorProfile = payloadText(2_400 + (index % 4) * 256, 150_000 + index);
					preferences.revision += 1;
				},
			},
			{
				key: "turn",
				mutate: (draft) => {
					const turn = draft as unknown as Draft<TurnDoc>;
					turn.stage = "configured";
					turn.revision += 1;
				},
			},
		);
	} else if (cycle === 98) {
		docs.push(
			{
				key: "live",
				mutate: (draft) => {
					const live = draft as unknown as Draft<LiveDoc>;
					live.status = "retrying";
					live.generation.stage = "retrying";
					live.generation.attempt += 1;
					live.generation.retryAt = 1_700_000_000_000 + index * 100;
					live.heartbeat = index;
				},
			},
			{
				key: "turn",
				mutate: (draft) => {
					const turn = draft as unknown as Draft<TurnDoc>;
					turn.stage = "retrying";
					turn.revision += 1;
				},
			},
		);
	} else {
		docs.push(
			{
				key: "audit",
				mutate: (draft) => {
					const audit = draft as unknown as Draft<AuditDoc>;
					audit.commits += 1;
					audit.note = `unmounted-${index}`;
				},
			},
			{
				key: "config",
				mutate: (draft) => {
					const configDoc = draft as unknown as Draft<ConfigDoc>;
					configDoc.model = {
						provider: configDoc.model.provider,
						modelId: configDoc.model.modelId,
					};
				},
			},
		);
		return {
			docs,
			unmountedOnly: true,
			expectedConversationNoop: true,
		};
	}
	const settlement = cycle === 94 || cycle === 95;
	const branch = scenarioName === "branch-head-replacement" && cycle === 95 && index >= 100;
	return {
		docs,
		entryKind: settlement ? (cycle === 94 ? "user" : "assistant") : undefined,
		branch,
		unmountedOnly: false,
		expectedConversationNoop: false,
	};
}

export type DocumentWatchFrame = { readonly key: DocumentKey; readonly frame: DeltaFrame };

export function isResetJump(frame: DeltaFrame, previousSequence: number): boolean {
	return frame.sequence > previousSequence + 1 && frame.ops.length === 1 && frame.ops[0]![0] === "r";
}

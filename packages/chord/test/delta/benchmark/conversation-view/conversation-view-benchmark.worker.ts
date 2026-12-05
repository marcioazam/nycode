import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { applyImmutable, type JsonValue, type Op } from "../../../../src/delta/index.ts";
import {
	type ChangeLike,
	type ConversationView,
	cloneTrusted,
	commonEntryPrefix,
	createTracker,
	type DeltaFrame,
	type Distribution,
	DOCUMENT_WATCH_KEYS,
	type DocumentKey,
	type DocumentWatch,
	type DocumentWatchFrame,
	distribution,
	entryKindAt,
	initialDocuments,
	isResetJump,
	type JsonObject,
	MiB,
	MODES,
	MOUNTED_KEYS,
	type Mode,
	type MountedKey,
	makeEntry,
	type PhaseName,
	type PhaseSamples,
	PROVISIONAL_SCHEMA,
	planCommit,
	prefixDocumentOperations,
	SCENARIOS,
	type Scenario,
	type ScenarioConfig,
	type TrackerLike,
	type TranscriptEntry,
	verifySnapshotUnchanged,
	type Watch,
	type WatchType,
} from "./conversation-view-model.ts";

const mode = process.argv[2] as Mode;

const scenario = process.argv[3] as Scenario;

const headlineEntries = Number(process.argv[4] ?? 512);

const commitTarget = Number(process.argv[5] ?? 1_000);

const trial = Number(process.argv[6] ?? 0);

const overflowQueueOperationCapacity = Number(process.argv[7] ?? 256);

if (!MODES.has(mode)) throw new Error(`Unknown mode ${mode}`);
if (!SCENARIOS.has(scenario)) throw new Error(`Unknown scenario ${scenario}`);
if (!Number.isSafeInteger(headlineEntries) || headlineEntries < 1) throw new RangeError("Invalid entry count");
if (!Number.isSafeInteger(commitTarget) || commitTarget < 1) throw new RangeError("Invalid commit count");
if (!Number.isSafeInteger(overflowQueueOperationCapacity) || overflowQueueOperationCapacity < 1) {
	throw new RangeError("Invalid queue operation capacity");
}

const scenarioConfig = (name: Scenario): ScenarioConfig => {
	switch (name) {
		case "projection-control":
			return { conversationWatchCount: 0, documentWatchCount: 0, started: true, queueCapacity: undefined };
		case "normal":
			return { conversationWatchCount: 1, documentWatchCount: 4, started: true, queueCapacity: undefined };
		case "fanout":
			return { conversationWatchCount: 8, documentWatchCount: 16, started: true, queueCapacity: undefined };
		case "delayed-start-lag":
			return { conversationWatchCount: 1, documentWatchCount: 4, started: false, queueCapacity: undefined };
		case "churn-reconnect":
			return { conversationWatchCount: 1, documentWatchCount: 4, started: true, queueCapacity: undefined };
		case "overflow-reset":
			return {
				conversationWatchCount: 1,
				documentWatchCount: 4,
				started: false,
				queueCapacity: overflowQueueOperationCapacity,
			};
		case "branch-head-replacement":
			return { conversationWatchCount: 1, documentWatchCount: 4, started: false, queueCapacity: undefined };
	}
};

const config = scenarioConfig(scenario);

function resolveActiveLineage(records: ReadonlyMap<number, TranscriptEntry>, head: number | null): TranscriptEntry[] {
	const reversed: TranscriptEntry[] = [];
	const seen = new Set<number>();
	let current = head;
	while (current !== null) {
		if (seen.has(current)) throw new Error(`Transcript cycle at ${current}`);
		seen.add(current);
		const entry = records.get(current);
		if (entry === undefined) throw new Error(`Missing transcript entry ${current}`);
		reversed.push(entry);
		current = entry.parent;
	}
	reversed.reverse();
	return reversed;
}

await collect();
const processBaselineHeap = process.memoryUsage().heapUsed;

const phaseSamples: PhaseSamples = {
	mutation: [],
	prepare: [],
	adopt: [],
	synthesize: [],
	projectApply: [],
	project: [],
	enqueue: [],
	sessionLine: [],
	delivery: [],
	opSerialize: [],
	resetSerialize: [],
	conversationAcquire: [],
	documentAcquire: [],
	conversationSerialize: [],
	documentSerialize: [],
	resetClone: [],
};

const records = new Map<number, TranscriptEntry>();

let head: number | null = null;

let nextEntryId = 1;

for (let index = 0; index < headlineEntries; index++) {
	const entry = makeEntry(nextEntryId++, head, entryKindAt(index));
	records.set(entry.id, entry);
	head = entry.id;
}
const documentTrackers = {} as Record<DocumentKey, TrackerLike<JsonObject>>;

for (const [key, value] of Object.entries(initialDocuments()) as Array<[DocumentKey, JsonObject]>) {
	documentTrackers[key] = createTracker(value);
}

function rebuildExpectedView(): ConversationView {
	const docs = {} as Record<MountedKey, JsonObject>;
	for (const key of MOUNTED_KEYS) docs[key] = cloneTrusted(documentTrackers[key].value);
	return {
		schema: PROVISIONAL_SCHEMA,
		conversation: { id: "conversation-1", head },
		docs,
		entries: cloneTrusted(resolveActiveLineage(records, head)),
	};
}

let aggregate = rebuildExpectedView();

const initialAggregateBytes = Buffer.byteLength(JSON.stringify(aggregate));

let conversationSequence = 0;

const documentSequences = Object.fromEntries(
	(Object.keys(documentTrackers) as DocumentKey[]).map((key) => [key, 0]),
) as Record<DocumentKey, number>;

let conversationWatches: Array<Watch<ConversationView>> = [];

let documentWatches: DocumentWatch[] = [];

let queuedFrameReferences = 0;

let queuedOperationReferences = 0;

const queuedFrameRefCounts = new Map<DeltaFrame, number>();

let peakQueueReferences = 0;

let peakQueuedOperationReferences = 0;

let peakPendingOperationsPerWatch = 0;

let peakUniqueQueuedBatches = 0;

let deliveryFrameReferences = 0;

let deliveryOperationReferences = 0;

let aggregateOperationCount = 0;

let aggregateOperationBytes = 0;

let documentOperationCount = 0;

let documentOperationBytes = 0;

let publishedAggregateBatches = 0;

let publishedDocumentBatches = 0;

let conversationRegistrations = 0;

let documentRegistrations = 0;

let conversationBaseBytes = 0;

let documentBaseBytes = 0;

let resetCount = 0;

let resetBytes = 0;

let noOpCommitCount = 0;

let unmountedCommitCount = 0;

let unmountedPublicationViolations = 0;

let sessionCommitCount = 0;

let peakHeap = process.memoryUsage().heapUsed;

const deferredResetFrames: DeltaFrame[] = [];

function samplePeak(): void {
	peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
}

async function collect(): Promise<void> {
	assert.ok(global.gc, "benchmark worker requires --expose-gc");
	for (let attempt = 0; attempt < 3; attempt++) {
		await setImmediate();
		global.gc();
	}
}

function serializeBaseSnapshot(watchType: WatchType, snapshot: object): string {
	const phase = watchType === "conversation" ? "conversationSerialize" : "documentSerialize";
	const start = performance.now();
	const encoded = JSON.stringify(snapshot);
	phaseSamples[phase].push(performance.now() - start);
	const bytes = Buffer.byteLength(encoded);
	if (watchType === "conversation") conversationBaseBytes += bytes;
	else documentBaseBytes += bytes;
	return createHash("sha256").update(encoded).digest("hex");
}

function captureSnapshot<T extends object>(value: T, phase: "conversationAcquire" | "documentAcquire"): T {
	const start = performance.now();
	const snapshot = value;
	phaseSamples[phase].push(performance.now() - start);
	samplePeak();
	return snapshot;
}

function createWatch<T extends object>(value: T, sequence: number, started: boolean, watchType: WatchType): Watch<T> {
	const acquirePhase = watchType === "conversation" ? "conversationAcquire" : "documentAcquire";
	const snapshot = captureSnapshot(value, acquirePhase);
	if (watchType === "conversation") conversationRegistrations += 1;
	else documentRegistrations += 1;
	return {
		snapshot,
		baseSequence: sequence,
		baseHash: serializeBaseSnapshot(watchType, snapshot),
		deliveredSequence: sequence,
		pendingOperationCount: 0,
		queue: [],
		started,
		watchType,
	};
}

function clearWatchQueue(watch: Watch<object>): void {
	queuedFrameReferences -= watch.queue.length;
	queuedOperationReferences -= watch.pendingOperationCount;
	for (const frame of watch.queue) {
		const references = queuedFrameRefCounts.get(frame)! - 1;
		if (references === 0) queuedFrameRefCounts.delete(frame);
		else queuedFrameRefCounts.set(frame, references);
	}
	watch.queue.length = 0;
	watch.pendingOperationCount = 0;
}

function retainQueuedFrame(watch: Watch<object>, frame: DeltaFrame): void {
	watch.queue.push(frame);
	watch.pendingOperationCount += frame.ops.length;
	queuedFrameReferences += 1;
	queuedOperationReferences += frame.ops.length;
	queuedFrameRefCounts.set(frame, (queuedFrameRefCounts.get(frame) ?? 0) + 1);
}

function resetWatch<T extends object>(watch: Watch<T>, value: T, sequence: number): void {
	clearWatchQueue(watch as unknown as Watch<object>);
	const cloneStart = performance.now();
	const resetValue = value;
	phaseSamples.resetClone.push(performance.now() - cloneStart);
	const frame: DeltaFrame = {
		kind: "delta",
		sequence,
		ops: [["r", resetValue as unknown as JsonValue]],
	};
	retainQueuedFrame(watch as unknown as Watch<object>, frame);
	deferredResetFrames.push(frame);
	resetCount += 1;
}

function enqueueWatch<T extends object>(watch: Watch<T>, frame: DeltaFrame, current: T): void {
	const previous = watch.queue.at(-1)?.sequence ?? watch.deliveredSequence;
	assert.equal(frame.sequence, previous + 1);
	if (config.queueCapacity !== undefined && watch.pendingOperationCount + frame.ops.length > config.queueCapacity) {
		resetWatch(watch, current, frame.sequence);
		return;
	}
	retainQueuedFrame(watch as unknown as Watch<object>, frame);
}

function sampleQueueMetrics(): void {
	peakQueueReferences = Math.max(peakQueueReferences, queuedFrameReferences);
	peakQueuedOperationReferences = Math.max(peakQueuedOperationReferences, queuedOperationReferences);
	peakUniqueQueuedBatches = Math.max(peakUniqueQueuedBatches, queuedFrameRefCounts.size);
	for (const watch of conversationWatches) {
		peakPendingOperationsPerWatch = Math.max(peakPendingOperationsPerWatch, watch.pendingOperationCount);
	}
	for (const watch of documentWatches) {
		peakPendingOperationsPerWatch = Math.max(peakPendingOperationsPerWatch, watch.pendingOperationCount);
	}
}

function acquireInitialWatches(): void {
	for (let index = 0; index < config.conversationWatchCount; index++) {
		conversationWatches.push(createWatch(aggregate, conversationSequence, config.started, "conversation"));
	}
	for (let index = 0; index < config.documentWatchCount; index++) {
		const key = DOCUMENT_WATCH_KEYS[index % DOCUMENT_WATCH_KEYS.length]!;
		documentWatches.push({
			...createWatch(documentTrackers[key].value, documentSequences[key], config.started, "document"),
			key,
		});
	}
}

function applyProjectedBatch(publicBatch: readonly Op[]): void {
	aggregate = applyImmutable(aggregate, publicBatch);
}

function enqueuePublishedBatches(
	aggregateFrame: DeltaFrame | undefined,
	documentFrames: readonly DocumentWatchFrame[],
): void {
	const start = performance.now();
	if (aggregateFrame !== undefined) {
		for (const watch of conversationWatches) enqueueWatch(watch, aggregateFrame, aggregate);
	}
	for (const documentFrame of documentFrames) {
		for (const watch of documentWatches) {
			if (watch.key === documentFrame.key)
				enqueueWatch(watch, documentFrame.frame, documentTrackers[watch.key].value);
		}
	}
	sampleQueueMetrics();
	phaseSamples.enqueue.push(performance.now() - start);
}

function serializePublishedBatches(
	aggregateFrame: DeltaFrame | undefined,
	documentFrames: readonly DocumentWatchFrame[],
): void {
	const start = performance.now();
	if (aggregateFrame !== undefined) {
		aggregateOperationBytes += Buffer.byteLength(JSON.stringify(aggregateFrame.ops));
	}
	for (const { frame } of documentFrames) documentOperationBytes += Buffer.byteLength(JSON.stringify(frame.ops));
	phaseSamples.opSerialize.push(performance.now() - start);
}

function finishResetSerialization(): void {
	if (deferredResetFrames.length === 0) return;
	const start = performance.now();
	for (const frame of deferredResetFrames) resetBytes += Buffer.byteLength(JSON.stringify(frame.ops));
	phaseSamples.resetSerialize.push(performance.now() - start);
	deferredResetFrames.length = 0;
}

async function forwardOpsOnly(frame: DeltaFrame): Promise<void> {
	// Models WatchHandle.start's serialized async listener. It forwards operations
	// only; it intentionally does not construct or update a consumer-side replica.
	await Promise.resolve();
	deliveryFrameReferences += 1;
	deliveryOperationReferences += frame.ops.length;
}

async function drainStartedWatches(): Promise<void> {
	const start = performance.now();
	for (const watch of conversationWatches) {
		if (!watch.started) continue;
		for (const frame of watch.queue) {
			assert.ok(frame.sequence === watch.deliveredSequence + 1 || isResetJump(frame, watch.deliveredSequence));
			await forwardOpsOnly(frame);
			watch.deliveredSequence = frame.sequence;
		}
		clearWatchQueue(watch as unknown as Watch<object>);
		assert.equal(watch.deliveredSequence, conversationSequence);
	}
	for (const watch of documentWatches) {
		if (!watch.started) continue;
		for (const frame of watch.queue) {
			assert.ok(frame.sequence === watch.deliveredSequence + 1 || isResetJump(frame, watch.deliveredSequence));
			await forwardOpsOnly(frame);
			watch.deliveredSequence = frame.sequence;
		}
		clearWatchQueue(watch);
		assert.equal(watch.deliveredSequence, documentSequences[watch.key]);
	}
	phaseSamples.delivery.push(performance.now() - start);
}

async function commit(index: number): Promise<void> {
	const plan = planCommit(index, scenario);
	const conversationBefore = conversationSequence;
	const queuedBefore = conversationWatches.reduce((total, watch) => total + watch.queue.length, 0);
	const sessionStart = performance.now();
	const mutationStart = performance.now();
	const pending: Array<{ key: DocumentKey; change: ChangeLike<JsonObject> }> = [];
	for (const mutation of plan.docs) {
		const change = documentTrackers[mutation.key].beginChange();
		mutation.mutate(change.state);
		pending.push({ key: mutation.key, change });
	}
	if (plan.entryKind !== undefined) {
		let parent = head;
		if (plan.branch) {
			const active = resolveActiveLineage(records, head);
			parent = active[Math.max(0, active.length - 48)]?.id ?? null;
		}
		const entry = makeEntry(nextEntryId++, parent, plan.entryKind);
		records.set(entry.id, entry);
		head = entry.id;
	}
	phaseSamples.mutation.push(performance.now() - mutationStart);

	const prepareStart = performance.now();
	const prepared = pending.map(({ key, change }) => ({ key, change, prepared: change.prepare() }));
	phaseSamples.prepare.push(performance.now() - prepareStart);

	const adoptStart = performance.now();
	for (const item of prepared) documentTrackers[item.key].adopt(item.prepared);
	phaseSamples.adopt.push(performance.now() - adoptStart);

	const projectStart = performance.now();
	const synthesizeStart = performance.now();
	const rawAggregateOperations: Op[] = [];
	const documentFrames: DocumentWatchFrame[] = [];
	for (const item of prepared) {
		if (item.prepared.ops.length === 0) continue;
		documentSequences[item.key] += 1;
		const documentOps = item.prepared.ops;
		documentOperationCount += documentOps.length;
		publishedDocumentBatches += 1;
		documentFrames.push({
			key: item.key,
			frame: { kind: "delta", sequence: documentSequences[item.key], ops: documentOps },
		});
		if (item.key !== "audit") rawAggregateOperations.push(...prefixDocumentOperations(item.key, documentOps));
	}
	if (plan.entryKind !== undefined) {
		const previousEntries = aggregate.entries;
		const nextEntries = resolveActiveLineage(records, head);
		const common = commonEntryPrefix(previousEntries, nextEntries);
		if (common !== previousEntries.length || common !== nextEntries.length) {
			rawAggregateOperations.push([
				"p",
				["entries"],
				common,
				previousEntries.length - common,
				cloneTrusted(nextEntries.slice(common)) as unknown as JsonValue[],
			]);
			rawAggregateOperations.push(["s", ["conversation", "head"], head]);
		}
	}
	let aggregateFrame: DeltaFrame | undefined;
	if (rawAggregateOperations.length > 0) {
		conversationSequence += 1;
		aggregateOperationCount += rawAggregateOperations.length;
		publishedAggregateBatches += 1;
		aggregateFrame = { kind: "delta", sequence: conversationSequence, ops: rawAggregateOperations };
	}
	phaseSamples.synthesize.push(performance.now() - synthesizeStart);

	const projectApplyStart = performance.now();
	if (aggregateFrame !== undefined) {
		// Immutable application may safely share public placements with the projection.
		applyProjectedBatch(aggregateFrame.ops);
	}
	phaseSamples.projectApply.push(performance.now() - projectApplyStart);
	phaseSamples.project.push(performance.now() - projectStart);

	enqueuePublishedBatches(aggregateFrame, documentFrames);
	phaseSamples.sessionLine.push(performance.now() - sessionStart);
	sessionCommitCount += 1;
	samplePeak();
	serializePublishedBatches(aggregateFrame, documentFrames);
	finishResetSerialization();
	await drainStartedWatches();
	samplePeak();

	if (plan.expectedConversationNoop) {
		noOpCommitCount += 1;
		assert.equal(aggregateFrame, undefined);
	}
	if (plan.unmountedOnly) {
		unmountedCommitCount += 1;
		const queuedAfter = conversationWatches.reduce((total, watch) => total + watch.queue.length, 0);
		if (conversationSequence !== conversationBefore || queuedAfter !== queuedBefore)
			unmountedPublicationViolations += 1;
	}
}

function registerConversationWatch(started: boolean): void {
	conversationWatches.push(createWatch(aggregate, conversationSequence, started, "conversation"));
}

function registerDocumentWatch(key: DocumentKey, started: boolean): void {
	documentWatches.push({
		...createWatch(documentTrackers[key].value, documentSequences[key], started, "document"),
		key,
	});
}

function verifyAndDropConversationWatch(watch: Watch<ConversationView>): void {
	verifySnapshotUnchanged(watch);
	if (watch.started) assert.equal(watch.deliveredSequence, conversationSequence);
	conversationWatches = conversationWatches.filter((candidate) => candidate !== watch);
}

function verifyAndDropDocumentWatch(watch: DocumentWatch): void {
	verifySnapshotUnchanged(watch);
	if (watch.started) assert.equal(watch.deliveredSequence, documentSequences[watch.key]);
	documentWatches = documentWatches.filter((candidate) => candidate !== watch);
}

await collect();
const baselineHeap = process.memoryUsage().heapUsed;

acquireInitialWatches();
await collect();
const readyHeap = process.memoryUsage().heapUsed;

const postAcquireRetainedMiB = (readyHeap - baselineHeap) / MiB;

samplePeak();

const churnInterval = Math.max(8, Math.floor(commitTarget / 10));

for (let index = 0; index < commitTarget; index++) {
	await commit(index);
	if (scenario === "churn-reconnect" && (index + 1) % churnInterval === 0) {
		const current = conversationWatches[0];
		if (current !== undefined) verifyAndDropConversationWatch(current);
		registerConversationWatch(true);
		const key = DOCUMENT_WATCH_KEYS[Math.floor((index + 1) / churnInterval) % DOCUMENT_WATCH_KEYS.length]!;
		const currentDocument = documentWatches.find((watch) => watch.key === key);
		if (currentDocument !== undefined) verifyAndDropDocumentWatch(currentDocument);
		registerDocumentWatch(key, true);
	}
}

await collect();
const queuedHeap = process.memoryUsage().heapUsed;

const postWorkRetainedMiB = (queuedHeap - baselineHeap) / MiB;

samplePeak();

function replayWatch<T extends object>(watch: Watch<T>, expected: T, expectedSequence: number): void {
	verifySnapshotUnchanged(watch);
	if (watch.started) {
		assert.equal(watch.deliveredSequence, expectedSequence);
		return;
	}
	let value = cloneTrusted(watch.snapshot);
	let sequence = watch.baseSequence;
	for (const frame of watch.queue) {
		assert.ok(frame.sequence === sequence + 1 || isResetJump(frame, sequence));
		value = applyImmutable(value, frame.ops);
		sequence = frame.sequence;
	}
	assert.equal(sequence, expectedSequence);
	assert.deepEqual(value, expected);
}

let expectedView: ConversationView | undefined = rebuildExpectedView();

assert.deepEqual(aggregate, expectedView);
expectedView = undefined;
for (const watch of conversationWatches) replayWatch(watch, aggregate, conversationSequence);
for (const watch of documentWatches) {
	replayWatch(watch, documentTrackers[watch.key].value, documentSequences[watch.key]);
}
assert.equal(unmountedPublicationViolations, 0);
assert.equal(noOpCommitCount, Math.floor(commitTarget / 100));
assert.equal(unmountedCommitCount, Math.floor(commitTarget / 100));
assert.equal(sessionCommitCount, commitTarget);

await collect();
const verifiedHeap = process.memoryUsage().heapUsed;

const postVerificationRetainedMiB = (verifiedHeap - baselineHeap) / MiB;

const finalQueueReferences =
	conversationWatches.reduce((total, watch) => total + watch.queue.length, 0) +
	documentWatches.reduce((total, watch) => total + watch.queue.length, 0);

const finalQueuedOperationReferences =
	conversationWatches.reduce((total, watch) => total + watch.pendingOperationCount, 0) +
	documentWatches.reduce((total, watch) => total + watch.pendingOperationCount, 0);

const finalUniqueQueuedBatches = new Set([
	...conversationWatches.flatMap((watch) => watch.queue),
	...documentWatches.flatMap((watch) => watch.queue),
]).size;

assert.equal(finalQueueReferences, queuedFrameReferences);
assert.equal(finalQueuedOperationReferences, queuedOperationReferences);
assert.equal(finalUniqueQueuedBatches, queuedFrameRefCounts.size);
assert.equal(deferredResetFrames.length, 0);
for (const watch of conversationWatches) clearWatchQueue(watch as unknown as Watch<object>);
for (const watch of documentWatches) clearWatchQueue(watch);
conversationWatches = [];
documentWatches = [];
assert.equal(queuedFrameReferences, 0);
assert.equal(queuedOperationReferences, 0);
assert.equal(queuedFrameRefCounts.size, 0);
await collect();
const releasedHeap = process.memoryUsage().heapUsed;

const releaseHeapMiB = (releasedHeap - baselineHeap) / MiB;

const phaseDistributions = Object.fromEntries(
	(Object.keys(phaseSamples) as PhaseName[]).map((name) => [name, distribution(phaseSamples[name])]),
) as Record<PhaseName, Distribution>;

const checksum =
	aggregate.entries.length +
	Number(aggregate.conversation.head ?? 0) +
	conversationSequence +
	MOUNTED_KEYS.reduce((total, key) => total + JSON.stringify(aggregate.docs[key]).length, 0);

console.log(
	JSON.stringify({
		mode,
		scenario,
		trial,
		provisionalSchema: PROVISIONAL_SCHEMA,
		headlineEntries,
		commitTarget,
		initialAggregateBytes,
		conversationWatchCount: config.conversationWatchCount,
		documentWatchCount: config.documentWatchCount,
		queueCapacity: config.queueCapacity ?? null,
		queueCapacityUnit: "pending-operations",
		deliveryModel: "async-serialized-ops-only-no-consumer-apply",
		conversationSequence,
		documentSequences,
		publishedAggregateBatches,
		publishedDocumentBatches,
		conversationRegistrations,
		documentRegistrations,
		conversationBaseBytes,
		documentBaseBytes,
		noOpCommitCount,
		unmountedCommitCount,
		resetCount,
		resetBytes,
		deliveryFrameReferences,
		deliveryOperationReferences,
		aggregateOperationCount,
		aggregateOperationBytes,
		documentOperationCount,
		documentOperationBytes,
		peakQueueReferences,
		peakQueuedOperationReferences,
		peakPendingOperationsPerWatch,
		peakUniqueQueuedBatches,
		finalQueueReferences,
		finalQueuedOperationReferences,
		finalUniqueQueuedBatches,
		phaseDistributions,
		authorityReadyMiB: (baselineHeap - processBaselineHeap) / MiB,
		postAcquireRetainedMiB,
		postWorkRetainedMiB,
		postVerificationRetainedMiB,
		releaseHeapMiB,
		releaseTotalMiB: (releasedHeap - processBaselineHeap) / MiB,
		peakHeapMiB: (peakHeap - baselineHeap) / MiB,
		peakTotalHeapMiB: (peakHeap - processBaselineHeap) / MiB,
		maxRssMiB: process.resourceUsage().maxRSS / 1024,
		checksum,
	}),
);

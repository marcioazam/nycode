/** The memory the scheduler modules share, and which module group owns each part of it. */
import type { Context } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import { createTypedMetrics, NOOP_TELEMETRY_CONTEXT, NOOP_TELEMETRY_METRICS } from "@nycode/telemetry";
import type { SessionImpl } from "../../../session/session.ts";
import type { Storage, StorageWrite } from "../../../storage/types.ts";
import type { Timers } from "../../../timers.ts";
import type { ConversationId, ReportInfo, TaskId } from "../../../types.ts";
import type { ContextRange } from "../../context.ts";
import type { RegistryReader } from "../../extensions/types.ts";
import { DURABLE_TELEMETRY_SCHEMA } from "../../telemetry.ts";
import type { AnyTask, HarnessOptions, SettledTask, Wake } from "../../types.ts";
import { Waiters } from "../../util.ts";
import type { AnyTaskRecord, Invocation, Node, TaskNode, TaskSchedulerOptions } from "./types.ts";

/**
 * The ownership index (`ownership/`): the tree downward around live work, bounded by live work. An owner edge and an
 * ended task's ownership fields are kept only while something is listed below them in `below`, so only the chains
 * above live tasks are known, whole. Work that appears later below a dropped node finds it unknown and loads its chain
 * from storage again.
 */
class OwnershipIndex {
	/** Owner task of each known conversation, `null` when ownerless. */
	readonly edges = new Map<ConversationId, TaskId | null>();
	/** Ownership fields of the known terminal tasks, which walks pass through. */
	readonly settled = new Map<TaskId, TaskNode>();
	/**
	 * Ended tasks and conversations found unneeded, dropped by `sweepDropped()` at the end of the commit's publication
	 * unless needed again by then: a chain load installs nodes before the work below them is listed.
	 */
	readonly dropQueue = new Set<Node>();
	/**
	 * The tree downward around live work: each node's child nodes that are live tasks or have nodes listed below them.
	 * A conversation's parent is its owner task; ownerless ones with work are in `roots`.
	 */
	readonly below = new Map<Node, Set<Node>>();
	readonly roots = new Set<ConversationId>();
	/** Known tasks whose chain may not be loaded; every other known task's chain is, and stays, loaded. */
	readonly unloaded = new Set<TaskId>();
	/**
	 * Nodes chain loads installed for jobs whose commits are not published yet, with how many such jobs: the sweep keeps
	 * them, as work a pending commit creates below them needs them.
	 */
	readonly pins = new Map<Node, number>();
	/**
	 * A chain load resolved what `isIdle()` treats as unknown for a live task whose chain is not loaded, which can make a
	 * scope idle without a task change below it; the next idle check then covers every scope.
	 */
	unknownsChanged = false;
	sweepScheduled = false;
}

/**
 * Context range last read through a task runtime, per conversation: a later read, by any of its tasks, scans only
 * newer entries. `idleSince` is the Harness time it was first seen idle. Derived and never persisted; dropped at the
 * first idle check after `settings.contextRetentionMs` of idleness, and at close.
 */
type KeptContext = { range: ContextRange; idleSince: number | undefined; expiresAt?: number };

/** The kept context ranges (`contexts/`) and the order in which their idle periods expire. */
class KeptContexts {
	readonly contexts = new Map<ConversationId, KeptContext>();
	/**
	 * The idle kept contexts by `idleSince`, oldest first: the expiry order, so neither an expiry nor finding the next one
	 * scans `contexts`. Kept sorted also when the Harness clock goes back (see `markIdle`).
	 */
	readonly idleOrder = new Map<ConversationId, number>();
	/** At least the newest `idleSince` in `idleOrder` (drops do not lower it): an older one added means the clock went back. */
	idleNewest = Number.NEGATIVE_INFINITY;
	/** Idle checks that covered every scope (`idleState`, a test diagnostic). */
	fullIdleChecks = 0;
	/** Background timer for the earliest expiry of an idle context, unless the host declined it (see `scheduleExpiry`). */
	expiry: { readonly at: number; readonly disarm: () => void } | undefined;
}

/** What tells the host when the Session next needs a process (`dispatch/wake.ts`). */
class WakeState {
	/** Timer for the earliest sleep, without `onWake` while scheduling runs. */
	timer: { readonly at: number; readonly disarm: () => void } | undefined;
	/** Last value given to `onWake`, so an unchanged one is not repeated. */
	lastWake: Wake | undefined;
	wakeScheduled = false;
}

/**
 * The passes the low-level triggers start (`coordination/triggers.ts`), wired by `TaskScheduler`. They break the import
 * cycle between a trigger and the pass it starts.
 */
type SchedulerHooks = {
	reconcile: () => Promise<void>;
	drain: () => Promise<void>;
	deliverWake: () => void;
};

function unwired(): never {
	throw new Error("TaskScheduler hooks are not wired");
}

/**
 * State of one scheduler. Every field is read by the modules that need it; the writers are named per field. A module
 * function takes the state as its first argument, so the state is the scheduler's only memory.
 *
 * `live` mirrors every committed non-terminal task record: pending, running, waiting, sleeping, and completing. The
 * synchronous commit listener (`tracking/observe.ts`) updates it on the Session line, so code running on the line
 * reads exactly the committed state from it.
 */
export class SchedulerState {
	readonly providerSessionIds = new Set<string>();
	readonly telemetry: NonNullable<HarnessOptions["telemetry"]>;
	readonly activeMetric;
	readonly durationMetric;
	readonly resumed = new Set<TaskId>();
	readonly session: SessionImpl;
	readonly storage: Storage;
	readonly registry: RegistryReader;
	readonly models: TaskSchedulerOptions["models"];
	readonly agent: TaskSchedulerOptions["agent"];
	readonly settings: TaskSchedulerOptions["settings"];
	readonly env: TaskSchedulerOptions["env"];
	readonly now: () => number;
	readonly onWake: TaskSchedulerOptions["onWake"];
	readonly timers: Timers;
	readonly writeAtClose: (writes: () => readonly StorageWrite[]) => Promise<void>;
	readonly report: (error: unknown, info: ReportInfo, context?: Context) => void;
	readonly settleOutcome: TaskSchedulerOptions["settleOutcome"];
	readonly limitsRestarts: TaskSchedulerOptions["limitsRestarts"];
	readonly keepsAbandoned: TaskSchedulerOptions["keepsAbandoned"];
	readonly parkedAtGate: TaskSchedulerOptions["gated"];
	readonly withdrawInputs: TaskSchedulerOptions["withdrawInputs"];
	readonly conversation: TaskSchedulerOptions["conversation"];
	readonly context: Context;
	readonly readOnly: boolean;
	readonly hooks: SchedulerHooks = { reconcile: unwired, drain: unwired, deliverWake: unwired };
	readonly tree = new OwnershipIndex();
	readonly kept = new KeptContexts();
	readonly wakeup = new WakeState();
	/** Written by `tracking/track.ts`. */
	readonly live = new Map<TaskId, AnyTaskRecord>();
	readonly invocations = new Map<TaskId, Invocation>();
	readonly taskWaiters = new Waiters<TaskId, SettledTask<JsonValue>>();
	/** Idle waiters by conversation; `undefined` waits for the whole Harness. */
	readonly idleWaiters = new Waiters<ConversationId | undefined, void>();
	/** Definition whose migration failed per task; retried only once the registry resolves another definition. */
	readonly failedMigrations = new Map<TaskId, { readonly task: AnyTask; readonly error: unknown }>();
	/** Live tasks with cancellation intent, the sources of abort cascades (spec §5.4). Every id is a key of `live`. */
	readonly intent = new Set<TaskId>();
	/**
	 * Live tasks that are not `completing`, the candidates of a reservation pass; ones found waiting leave it. A pass
	 * takes the set while it plans, so a task made a candidate meanwhile is not dropped by its stale decision.
	 */
	runnable = new Set<TaskId>();
	/**
	 * `completing` tasks the next finalize pass checks: those that started holding, and holders of ended work. A pass
	 * takes them before it plans, so a check asked for meanwhile stays for the next pass.
	 */
	readonly finalizeChecks = new Set<TaskId>();
	/** Live waiting tasks by each task in their `on`. */
	readonly waiters = new Map<TaskId, Set<TaskId>>();
	/**
	 * `failFast` waiters the next reconcile checks for a failed task in `on`: at open, when they start waiting, and when
	 * one of their tasks fails.
	 */
	readonly failFastChecks = new Set<TaskId>();
	/**
	 * Live tasks with `abandonOnRestart` found at open, from an earlier Harness. The first reservation pass abort-marks
	 * them with reason `restart`, so nothing of them or below them runs a phase again.
	 */
	readonly abandoned = new Set<TaskId>();
	/** Sleeping live tasks, due or not: the candidates of `wakeDue()`. Every id is a key of `live`. */
	readonly sleeping = new Set<TaskId>();
	/** Registry publications so far: a phase that took its snapshot at an older count ran under a replaced registry. */
	publications = 0;
	/** Sleeping calls parked at a gate that the registry or open wakes before their time (`wakeGate()`). */
	readonly gateWakes = new Set<TaskId>();
	readonly blockedListeners = new Set<() => void>();
	/** A registry snapshot that threw for the task graph was reported; it is read per record, so only once. */
	snapshotReported = false;
	reconcileScheduled = false;
	/** Reconcile passes underway with work (they may overlap): their commits finalize held outcomes and mark cascades. */
	reconcilingWork = 0;
	/** Keys the decision region underway reads (`decisionRegion()`); set only while one runs. */
	reading: Set<string> | undefined;
	cascadePending = false;
	unsubscribeRegistry: () => void = () => {};
	enabled = false;
	closing = false;
	/** Aborted at the seal: cancels the cleanups an abort must not cancel (`closeSignal()`). */
	readonly closed = new AbortController();
	dirty = false;
	draining = false;

	constructor(options: TaskSchedulerOptions) {
		this.telemetry = options.telemetry ?? NOOP_TELEMETRY_CONTEXT;
		const metrics = createTypedMetrics(this.telemetry.metrics ?? NOOP_TELEMETRY_METRICS, [DURABLE_TELEMETRY_SCHEMA]);
		this.activeMetric = metrics.upDownCounter("nycode.durable.tasks.active");
		this.durationMetric = metrics.histogram("nycode.durable.phase.duration");
		this.session = options.session;
		this.storage = options.storage;
		this.registry = options.registry;
		this.models = options.models;
		this.agent = options.agent;
		this.settings = options.settings;
		this.env = options.env;
		this.now = options.now;
		this.onWake = options.onWake;
		this.timers = options.timers;
		this.writeAtClose = options.writeAtClose;
		this.report = options.report;
		this.settleOutcome = options.settleOutcome;
		this.limitsRestarts = options.limitsRestarts;
		this.keepsAbandoned = options.keepsAbandoned;
		this.parkedAtGate = options.gated;
		this.withdrawInputs = options.withdrawInputs;
		this.conversation = options.conversation;
		this.context = options.context;
		this.readOnly = options.readOnly === true;
	}
}

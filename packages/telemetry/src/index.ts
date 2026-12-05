import { telemetryNow } from "./memory.ts";
import type { TelemetryMetricDefinition, TelemetryMetrics } from "./metrics.ts";

export type AttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];

export interface SpanAttributes {
	[name: string]: AttributeValue | undefined;
}

/** Opaque, JSON-serializable adapter-owned propagation data. */
export type TelemetryCarrier = Record<string, string>;

/** Optional transport capability implemented by the application's telemetry adapter. */
export interface TelemetryPropagation {
	inject(context: TelemetryContext): TelemetryCarrier | undefined;
	/** Absent or unknown carriers use the root; recognized identifiers are opaque strings. */
	extract(carrier: TelemetryCarrier | undefined): TelemetryContext;
}

export interface SpanLink {
	context: TelemetryContext;
	attributes?: SpanAttributes;
}

export interface SpanOptions {
	name: string;
	attributes?: SpanAttributes;
	links?: readonly SpanLink[];
}

export type SpanStatus = { status: "ok" } | { status: "error"; error?: { name: string; message: string } };

/**
 * A settled span snapshot, independent of the recording adapter. Times are milliseconds at microsecond resolution;
 * event times are relative to span start.
 */
export interface StoredSpan {
	readonly id: string;
	readonly traceId: string;
	readonly parentId?: string;
	readonly name: string;
	/** Wall-clock milliseconds since the epoch (`telemetryNow`). */
	readonly startedMs: number;
	readonly endedMs: number;
	readonly attributes: SpanAttributes;
	readonly events: readonly { readonly name: string; readonly timeMs: number; readonly attributes: SpanAttributes }[];
	readonly links: readonly {
		readonly traceId: string;
		readonly spanId: string;
		readonly attributes?: SpanAttributes;
	}[];
	readonly status: SpanStatus;
}

export interface StoredTrace {
	readonly traceId: string;
	readonly spans: readonly StoredSpan[];
}

export interface TraceQuery {
	/** Name of the earliest stored span, with span ID breaking timestamp ties. */
	readonly name?: string;
	/** All equalities must match one span; that span may be anywhere in the trace. */
	readonly attributes?: Readonly<Record<string, string | number | boolean>>;
	readonly errors?: true;
	/** Inclusive bounds on the earliest stored span's start time. */
	readonly startMin?: number;
	readonly startMax?: number;
	/** Positive page size; defaults to 20. */
	readonly limit?: number;
	/** Opaque continuation from the previous page; retain the same filters. */
	readonly cursor?: string;
}

export interface MetricQuery {
	readonly name: string;
	/** Inclusive bounds on interval start time. */
	readonly startMin?: number;
	readonly startMax?: number;
	readonly attributes?: Readonly<Record<string, string | number | boolean>>;
}

export interface StoredMetric {
	readonly intervalMs: number;
	readonly name: string;
	readonly kind: "counter" | "upDownCounter" | "histogram";
	readonly unit?: string;
	readonly attributes: SpanAttributes;
	readonly count: number;
	readonly sum: number;
	readonly min: number;
	readonly max: number;
}

/** Read settled traces without depending on a storage backend. */
export interface TelemetryStore {
	findTraces(query?: TraceQuery): Promise<{ traces: readonly StoredTrace[]; cursor?: string }>;
	getTrace(traceId: string): Promise<StoredTrace | undefined>;
	findMetrics(query: MetricQuery): Promise<readonly StoredMetric[]>;
}

/** Adapter contract for trusted typed inputs; malformed input behavior is unspecified. */
export interface TelemetryContext {
	/** Adapter capabilities remain available on child spans and extracted parents. */
	readonly metrics?: TelemetryMetrics;
	readonly propagation?: TelemetryPropagation;
	startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T>;
}

export interface TelemetrySpan extends TelemetryContext {
	addLink(link: SpanLink): void;
	addEvent(name: string, attributes?: SpanAttributes): void;
	setAttributes(attributes: SpanAttributes): void;
	setStatus(status: SpanStatus): void;
}

export type {
	HistogramOptions,
	InstrumentOptions,
	SchemaTelemetryCounter,
	SchemaTelemetryHistogram,
	TelemetryCounter,
	TelemetryHistogram,
	TelemetryMetricAttributeDefinition,
	TelemetryMetricDefinition,
	TelemetryMetrics,
	TelemetryUpDownCounter,
	TypedTelemetryMetrics,
} from "./metrics.ts";
export { createTypedMetrics } from "./metrics.ts";
export { NOOP_TELEMETRY_CONTEXT, NOOP_TELEMETRY_METRICS, NOOP_TELEMETRY_PROPAGATION } from "./noop.ts";

export type TelemetryAttributeType = "string" | "number" | "boolean" | "string[]" | "number[]" | "boolean[]";

export interface TelemetryAttributeMetadata {
	description: string;
	sensitive?: boolean;
	cardinality?: "low" | "high";
}

export type TelemetryAttributeDefinition = TelemetryAttributeMetadata &
	(
		| { type: "string"; values?: readonly string[]; examples?: readonly string[] }
		| { type: "number"; values?: readonly number[]; examples?: readonly number[] }
		| { type: "boolean"; values?: readonly boolean[]; examples?: readonly boolean[] }
		| { type: "string[]"; elementValues?: readonly string[]; examples?: readonly (readonly string[])[] }
		| { type: "number[]"; elementValues?: readonly number[]; examples?: readonly (readonly number[])[] }
		| { type: "boolean[]"; elementValues?: readonly boolean[]; examples?: readonly (readonly boolean[])[] }
	);

export type TelemetryStartAttributeDefinition = TelemetryAttributeDefinition & { required: boolean };
export type TelemetryEventAttributeDefinition = TelemetryAttributeDefinition & { required: boolean };

export interface TelemetryEventDefinition {
	description: string;
	attributes: Record<string, TelemetryEventAttributeDefinition>;
}

export type TelemetryParentDefinition =
	| { kind: "any" }
	| { kind: "root_or_external" }
	| { kind: "spans"; spans: readonly string[] };

export interface TelemetrySpanDefinition {
	description: string;
	parents: TelemetryParentDefinition;
	startAttributes: Record<string, TelemetryStartAttributeDefinition>;
	endAttributes: Record<string, TelemetryAttributeDefinition>;
	events?: Record<string, TelemetryEventDefinition>;
	status: { default: "ok"; errorWhen: string };
}

export interface TelemetrySchemaDefinition {
	version: number;
	spans: Record<string, TelemetrySpanDefinition>;
	metrics?: Record<string, TelemetryMetricDefinition>;
}

/** Typed identity helper for serializable telemetry schema data. */
export function defineTelemetrySchema<const T extends TelemetrySchemaDefinition>(schema: T): T {
	return schema;
}

type AttributeDefinitionValue<Definition extends TelemetryAttributeDefinition> = Definition extends {
	type: "string";
	values: readonly (infer Value extends string)[];
}
	? Value
	: Definition extends { type: "string" }
		? string
		: Definition extends { type: "number"; values: readonly (infer Value extends number)[] }
			? Value
			: Definition extends { type: "number" }
				? number
				: Definition extends { type: "boolean"; values: readonly (infer Value extends boolean)[] }
					? Value
					: Definition extends { type: "boolean" }
						? boolean
						: Definition extends {
									type: "string[]";
									elementValues: readonly (infer Value extends string)[];
								}
							? readonly Value[]
							: Definition extends { type: "string[]" }
								? readonly string[]
								: Definition extends {
											type: "number[]";
											elementValues: readonly (infer Value extends number)[];
										}
									? readonly Value[]
									: Definition extends { type: "number[]" }
										? readonly number[]
										: Definition extends {
													type: "boolean[]";
													elementValues: readonly (infer Value extends boolean)[];
												}
											? readonly Value[]
											: readonly boolean[];

type RequiredAttributeNames<
	Definitions extends Record<string, TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition>,
> = {
	[Name in keyof Definitions]-?: Definitions[Name]["required"] extends true ? Name : never;
}[keyof Definitions];

type OptionalAttributeNames<
	Definitions extends Record<string, TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition>,
> = Exclude<keyof Definitions, RequiredAttributeNames<Definitions>>;

export type InferRequiredAndOptionalAttributes<
	Definitions extends Record<string, TelemetryStartAttributeDefinition | TelemetryEventAttributeDefinition>,
> = keyof Definitions extends never
	? Record<string, never>
	: {
			[Name in RequiredAttributeNames<Definitions>]: AttributeDefinitionValue<Definitions[Name]>;
		} & {
			[Name in OptionalAttributeNames<Definitions>]?: AttributeDefinitionValue<Definitions[Name]>;
		};

export type InferStartAttributes<Definitions extends Record<string, TelemetryStartAttributeDefinition>> =
	InferRequiredAndOptionalAttributes<Definitions>;

export type InferOptionalAttributes<Definitions extends Record<string, TelemetryAttributeDefinition>> =
	keyof Definitions extends never
		? Record<string, never>
		: { [Name in keyof Definitions]?: AttributeDefinitionValue<Definitions[Name]> };

export type ExactTelemetryAttributes<Expected, Actual extends Expected> = Actual &
	Record<Exclude<keyof Actual, keyof Expected>, never>;

export type InferEventAttributes<Definitions extends Record<string, TelemetryEventAttributeDefinition>> =
	InferRequiredAndOptionalAttributes<Definitions>;

export type TelemetrySchemaSpanName<Schema extends TelemetrySchemaDefinition> = keyof Schema["spans"] & string;

type SchemaSpan<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = Schema["spans"][Name];

export type TelemetrySchemaSpanStartAttributes<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = SchemaSpan<Schema, Name>["startAttributes"] extends infer Definitions extends Record<
	string,
	TelemetryStartAttributeDefinition
>
	? InferStartAttributes<Definitions>
	: never;

export type TelemetrySchemaSpanEndAttributes<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = SchemaSpan<Schema, Name>["endAttributes"] extends infer Definitions extends Record<
	string,
	TelemetryAttributeDefinition
>
	? InferOptionalAttributes<Definitions>
	: never;

type SchemaSpanEvents<Schema extends TelemetrySchemaDefinition, Name extends TelemetrySchemaSpanName<Schema>> =
	SchemaSpan<Schema, Name> extends { events: infer Events extends Record<string, TelemetryEventDefinition> }
		? Events
		: Record<never, never>;

export type TelemetrySchemaSpanEventName<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = keyof SchemaSpanEvents<Schema, Name> & string;

type SchemaSpanEvent<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
	EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
> =
	SchemaSpanEvents<Schema, Name> extends infer Events
		? EventName extends keyof Events
			? Events[EventName]
			: never
		: never;

export type TelemetrySchemaSpanEventAttributes<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
	EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
> =
	SchemaSpanEvent<Schema, Name, EventName> extends {
		attributes: infer Definitions extends Record<string, TelemetryEventAttributeDefinition>;
	}
		? InferEventAttributes<Definitions>
		: never;

type SchemaSpanEventAttributeDefinitions<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
	EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
> =
	SchemaSpanEvent<Schema, Name, EventName> extends {
		attributes: infer Definitions extends Record<string, TelemetryEventAttributeDefinition>;
	}
		? Definitions
		: Record<never, never>;

type EventArguments<
	Definitions extends Record<string, TelemetryEventAttributeDefinition>,
	Attributes extends InferEventAttributes<Definitions>,
> = [RequiredAttributeNames<Definitions>] extends [never]
	? [attributes?: ExactTelemetryAttributes<InferEventAttributes<Definitions>, Attributes>]
	: [attributes: ExactTelemetryAttributes<InferEventAttributes<Definitions>, Attributes>];

export type SchemaTelemetrySpan<
	Schema extends TelemetrySchemaDefinition,
	Name extends TelemetrySchemaSpanName<Schema>,
> = Omit<TelemetrySpan, "addEvent" | "setAttributes"> & {
	addEvent<
		EventName extends TelemetrySchemaSpanEventName<Schema, Name>,
		const Attributes extends InferEventAttributes<
			SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>
		> = InferEventAttributes<SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>>,
	>(
		name: EventName,
		...args: EventArguments<SchemaSpanEventAttributeDefinitions<Schema, Name, EventName>, Attributes>
	): void;
	setAttributes<const Attributes extends TelemetrySchemaSpanEndAttributes<Schema, Name>>(
		attributes: ExactTelemetryAttributes<TelemetrySchemaSpanEndAttributes<Schema, Name>, Attributes>,
	): void;
};

export type TelemetrySchemaSpanUnion<Schema extends TelemetrySchemaDefinition> = {
	[Name in TelemetrySchemaSpanName<Schema>]: {
		name: Name;
		startAttributes: TelemetrySchemaSpanStartAttributes<Schema, Name>;
		endAttributes: TelemetrySchemaSpanEndAttributes<Schema, Name>;
		events: {
			[EventName in TelemetrySchemaSpanEventName<Schema, Name>]: TelemetrySchemaSpanEventAttributes<
				Schema,
				Name,
				EventName
			>;
		};
	};
}[TelemetrySchemaSpanName<Schema>];

type TelemetrySchemaTuple = readonly [TelemetrySchemaDefinition, ...TelemetrySchemaDefinition[]];

type SpanNameInSchema<Schema extends TelemetrySchemaDefinition> = Schema extends TelemetrySchemaDefinition
	? TelemetrySchemaSpanName<Schema>
	: never;

type SpanNameInSchemas<Schemas extends TelemetrySchemaTuple> = SpanNameInSchema<Schemas[number]>;

type SpanStartAttributesInSchema<
	Schema extends TelemetrySchemaDefinition,
	Name extends string,
> = Schema extends TelemetrySchemaDefinition
	? Name extends TelemetrySchemaSpanName<Schema>
		? TelemetrySchemaSpanStartAttributes<Schema, Name>
		: never
	: never;

type SpanInSchema<
	Schema extends TelemetrySchemaDefinition,
	Name extends string,
> = Schema extends TelemetrySchemaDefinition
	? Name extends TelemetrySchemaSpanName<Schema>
		? SchemaTelemetrySpan<Schema, Name>
		: never
	: never;

type DuplicateTelemetrySpanNames<
	Schemas extends readonly TelemetrySchemaDefinition[],
	Seen extends string = never,
> = Schemas extends readonly [
	infer Schema extends TelemetrySchemaDefinition,
	...infer Rest extends readonly TelemetrySchemaDefinition[],
]
	?
			| Extract<TelemetrySchemaSpanName<Schema>, Seen>
			| DuplicateTelemetrySpanNames<Rest, Seen | TelemetrySchemaSpanName<Schema>>
	: never;

type UniqueTelemetrySchemas<Schemas extends TelemetrySchemaTuple> = [DuplicateTelemetrySpanNames<Schemas>] extends [
	never,
]
	? unknown
	: { readonly "duplicate telemetry span names": DuplicateTelemetrySpanNames<Schemas> };

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
	value: infer Intersection,
) => void
	? Intersection
	: never;

type TypedSpanStarterForName<Schemas extends TelemetrySchemaTuple, Name extends SpanNameInSchemas<Schemas>> = <
	const Attributes extends SpanStartAttributesInSchema<Schemas[number], Name>,
	Result,
>(
	name: Name,
	attributes: ExactTelemetryAttributes<SpanStartAttributesInSchema<Schemas[number], Name>, Attributes>,
	callback: (
		span: SpanInSchema<Schemas[number], Name>,
		startChildSpan: TypedSpanStarter<Schemas>,
	) => Result | Promise<Result>,
) => Promise<Result>;

/** A per-span overload set bound to one explicit parent context and one or more schemas. */
export type TypedSpanStarter<Schemas extends TelemetrySchemaTuple> = UnionToIntersection<
	{
		[Name in SpanNameInSchemas<Schemas>]: TypedSpanStarterForName<Schemas, Name>;
	}[SpanNameInSchemas<Schemas>]
>;

function bindTypedSpanStarter<Schemas extends TelemetrySchemaTuple>(
	telemetryContext: TelemetryContext,
): TypedSpanStarter<Schemas> {
	const startSpan = (
		name: SpanNameInSchemas<Schemas>,
		attributes: SpanAttributes,
		callback: (
			span: SpanInSchema<Schemas[number], SpanNameInSchemas<Schemas>>,
			startChildSpan: TypedSpanStarter<Schemas>,
		) => unknown,
	): Promise<unknown> =>
		telemetryContext.startSpan({ name, attributes }, (span) =>
			callback(
				// Schema types only narrow event and attribute names of the same runtime span.
				span as SpanInSchema<Schemas[number], SpanNameInSchemas<Schemas>>,
				bindTypedSpanStarter<Schemas>(span),
			),
		);

	// One runtime function backs the per-name overload set, which TypeScript cannot derive from the schemas.
	return startSpan as TypedSpanStarter<Schemas>;
}

/**
 * Bind an explicit parent context to the combined span vocabulary of one or more schemas.
 * Schema values are used only for type inference; no runtime schema validation is performed.
 */
export function createTypedSpanStarter<const Schemas extends TelemetrySchemaTuple>(
	telemetryContext: TelemetryContext,
	_schemas: Schemas & UniqueTelemetrySchemas<Schemas>,
): TypedSpanStarter<Schemas> {
	return bindTypedSpanStarter<Schemas>(telemetryContext);
}

export type {
	RecordedTelemetryEvent,
	RecordedTelemetryLink,
	RecordedTelemetryMeasurement,
	RecordedTelemetrySpan,
} from "./memory.ts";
export { InMemoryTelemetryContext, telemetryNow } from "./memory.ts";

const MAX_OPERATIONAL_STRING_LENGTH = 256;
// Sensitive key filter applied at the arbitrary SpanAttributes boundary in recordStructuredSpan. A `code` segment is
// a payload (source, a one-time code) unless it names a status or exit code, which the builders below emit.
const SENSITIVE_OPERATIONAL_KEY_PATTERN =
	/(^|[._-])(token|secret|password|authorization|apikey|api_key|cookie|prompt|(?<!(?:status|exit)[._-])code|command|patch|body|payload|credential|raw_input|raw_output)([._-]|$)/i;

/** `value` without control characters (C0, DEL, C1), capped at 256 UTF-16 units and trimmed. */
function sanitizeOperationalLabel(value: string): string {
	let cleaned = "";
	// By code point, so the cap never keeps half of a surrogate pair.
	for (const char of value) {
		if (cleaned.length + char.length > MAX_OPERATIONAL_STRING_LENGTH) break;
		const code = char.charCodeAt(0);
		if (code >= 0x20 && (code < 0x7f || code > 0x9f)) cleaned += char;
	}
	return cleaned.trim();
}

function sanitizeOperationalAttributes(attributes: SpanAttributes): Readonly<SpanAttributes> {
	const sanitized: SpanAttributes = {};
	for (const [key, value] of Object.entries(attributes)) {
		if (value === undefined || SENSITIVE_OPERATIONAL_KEY_PATTERN.test(key)) continue;
		if (typeof value === "string") sanitized[key] = sanitizeOperationalLabel(value);
		else if (typeof value === "number") {
			if (Number.isFinite(value)) sanitized[key] = value;
		} else if (typeof value === "boolean") sanitized[key] = value;
		else if (Array.isArray(value)) {
			// Mapping keeps the array homogeneous; TypeScript widens it to a mixed array.
			sanitized[key] = Object.freeze(
				value.map((entry) => (typeof entry === "string" ? sanitizeOperationalLabel(entry) : entry)),
			) as AttributeValue;
		}
	}
	return Object.freeze(sanitized);
}

export type RetryTelemetryLayer = "http" | "ws" | "stream";

export interface RetrySpanAttributesInput {
	readonly attempt: number;
	readonly delayMs: number;
	readonly layer: RetryTelemetryLayer;
	readonly operation: string;
	readonly decision?: "never" | "server-directed" | "backoff" | "fallback-http" | "content-filter";
	readonly statusCode?: number;
}

export interface RetrySpanAttributes extends SpanAttributes {
	readonly "retry.attempt": number;
	readonly "retry.delay_ms": number;
	readonly "retry.layer": RetryTelemetryLayer;
	readonly "retry.operation": string;
	readonly "retry.decision"?: "never" | "server-directed" | "backoff" | "fallback-http" | "content-filter";
	readonly "http.response.status_code"?: number;
}

export function createRetrySpanAttributes(input: RetrySpanAttributesInput): Readonly<RetrySpanAttributes> {
	const attempt = Number.isFinite(input.attempt) ? Math.max(1, Math.trunc(input.attempt)) : 1;
	const delayMs = Number.isFinite(input.delayMs) ? Math.max(0, Math.round(input.delayMs)) : 0;
	return Object.freeze({
		"retry.attempt": attempt,
		"retry.delay_ms": delayMs,
		"retry.layer": input.layer,
		"retry.operation": sanitizeOperationalLabel(input.operation),
		...(input.decision !== undefined ? { "retry.decision": input.decision } : {}),
		...(input.statusCode !== undefined && Number.isFinite(input.statusCode)
			? { "http.response.status_code": Math.trunc(input.statusCode) }
			: {}),
	});
}

export type SkillTelemetryScope = "builtin" | "user" | "project" | "workspace" | "plugin" | "extension" | (string & {});

export type SkillInvocationType = "explicit" | "implicit" | "slash" | "tool" | (string & {});

export interface SkillInvocationAttributesInput {
	readonly name: string;
	readonly scope: SkillTelemetryScope;
	readonly invocationType?: SkillInvocationType;
}

export interface SkillInvocationAttributes extends SpanAttributes {
	readonly "skill.name": string;
	readonly "skill.scope": string;
	readonly "skill.invocation_type"?: string;
}

export function createSkillInvocationAttributes(
	input: SkillInvocationAttributesInput,
): Readonly<SkillInvocationAttributes> {
	return Object.freeze({
		"skill.name": sanitizeOperationalLabel(input.name),
		"skill.scope": sanitizeOperationalLabel(input.scope),
		...(input.invocationType !== undefined
			? { "skill.invocation_type": sanitizeOperationalLabel(input.invocationType) }
			: {}),
	});
}

export type SandboxTelemetryMode =
	| "none"
	| "read-only"
	| "workspace-write"
	| "danger-full-access"
	| "bwrap"
	| "seatbelt"
	| "docker"
	| (string & {});

export type SandboxTelemetryOutcome = "ok" | "denied" | "timeout" | "violation" | "error" | "fallback";

export interface SandboxOutcomeAttributesInput {
	readonly mode: SandboxTelemetryMode;
	readonly outcome: SandboxTelemetryOutcome;
	readonly exitCode?: number;
}

export interface SandboxOutcomeAttributes extends SpanAttributes {
	readonly "sandbox.mode": string;
	readonly "sandbox.outcome": SandboxTelemetryOutcome;
	readonly "sandbox.exit_code"?: number;
}

export function createSandboxOutcomeAttributes(
	input: SandboxOutcomeAttributesInput,
): Readonly<SandboxOutcomeAttributes> {
	return Object.freeze({
		"sandbox.mode": sanitizeOperationalLabel(input.mode),
		"sandbox.outcome": input.outcome,
		...(input.exitCode !== undefined && Number.isFinite(input.exitCode)
			? { "sandbox.exit_code": Math.trunc(input.exitCode) }
			: {}),
	});
}

export const OPERATIONAL_TELEMETRY_SCHEMA = defineTelemetrySchema({
	version: 1,
	spans: {
		retry: {
			description: "Provider or transport retry attempt without prompt or credential payloads",
			parents: { kind: "any" },
			startAttributes: {
				"retry.attempt": { type: "number", required: true, description: "1-based retry attempt counter" },
				"retry.delay_ms": {
					type: "number",
					required: true,
					description: "Scheduled wait duration in milliseconds",
				},
				"retry.layer": {
					type: "string",
					required: true,
					values: ["http", "ws", "stream"],
					description: "Transport layer performing the retry",
				},
				"retry.operation": { type: "string", required: true, description: "Logical operation identifier" },
				"retry.decision": {
					type: "string",
					required: false,
					values: ["never", "server-directed", "backoff", "fallback-http", "content-filter"],
					description: "Classifier decision that triggered the retry or fallback",
				},
				"http.response.status_code": {
					type: "number",
					required: false,
					description: "HTTP status code when available",
				},
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "The retry attempt itself fails" },
		},
		skill_invocation: {
			description: "Skill activation metadata without prompt or file contents",
			parents: { kind: "any" },
			startAttributes: {
				"skill.name": { type: "string", required: true, description: "Skill identifier" },
				"skill.scope": { type: "string", required: true, description: "Skill discovery scope" },
				"skill.invocation_type": { type: "string", required: false, description: "How the skill was invoked" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Skill loading or invocation fails" },
		},
		sandbox_outcome: {
			description: "Sandbox execution outcome without command or output payloads",
			parents: { kind: "any" },
			startAttributes: {
				"sandbox.mode": { type: "string", required: true, description: "Active sandbox enforcement mode" },
				"sandbox.outcome": {
					type: "string",
					required: true,
					values: ["ok", "denied", "timeout", "violation", "error", "fallback"],
					description: "Terminal outcome of the sandboxed execution",
				},
				"sandbox.exit_code": { type: "number", required: false, description: "Process exit code when settled" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Sandbox execution is denied, violates policy, or errors" },
		},
	},
} as const);

export interface TelemetryCollector {
	recordSpan(span: StoredSpan): void;
	getSpans?(): readonly StoredSpan[];
}

export interface BufferedTelemetryCollector extends Required<TelemetryCollector> {
	clear(): void;
}

export function createTelemetryCollector(options?: { readonly maxSpans?: number }): BufferedTelemetryCollector {
	const maxSpans = options?.maxSpans !== undefined && options.maxSpans > 0 ? Math.trunc(options.maxSpans) : 1000;
	const spans: StoredSpan[] = [];
	return {
		recordSpan(span: StoredSpan): void {
			if (spans.length >= maxSpans) spans.shift();
			spans.push(span);
		},
		getSpans(): readonly StoredSpan[] {
			return [...spans];
		},
		clear(): void {
			spans.length = 0;
		},
	};
}

export interface StructuredSpanEventInput {
	readonly name: string;
	readonly timeMs?: number;
	readonly attributes?: SpanAttributes;
}

export interface StructuredSpanRecordOptions {
	readonly name: string;
	readonly attributes: SpanAttributes;
	readonly id?: string;
	readonly traceId?: string;
	readonly parentId?: string;
	readonly startedMs?: number;
	readonly endedMs?: number;
	readonly events?: readonly StructuredSpanEventInput[];
	readonly links?: StoredSpan["links"];
	readonly status?: SpanStatus;
}

/** Build a sanitized `StoredSpan` with non-sensitive operational metadata and record it when `collector` is set. */
export function recordStructuredSpan(
	collector: TelemetryCollector | undefined,
	options: StructuredSpanRecordOptions,
): StoredSpan {
	const now = telemetryNow();
	const startedMs = options.startedMs !== undefined && Number.isFinite(options.startedMs) ? options.startedMs : now;
	const endedMs =
		options.endedMs !== undefined && Number.isFinite(options.endedMs)
			? Math.max(startedMs, options.endedMs)
			: Math.max(startedMs, now);
	const status: SpanStatus =
		options.status === undefined || options.status.status === "ok"
			? { status: "ok" }
			: options.status.error
				? {
						status: "error",
						error: {
							name: sanitizeOperationalLabel(options.status.error.name),
							message: sanitizeOperationalLabel(options.status.error.message),
						},
					}
				: { status: "error" };

	const events = Object.freeze(
		(options.events ?? []).map((event) =>
			Object.freeze({
				name: sanitizeOperationalLabel(event.name),
				timeMs: event.timeMs !== undefined && Number.isFinite(event.timeMs) ? Math.max(0, event.timeMs) : 0,
				attributes: sanitizeOperationalAttributes(event.attributes ?? {}),
			}),
		),
	);
	const links = Object.freeze(
		(options.links ?? []).map((link) =>
			Object.freeze({
				traceId: sanitizeOperationalLabel(link.traceId),
				spanId: sanitizeOperationalLabel(link.spanId),
				...(link.attributes ? { attributes: sanitizeOperationalAttributes(link.attributes) } : {}),
			}),
		),
	);
	const parentId = sanitizeOperationalLabel(options.parentId ?? "");
	const span: StoredSpan = Object.freeze({
		// An id that is absent, or empty once sanitized, is generated.
		id: sanitizeOperationalLabel(options.id ?? "") || crypto.randomUUID(),
		traceId: sanitizeOperationalLabel(options.traceId ?? "") || crypto.randomUUID(),
		...(parentId ? { parentId } : {}),
		name: sanitizeOperationalLabel(options.name),
		startedMs,
		endedMs,
		attributes: sanitizeOperationalAttributes(options.attributes),
		events,
		links,
		status,
	});
	collector?.recordSpan(span);
	return span;
}

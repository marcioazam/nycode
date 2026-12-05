import {
	createTypedMetrics,
	defineTelemetrySchema,
	type HistogramOptions,
	type InstrumentOptions,
	type OtlpMetricInput,
	type SpanAttributes,
	type TelemetryMetrics,
} from "@nycode/ai";

export const DIAG_TELEMETRY_SCHEMA = defineTelemetrySchema({
	version: 1,
	spans: {},
	metrics: {
		"nycode.session.count": {
			kind: "counter",
			description: "Number of agent sessions started",
			unit: "{session}",
			attributes: {
				start_type: { type: "string", description: "Session start type", required: true, cardinality: "low" },
				subagent: {
					type: "boolean",
					description: "Whether session is a subagent",
					required: true,
					cardinality: "low",
				},
			},
		},
		"nycode.token.usage": {
			kind: "counter",
			description: "LLM token usage by token type",
			unit: "{token}",
			attributes: {
				provider: { type: "string", description: "Provider name", required: true, cardinality: "low" },
				model: { type: "string", description: "Model identifier", required: true, cardinality: "low" },
				"token.type": {
					type: "string",
					values: ["input", "output", "cache_read", "cache_creation_5m", "cache_creation_1h"],
					description: "Token bucket category",
					required: true,
					cardinality: "low",
				},
			},
		},
		"nycode.cost.usage": {
			kind: "counter",
			description: "Estimated LLM API cost in USD",
			unit: "USD",
			attributes: {
				provider: { type: "string", description: "Provider name", required: true, cardinality: "low" },
				model: { type: "string", description: "Model identifier", required: true, cardinality: "low" },
				effort: { type: "string", description: "Reasoning effort level", required: false, cardinality: "low" },
				subagent: {
					type: "boolean",
					description: "Whether recorded in a subagent",
					required: true,
					cardinality: "low",
				},
			},
		},
		"nycode.tool.calls": {
			kind: "counter",
			description: "Completed tool executions",
			unit: "{call}",
			attributes: {
				"tool.name": { type: "string", description: "Tool name", required: true, cardinality: "low" },
				is_error: {
					type: "boolean",
					description: "Whether tool execution failed",
					required: true,
					cardinality: "low",
				},
			},
		},
		"nycode.tool.duration_ms": {
			kind: "histogram",
			description: "Tool execution duration in milliseconds",
			unit: "ms",
			boundaries: [10, 50, 200, 1000, 5000, 30000],
			attributes: {
				"tool.name": { type: "string", description: "Tool name", required: true, cardinality: "low" },
				is_error: {
					type: "boolean",
					description: "Whether tool execution failed",
					required: true,
					cardinality: "low",
				},
			},
		},
		"nycode.llm.duration_ms": {
			kind: "histogram",
			description: "LLM request duration in milliseconds",
			unit: "ms",
			boundaries: [100, 500, 2000, 5000, 15000, 60000],
			attributes: {
				provider: { type: "string", description: "Provider name", required: true, cardinality: "low" },
				model: { type: "string", description: "Model identifier", required: true, cardinality: "low" },
			},
		},
		"nycode.api.errors": {
			kind: "counter",
			description: "Failed LLM API calls",
			unit: "{error}",
			attributes: {
				provider: { type: "string", description: "Provider name", required: true, cardinality: "low" },
				model: { type: "string", description: "Model identifier", required: true, cardinality: "low" },
				"error.kind": { type: "string", description: "Error classification", required: true, cardinality: "low" },
			},
		},
	},
});

export type DiagTypedMetrics = ReturnType<typeof createTypedMetrics<readonly [typeof DIAG_TELEMETRY_SCHEMA]>>;

interface AggregatePoint {
	kind: "counter" | "upDownCounter" | "histogram";
	name: string;
	unit?: string;
	description?: string;
	attributes: SpanAttributes;
	startTimeMs: number;
	endTimeMs: number;
	count: number;
	sum: number;
	min: number;
	max: number;
	boundaries?: readonly number[];
	bucketCounts?: number[];
}

function stableAttrsKey(attributes: SpanAttributes | undefined): string {
	if (!attributes) return "";
	return Object.keys(attributes)
		.sort()
		.filter((k) => attributes[k] !== undefined)
		.map((k) => `${k}=${JSON.stringify(attributes[k])}`)
		.join("\0");
}

function cleanAttributes(attributes: SpanAttributes | undefined): SpanAttributes {
	if (!attributes) return {};
	const out: SpanAttributes = {};
	for (const [k, v] of Object.entries(attributes)) {
		if (v !== undefined) out[k] = v;
	}
	return out;
}

export function createOtlpMetricsBuffer(agora: () => number = Date.now): {
	metrics: TelemetryMetrics;
	typed: DiagTypedMetrics;
	flush(): OtlpMetricInput[];
} {
	const points = new Map<string, AggregatePoint>();

	const recordPoint = (
		kind: AggregatePoint["kind"],
		name: string,
		value: number,
		attributes: SpanAttributes | undefined,
		options?: HistogramOptions,
	): void => {
		if (!Number.isFinite(value)) return;
		if (kind === "counter" && value < 0) return;
		const now = agora();
		const key = `${kind}\0${name}\0${stableAttrsKey(attributes)}`;
		let point = points.get(key);
		if (!point) {
			const boundaries = kind === "histogram" ? options?.boundaries : undefined;
			point = {
				kind,
				name,
				...(options?.unit !== undefined ? { unit: options.unit } : {}),
				...(options?.description !== undefined ? { description: options.description } : {}),
				attributes: cleanAttributes(attributes),
				startTimeMs: now,
				endTimeMs: now,
				count: 0,
				sum: 0,
				min: value,
				max: value,
				...(boundaries !== undefined
					? { boundaries, bucketCounts: Array.from({ length: boundaries.length + 1 }, () => 0) }
					: {}),
			};
			points.set(key, point);
		}
		point.count += 1;
		point.sum += value;
		if (value < point.min) point.min = value;
		if (value > point.max) point.max = value;
		point.endTimeMs = now;
		if (point.boundaries && point.bucketCounts) {
			let idx = point.boundaries.length;
			for (const [i, boundary] of point.boundaries.entries()) {
				if (value <= boundary) {
					idx = i;
					break;
				}
			}
			point.bucketCounts[idx] = (point.bucketCounts[idx] ?? 0) + 1;
		}
	};

	const metrics: TelemetryMetrics = {
		counter(name: string, options?: InstrumentOptions) {
			return {
				add: (value: number, attributes?: SpanAttributes) =>
					recordPoint("counter", name, value, attributes, options),
			};
		},
		upDownCounter(name: string, options?: InstrumentOptions) {
			return {
				add: (value: number, attributes?: SpanAttributes) =>
					recordPoint("upDownCounter", name, value, attributes, options),
			};
		},
		histogram(name: string, options?: HistogramOptions) {
			return {
				record: (value: number, attributes?: SpanAttributes) =>
					recordPoint("histogram", name, value, attributes, options),
			};
		},
	};

	const typed = createTypedMetrics(metrics, [DIAG_TELEMETRY_SCHEMA] as const);

	return {
		metrics,
		typed,
		flush(): OtlpMetricInput[] {
			const out: OtlpMetricInput[] = [];
			for (const p of points.values()) {
				out.push({
					intervalMs: p.startTimeMs,
					startTimeMs: p.startTimeMs,
					endTimeMs: p.endTimeMs,
					name: p.name,
					kind: p.kind,
					...(p.unit !== undefined ? { unit: p.unit } : {}),
					...(p.description !== undefined ? { description: p.description } : {}),
					attributes: p.attributes,
					count: p.count,
					sum: p.sum,
					min: p.min,
					max: p.max,
					...(p.boundaries !== undefined ? { boundaries: p.boundaries } : {}),
					...(p.bucketCounts !== undefined ? { bucketCounts: p.bucketCounts } : {}),
				});
			}
			points.clear();
			return out;
		},
	};
}

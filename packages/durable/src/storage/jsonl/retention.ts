// What recovery decides from the markers of `main.jsonl` before it replays them: which documents keep only their
// current state, which tasks ended, the latest base of each current-only document, and the confirmation of one
// sidecar record by its marker.

import type { DocumentId, Seq, TaskId } from "../../types.ts";
import { isCurrentOnly } from "../document-rules.ts";
import { JsonlCorruptionError } from "./errors.ts";
import { type MainMarker, type ParsedLine, type SidecarRecord, sidecarFileName, sidecarKey } from "./format.ts";

/** The sidecar records the markers make unnecessary, and the tasks whose sidecar stays live. */
export type Retention = {
	readonly currentOnlyDocuments: ReadonlySet<DocumentId>;
	readonly retiredCurrentOnlyDocuments: ReadonlySet<DocumentId>;
	/** Per task, whether its last write is a sidecar (live) rather than a final record. */
	readonly finalTaskIsLive: ReadonlyMap<TaskId, boolean>;
	readonly latestBases: ReadonlyMap<DocumentId, SidecarRecord>;
	readonly terminalTasks: ReadonlySet<TaskId>;
	/** Whether the record at `seq`/`ordinal` of current-only document `id` comes before its latest base. */
	readonly isBeforeLatestBase: (id: DocumentId, seq: Seq, ordinal: number) => boolean;
};

/** The retention `markers` decide, with `recordByKey` the sidecar records read, keyed by `sidecarKey`. */
export function planRetention(
	markers: readonly ParsedLine<MainMarker>[],
	recordByKey: ReadonlyMap<string, ParsedLine<SidecarRecord>>,
): Retention {
	const currentOnlyDocuments = new Set<DocumentId>();
	const retiredDocuments = new Set<DocumentId>();
	const finalTaskIsLive = new Map<TaskId, boolean>();
	for (const { value: marker } of markers) {
		for (const operation of marker.writes) {
			if (operation.type === "document.create") {
				if (isCurrentOnly(operation.record)) currentOnlyDocuments.add(operation.record.id);
			} else if (operation.type === "document.retire") {
				retiredDocuments.add(operation.id);
			} else if (operation.type === "task") {
				finalTaskIsLive.set(operation.value.id, false);
			} else if (operation.type === "task.sidecar") {
				finalTaskIsLive.set(operation.id, true);
			}
		}
	}
	const retiredCurrentOnlyDocuments = new Set([...retiredDocuments].filter((id) => currentOnlyDocuments.has(id)));

	const latestBases = new Map<DocumentId, SidecarRecord>();
	for (const { value: marker } of markers) {
		for (const operation of marker.writes) {
			if (operation.type !== "document.create" && operation.type !== "document.change") continue;
			const id = operation.type === "document.create" ? operation.record.id : operation.id;
			if (!currentOnlyDocuments.has(id)) continue;
			const record = recordByKey.get(sidecarKey(sidecarFileName("doc", id), marker.seq, operation.ordinal))?.value;
			if (
				record?.payload.type !== "document" ||
				record.payload.id !== id ||
				record.payload.content.kind !== "base"
			) {
				continue;
			}
			const previous = latestBases.get(id);
			if (
				previous === undefined ||
				record.seq > previous.seq ||
				(record.seq === previous.seq && record.ordinal > previous.ordinal)
			) {
				latestBases.set(id, record);
			}
		}
	}

	const isBeforeLatestBase = (id: DocumentId, seq: Seq, ordinal: number): boolean => {
		const base = latestBases.get(id);
		return base !== undefined && (seq < base.seq || (seq === base.seq && ordinal < base.ordinal));
	};
	const terminalTasks = new Set([...finalTaskIsLive].filter(([, live]) => !live).map(([id]) => id));
	return {
		currentOnlyDocuments,
		retiredCurrentOnlyDocuments,
		finalTaskIsLive,
		latestBases,
		terminalTasks,
		isBeforeLatestBase,
	};
}

/**
 * The sidecar record `marker` confirms at `ordinal` in `file`, added to `confirmed`; undefined when it is missing and
 * `optional` (a record a later commit reclaimed). A record confirmed twice, or a required one missing, is corruption.
 */
export function confirmRecord(
	marker: MainMarker,
	ordinal: number,
	file: string,
	recordByKey: ReadonlyMap<string, ParsedLine<SidecarRecord>>,
	confirmed: Set<string>,
	optional: boolean,
): SidecarRecord | undefined {
	const key = sidecarKey(file, marker.seq, ordinal);
	if (confirmed.has(key)) throw new JsonlCorruptionError(`Sidecar record is confirmed more than once`);
	const line = recordByKey.get(key);
	if (line === undefined) {
		if (optional) return undefined;
		throw new JsonlCorruptionError(`Missing confirmed sidecar record ${file} at sequence ${marker.seq}`);
	}
	confirmed.add(key);
	return line.value;
}

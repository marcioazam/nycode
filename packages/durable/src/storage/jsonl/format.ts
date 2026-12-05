import type { JsonValue } from "@nycode/chord/json";
import type { FileError } from "../../env/index.ts";
import { seqFromNumber } from "../../ids.ts";
import type { DocumentCreate, DocumentId, Seq, TaskId, TaskRecord } from "../../types.ts";
import type { DocumentContent, StorageWrite } from "../types.ts";
import { JsonlCorruptionError } from "./errors.ts";

// The JSONL storage format: the main file's commit markers and the sidecar records, their lines, and how a line read
// back is parsed and checked.

export const FORMAT_VERSION = 1;
export const MAIN_FILE = "main.jsonl";
export const RECLAIM_SUFFIX = ".reclaim";
/** Read-only opens retried after racing a writer's commits; each retry means another commit landed meanwhile. */
export const READ_ONLY_OPEN_ATTEMPTS = 5;
export const textDecoder = new TextDecoder("utf-8", { fatal: true });

export type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

export type MainOperation =
	| Extract<StorageWrite, { readonly type: "conversation" | "entry" | "submission" | "document.retire" }>
	| { readonly type: "task"; readonly value: StoredTask }
	| { readonly type: "task.sidecar"; readonly id: TaskId; readonly ordinal: number }
	| { readonly type: "document.create"; readonly record: DocumentCreate; readonly ordinal: number }
	| { readonly type: "document.change"; readonly id: DocumentId; readonly ordinal: number };

export type MainMarker = {
	readonly format: typeof FORMAT_VERSION;
	readonly type: "commit";
	readonly seq: Seq;
	readonly writes: readonly MainOperation[];
};

export type SidecarPayload =
	| { readonly type: "task"; readonly value: StoredTask }
	| { readonly type: "document"; readonly id: DocumentId; readonly content: DocumentContent };

export type SidecarRecord = {
	readonly format: typeof FORMAT_VERSION;
	readonly type: "record";
	readonly seq: Seq;
	readonly ordinal: number;
	readonly payload: SidecarPayload;
};

export type ParsedLine<T> = {
	readonly value: T;
	readonly start: number;
};

export type ParsedFile<T> = {
	readonly path: string;
	readonly lines: readonly ParsedLine<T>[];
	/** Bytes read, a torn final line included; 0 for a missing file. */
	readonly size: number;
};

export type EncodedCommit = {
	readonly marker: string;
	readonly sidecars: ReadonlyMap<string, string>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

export const sidecarFileName = (kind: "doc" | "task", id: DocumentId | TaskId): string => `${kind}-${id}.jsonl`;

export const isSidecarFileName = (name: string): boolean => /^(?:doc|task)-(?:0|[1-9]\d*)\.jsonl$/.test(name);

export const isReclaimFileName = (name: string): boolean => /^(?:doc|task)-(?:0|[1-9]\d*)\.jsonl\.reclaim$/.test(name);

export const sidecarKey = (file: string, seq: Seq, ordinal: number): string => JSON.stringify([file, seq, ordinal]);

export const jsonLine = (value: MainMarker | SidecarRecord): string => `${JSON.stringify(value)}\n`;

export const errorFromFile = (action: string, error: FileError): Error =>
	new Error(`JSONL ${action} failed: ${error.message}`, { cause: error });

const parseJson = (text: string, description: string): unknown => {
	try {
		return JSON.parse(text) as unknown;
	} catch (error) {
		throw new JsonlCorruptionError(`Malformed complete ${description}`, error instanceof Error ? error : undefined);
	}
};

const validateMainOperation = (value: unknown, description: string): MainOperation => {
	if (!isObject(value) || typeof value.type !== "string") {
		throw new JsonlCorruptionError(`Invalid write in ${description}`);
	}
	switch (value.type) {
		case "conversation":
		case "entry":
		case "submission":
			if (!isObject(value.value) || !isSafeInteger(value.value.id)) {
				throw new JsonlCorruptionError(`Invalid ${value.type} write in ${description}`);
			}
			return value as MainOperation;
		case "task":
			if (
				!isObject(value.value) ||
				!isSafeInteger(value.value.id) ||
				!isObject(value.value.state) ||
				value.value.state.status !== "terminal"
			) {
				throw new JsonlCorruptionError(`Invalid terminal task write in ${description}`);
			}
			return value as MainOperation;
		case "document.retire":
			if (!isSafeInteger(value.id)) throw new JsonlCorruptionError(`Invalid document retirement in ${description}`);
			return value as MainOperation;
		case "task.sidecar":
			if (!isSafeInteger(value.id) || !isSafeInteger(value.ordinal) || value.ordinal < 0) {
				throw new JsonlCorruptionError(`Invalid task sidecar write in ${description}`);
			}
			return value as MainOperation;
		case "document.create":
			if (
				!isObject(value.record) ||
				!isSafeInteger(value.record.id) ||
				!isSafeInteger(value.ordinal) ||
				value.ordinal < 0
			) {
				throw new JsonlCorruptionError(`Invalid document creation in ${description}`);
			}
			return value as MainOperation;
		case "document.change":
			if (!isSafeInteger(value.id) || !isSafeInteger(value.ordinal) || value.ordinal < 0) {
				throw new JsonlCorruptionError(`Invalid document change in ${description}`);
			}
			return value as MainOperation;
		default:
			throw new JsonlCorruptionError(`Unknown write type in ${description}`);
	}
};

export const parseMainMarker = (text: string, line: number): MainMarker => {
	const description = `${MAIN_FILE} line ${line}`;
	const value = parseJson(text, description);
	if (
		!isObject(value) ||
		value.format !== FORMAT_VERSION ||
		value.type !== "commit" ||
		!isSafeInteger(value.seq) ||
		value.seq < 1 ||
		!Array.isArray(value.writes)
	) {
		throw new JsonlCorruptionError(`Invalid commit marker in ${description}`);
	}
	return {
		format: FORMAT_VERSION,
		type: "commit",
		seq: seqFromNumber(value.seq),
		writes: value.writes.map((write) => validateMainOperation(write, description)),
	};
};

const validateDocumentContent = (value: unknown, description: string): DocumentContent => {
	if (!isObject(value) || !isSafeInteger(value.version) || value.version < 1) {
		throw new JsonlCorruptionError(`Invalid document content in ${description}`);
	}
	if (value.kind === "base" && isObject(value.value)) return value as DocumentContent;
	if (value.kind === "delta" && Array.isArray(value.ops)) return value as DocumentContent;
	throw new JsonlCorruptionError(`Invalid document content in ${description}`);
};

export const parseSidecarRecord = (text: string, file: string, line: number): SidecarRecord => {
	const description = `${file} line ${line}`;
	const value = parseJson(text, description);
	if (
		!isObject(value) ||
		value.format !== FORMAT_VERSION ||
		value.type !== "record" ||
		!isSafeInteger(value.seq) ||
		value.seq < 1 ||
		!isSafeInteger(value.ordinal) ||
		value.ordinal < 0 ||
		!isObject(value.payload) ||
		typeof value.payload.type !== "string"
	) {
		throw new JsonlCorruptionError(`Invalid sidecar record in ${description}`);
	}
	if (value.payload.type === "task") {
		if (
			!isObject(value.payload.value) ||
			!isSafeInteger(value.payload.value.id) ||
			!isObject(value.payload.value.state) ||
			value.payload.value.state.status === "terminal"
		) {
			throw new JsonlCorruptionError(`Invalid live task record in ${description}`);
		}
	} else if (value.payload.type === "document") {
		if (!isSafeInteger(value.payload.id)) {
			throw new JsonlCorruptionError(`Invalid document record in ${description}`);
		}
		validateDocumentContent(value.payload.content, description);
	} else {
		throw new JsonlCorruptionError(`Unknown sidecar record type in ${description}`);
	}
	return value as SidecarRecord;
};

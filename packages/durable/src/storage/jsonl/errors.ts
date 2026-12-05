// The errors JsonlStorage throws: corruption on disk, a write to a read-only open, a poisoned store.

export class JsonlCorruptionError extends Error {
	constructor(message: string, cause?: Error) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = "JsonlCorruptionError";
	}
}

/** `commit()` on a storage opened with `readOnly: true`. Nothing was written. */
export class JsonlStorageReadOnlyError extends Error {
	constructor() {
		super("JSONL storage is open read-only");
		this.name = "JsonlStorageReadOnlyError";
	}
}

export class JsonlStoragePoisonedError extends Error {
	constructor(cause: Error) {
		super("JSONL storage is poisoned and must be reopened", { cause });
		this.name = "JsonlStoragePoisonedError";
	}
}

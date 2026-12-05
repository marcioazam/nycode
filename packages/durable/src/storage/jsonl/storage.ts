import type { Context } from "@nycode/chord/context";
import type { FileSystem } from "../../env/index.ts";
import { StorageRequestError } from "../../errors.ts";
import { idFromNumber } from "../../ids.ts";
import type { CommitResult } from "../../session-types.ts";
import type { ConversationId, DocumentId, EntryId, Id, Seq, SubmissionId, TaskId } from "../../types.ts";
import { isCurrentOnly } from "../document-rules.ts";
import { MemoryStorage } from "../memory.ts";
import type {
	ConversationQuery,
	Cursor,
	DocumentAddress,
	DocumentContent,
	DocumentPoint,
	DocumentQuery,
	EntryQuery,
	Storage,
	StorageWrite,
	SubmissionQuery,
	TaskQuery,
} from "../types.ts";
import { JsonlCorruptionError, JsonlStoragePoisonedError, JsonlStorageReadOnlyError } from "./errors.ts";
import {
	type EncodedCommit,
	errorFromFile,
	FORMAT_VERSION,
	isReclaimFileName,
	isSidecarFileName,
	jsonLine,
	MAIN_FILE,
	type MainMarker,
	type MainOperation,
	type ParsedFile,
	type ParsedLine,
	parseMainMarker,
	parseSidecarRecord,
	READ_ONLY_OPEN_ATTEMPTS,
	RECLAIM_SUFFIX,
	type SidecarPayload,
	type SidecarRecord,
	type StoredTask,
	sidecarFileName,
	sidecarKey,
	textDecoder,
} from "./format.ts";
import { confirmRecord, planRetention } from "./retention.ts";

export type JsonlStorageOptions = {
	/** Flush every affected sidecar before appending the main marker. Defaults to false. */
	readonly fsync?: boolean;
	/**
	 * Open without writing, for a viewer of a directory another process may be writing: recovery skips torn final lines
	 * and unconfirmed sidecar tails in memory instead of truncating them, reclaims nothing, and creates no directory.
	 * The storage holds the state committed at open and `commit()` rejects. Defaults to false.
	 */
	readonly readOnly?: boolean;
};

/** Portable JSONL implementation of the storage contract. */
export class JsonlStorage implements Storage {
	private readonly fs: FileSystem;
	private readonly directory: string;
	private readonly mainPath: string;
	private readonly fsync: boolean;
	private readonly readOnly: boolean;
	private readonly memory = new MemoryStorage();
	private readonly currentOnlyDocuments = new Set<DocumentId>();
	private readonly liveTaskSidecars = new Set<TaskId>();
	/**
	 * The sidecar files whose names are on disk with `fsync`: listed at open, or created by a commit that flushed the
	 * directory. A file a reclamation renamed or removed leaves it, so the next commit that appends to it flushes the
	 * directory before its marker.
	 */
	private readonly durableSidecars = new Set<string>();
	private closed = false;
	/** Bytes of `main.jsonl` recovery read (`mainChanged()`). */
	private mainSize = 0;
	private poisonError: JsonlStoragePoisonedError | undefined;
	/** Settles once the batch being appended is; its batches are in memory already (`commit()`). */
	private writing: Promise<void> | undefined;

	private constructor(fs: FileSystem, directory: string, mainPath: string, options: JsonlStorageOptions) {
		this.fs = fs;
		this.directory = directory;
		this.mainPath = mainPath;
		this.fsync = options.fsync ?? false;
		this.readOnly = options.readOnly ?? false;
	}

	/**
	 * Open or create a JSONL storage directory using the supplied filesystem. With `readOnly`, open an existing one
	 * without writing; a recovery that fails while `main.jsonl` changes raced a writer's commit and is retried.
	 */
	static async open(
		directory: string,
		fs: FileSystem,
		context: Context,
		options: JsonlStorageOptions = {},
	): Promise<JsonlStorage> {
		const absolute = await fs.absolutePath(directory, context);
		if (!absolute.ok) throw errorFromFile("path resolution", absolute.error);
		if (options.readOnly !== true) {
			const made = options.fsync === true ? await missingDirectories(fs, absolute.value, context) : [];
			const created = await fs.createDir(absolute.value, { recursive: true }, context);
			if (!created.ok) throw errorFromFile("directory creation", created.error);
			// A directory the open made has its name in its parent, which only a flush of the parent puts on disk. An open
			// that stopped between creating and flushing leaves those names to the system's own write-back.
			for (const dir of made) {
				const flushed = await fs.flushDir(await parentOf(fs, dir, context), context);
				if (!flushed.ok) throw errorFromFile("flush of a new directory's parent", flushed.error);
			}
		}
		const mainPathResult = await fs.joinPath([absolute.value, MAIN_FILE], context);
		if (!mainPathResult.ok) throw errorFromFile("path join", mainPathResult.error);
		for (let attempt = 1; ; attempt++) {
			const storage = new JsonlStorage(fs, absolute.value, mainPathResult.value, options);
			try {
				await storage.recover(context);
				return storage;
			} catch (error) {
				if (
					!storage.readOnly ||
					attempt === READ_ONLY_OPEN_ATTEMPTS ||
					!(error instanceof JsonlCorruptionError) ||
					!(await storage.mainChanged(context))
				) {
					throw error;
				}
			}
		}
	}

	/**
	 * Commit `batches` with one append per affected file: every batch's sidecar records first, then their markers in one
	 * write of `main.jsonl`. Each batch is checked against the state the earlier ones left, so memory applies each one
	 * as it passes, and reads wait until the appends are done; the first batch refused ends the batch. A torn append of
	 * the markers recovers a shorter complete prefix; any failure once a batch applied poisons the storage.
	 */
	async commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		context: Context,
	): Promise<CommitResult> {
		this.assertUsable();
		if (this.readOnly) throw new JsonlStorageReadOnlyError();
		const seqs: Seq[] = [];
		const encoded: EncodedCommit[] = [];
		const reclamations = new Map<string, string>();
		let refused: { readonly error: unknown } | undefined;
		const writing = Promise.withResolvers<void>();
		this.writing = writing.promise;
		try {
			for (const writes of batches) {
				let prepared: ReturnType<MemoryStorage["prepareCommit"]>;
				try {
					prepared = this.memory.prepareCommit(writes);
				} catch (error) {
					refused = { error };
					break;
				}
				const commit = this.encodeCommit(prepared.seq, prepared.writes);
				// A sidecar an earlier batch replaces keeps what the later ones append, unless they replace it again.
				for (const [file, content] of commit.sidecars) {
					const replacement = reclamations.get(file);
					if (replacement !== undefined) reclamations.set(file, replacement + content);
				}
				for (const [file, content] of this.planReclamations(prepared.writes, commit))
					reclamations.set(file, content);
				seqs.push(prepared.apply());
				this.adoptSidecarState(prepared.writes);
				encoded.push(commit);
			}
			if (encoded.length > 0) await this.append(encoded, context);
		} catch (error) {
			// Memory runs ahead of the file: once a batch applied, any failure poisons the storage before the reads
			// waiting on the append go on, so none of them returns what is not stored.
			if (seqs.length === 0) throw error;
			throw this.poison(error instanceof Error ? error : new Error("JSONL commit failed", { cause: error }));
		} finally {
			this.writing = undefined;
			writing.resolve();
		}
		// The markers are appended: the batches are durable. Reclaiming sidecars comes after the receipts.
		for (const [index, seq] of seqs.entries()) receive(index, seq);
		await this.reclaimSidecars(reclamations, context);
		return refused === undefined
			? { kind: "stored", stored: seqs.length }
			: { kind: "refused", stored: seqs.length, refused: refused.error };
	}

	/** Append the sidecar records of `commits`, flushed with `fsync`, then their markers in one write of `main.jsonl`. */
	private async append(commits: readonly EncodedCommit[], context: Context): Promise<void> {
		const contents = new Map<string, string>();
		for (const commit of commits) {
			for (const [file, content] of commit.sidecars) contents.set(file, (contents.get(file) ?? "") + content);
		}
		const sidecars = await Promise.all(
			[...contents].map(async ([file, content]) => ({
				file,
				content,
				path: await this.resolveFile(file, context),
			})),
		);
		for (const sidecar of sidecars) {
			const result = await this.fs.appendFile(sidecar.path, sidecar.content, context);
			if (!result.ok) throw this.poison(errorFromFile(`append to ${sidecar.file}`, result.error));
		}
		if (this.fsync) {
			for (const sidecar of sidecars) {
				const result = await this.fs.flushFile(sidecar.path, context);
				if (!result.ok) throw this.poison(errorFromFile(`flush of ${sidecar.file}`, result.error));
			}
			// A sidecar this commit created (or one a reclamation replaced) has its content on disk, its name not yet:
			// a marker that survived it would make the next open fail as corrupt.
			if (sidecars.some((sidecar) => !this.durableSidecars.has(sidecar.file))) {
				const result = await this.fs.flushDir(this.directory, context);
				if (!result.ok) throw this.poison(errorFromFile("flush of the storage directory", result.error));
				for (const sidecar of sidecars) this.durableSidecars.add(sidecar.file);
			}
		}
		const markers = commits.map((commit) => commit.marker).join("");
		const marker = await this.fs.appendFile(this.mainPath, markers, context);
		if (!marker.ok) throw this.poison(errorFromFile(`append to ${MAIN_FILE}`, marker.error));
	}

	async mintId<I extends Id<string>>(): Promise<I> {
		return this.store.mintId<I>();
	}

	async conversation(id: ConversationId, context: Context) {
		return (await this.readable()).conversation(id, context);
	}

	async scanConversations(query: ConversationQuery, limit: number, cursor: Cursor | undefined, context: Context) {
		return (await this.readable()).scanConversations(query, limit, cursor, context);
	}

	entry(id: EntryId, context: Context): ReturnType<Storage["entry"]>;
	entry(conversationId: ConversationId, id: EntryId, context: Context): ReturnType<Storage["entry"]>;
	async entry(idOrConversationId: EntryId | ConversationId, idOrContext: EntryId | Context, context?: Context) {
		if (context === undefined)
			return (await this.readable()).entry(idFromNumber<EntryId>(idOrConversationId), idOrContext as Context);
		if (typeof idOrContext !== "number") throw new StorageRequestError("Storage.entry() requires an entry ID");
		return (await this.readable()).entry(
			idFromNumber<ConversationId>(idOrConversationId),
			idFromNumber<EntryId>(idOrContext),
			context,
		);
	}

	async findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		context: Context,
	) {
		return (await this.readable()).findLatestHeadMarker(conversationId, atOrBeforeEntryId, context);
	}

	async scanEntries(query: EntryQuery, limit: number, cursor: Cursor | undefined, context: Context) {
		return (await this.readable()).scanEntries(query, limit, cursor, context);
	}

	async task(id: TaskId, context: Context) {
		return (await this.readable()).task(id, context);
	}

	async scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined, context: Context) {
		return (await this.readable()).scanTasks(query, limit, cursor, context);
	}

	async submission(id: SubmissionId, context: Context) {
		return (await this.readable()).submission(id, context);
	}

	async scanSubmissions(query: SubmissionQuery, limit: number, cursor: Cursor | undefined, context: Context) {
		return (await this.readable()).scanSubmissions(query, limit, cursor, context);
	}

	async submissionByRequest(conversationId: ConversationId, requestId: string, context: Context) {
		return (await this.readable()).submissionByRequest(conversationId, requestId, context);
	}

	async findDocument(address: DocumentAddress, at: DocumentPoint, context: Context) {
		return (await this.readable()).findDocument(address, at, context);
	}

	async document(id: DocumentId, at: DocumentPoint, context: Context) {
		return (await this.readable()).document(id, at, context);
	}

	async scanDocuments(query: DocumentQuery, limit: number, cursor: Cursor | undefined, context: Context) {
		return (await this.readable()).scanDocuments(query, limit, cursor, context);
	}

	async close(context: Context): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.memory.close(context);
	}

	private encodeCommit(seq: Seq, writes: readonly StorageWrite[]): EncodedCommit {
		const mainWrites: MainOperation[] = [];
		const records = new Map<string, SidecarRecord[]>();
		let nextOrdinal = 0;
		const addSidecar = (file: string, payload: SidecarPayload): number => {
			const ordinal = nextOrdinal++;
			let fileRecords = records.get(file);
			if (fileRecords === undefined) {
				fileRecords = [];
				records.set(file, fileRecords);
			}
			fileRecords.push({ format: FORMAT_VERSION, type: "record", seq, ordinal, payload });
			return ordinal;
		};

		for (const write of writes) {
			switch (write.type) {
				case "conversation":
				case "entry":
				case "submission":
				case "document.retire":
					mainWrites.push(write);
					break;
				case "task":
					if (write.value.state.status === "terminal") mainWrites.push(write);
					else {
						const ordinal = addSidecar(sidecarFileName("task", write.value.id), {
							type: "task",
							value: write.value,
						});
						mainWrites.push({ type: "task.sidecar", id: write.value.id, ordinal });
					}
					break;
				case "document.create": {
					const ordinal = addSidecar(sidecarFileName("doc", write.record.id), {
						type: "document",
						id: write.record.id,
						content: write.content,
					});
					mainWrites.push({ type: "document.create", record: write.record, ordinal });
					break;
				}
				case "document.change": {
					const ordinal = addSidecar(sidecarFileName("doc", write.id), {
						type: "document",
						id: write.id,
						content: write.content,
					});
					mainWrites.push({ type: "document.change", id: write.id, ordinal });
					break;
				}
				case "document.copy":
					// `prepareCommit` resolves every copy to a creation; its public write type does not say so.
					throw new Error(`Internal error: document copy ${write.record.id} reached the JSONL encoder unresolved`);
			}
		}

		const sidecars = new Map<string, string>();
		for (const [file, fileRecords] of records) {
			sidecars.set(file, fileRecords.map((record) => jsonLine(record)).join(""));
		}
		const marker: MainMarker = {
			format: FORMAT_VERSION,
			type: "commit",
			seq,
			writes: mainWrites,
		};
		return { marker: jsonLine(marker), sidecars };
	}

	private planReclamations(writes: readonly StorageWrite[], encoded: EncodedCommit): ReadonlyMap<string, string> {
		const createdCurrentOnlyDocuments = new Set<DocumentId>();
		const retiredDocuments = new Set<DocumentId>();
		const baseDocuments = new Set<DocumentId>();
		const finalTasks = new Map<TaskId, StoredTask>();
		for (const write of writes) {
			switch (write.type) {
				case "document.create":
					if (isCurrentOnly(write.record)) createdCurrentOnlyDocuments.add(write.record.id);
					break;
				case "document.change":
					if (write.content.kind === "base") baseDocuments.add(write.id);
					break;
				case "document.retire":
					retiredDocuments.add(write.id);
					break;
				case "task":
					finalTasks.set(write.value.id, write.value);
					break;
			}
		}

		const replacements = new Map<string, string>();
		const isCurrentOnlyDocument = (id: DocumentId): boolean =>
			this.currentOnlyDocuments.has(id) || createdCurrentOnlyDocuments.has(id);
		for (const id of retiredDocuments) {
			if (isCurrentOnlyDocument(id)) replacements.set(sidecarFileName("doc", id), "");
		}
		for (const id of baseDocuments) {
			if (!isCurrentOnlyDocument(id) || retiredDocuments.has(id)) continue;
			const file = sidecarFileName("doc", id);
			const content = encoded.sidecars.get(file);
			if (content !== undefined) replacements.set(file, content);
		}
		for (const [id, task] of finalTasks) {
			if (
				task.state.status === "terminal" &&
				(this.liveTaskSidecars.has(id) || encoded.sidecars.has(sidecarFileName("task", id)))
			) {
				replacements.set(sidecarFileName("task", id), "");
			}
		}
		return replacements;
	}

	private adoptSidecarState(writes: readonly StorageWrite[]): void {
		for (const write of writes) {
			if (write.type === "document.create") {
				if (isCurrentOnly(write.record)) this.currentOnlyDocuments.add(write.record.id);
			} else if (write.type === "task") {
				if (write.value.state.status === "terminal") this.liveTaskSidecars.delete(write.value.id);
				else this.liveTaskSidecars.add(write.value.id);
			}
		}
	}

	/** The marker already published this state, so reclamation is retryable best-effort maintenance. */
	private async reclaimSidecars(replacements: ReadonlyMap<string, string>, context: Context): Promise<void> {
		if (replacements.size === 0) return;
		if (this.fsync) {
			const flushed = await this.fs.flushFile(this.mainPath, context);
			if (!flushed.ok) return;
		}
		for (const [file, content] of replacements) await this.replaceSidecar(file, content, context);
	}

	private async replaceSidecar(file: string, content: string, context: Context): Promise<void> {
		const path = await this.fs.joinPath([this.directory, file], context);
		if (!path.ok) return;
		// Its name on disk may be the old one after a power loss until the directory is flushed again.
		this.durableSidecars.delete(file);
		if (content === "") {
			await this.fs.remove(path.value, { force: true }, context);
			return;
		}
		const temporaryPath = await this.fs.joinPath([this.directory, `${file}${RECLAIM_SUFFIX}`], context);
		if (!temporaryPath.ok) return;
		const written = await this.fs.writeFile(temporaryPath.value, content, context);
		if (!written.ok) return;
		if (this.fsync) {
			const flushed = await this.fs.flushFile(temporaryPath.value, context);
			if (!flushed.ok) return;
		}
		await this.fs.renameFile(temporaryPath.value, path.value, context);
	}

	/**
	 * Load the confirmed state. A writable open also repairs the files: it truncates torn lines and unconfirmed sidecar
	 * tails, removes leftover reclaim files, and reclaims sidecar records later commits made unnecessary. A read-only
	 * open skips the same records in memory only.
	 */
	private async recover(context: Context): Promise<void> {
		const fs = this.fs;
		const directory = this.directory;
		const memory = this.memory;
		const main = await this.readLines(this.mainPath, MAIN_FILE, context, (text, line) => parseMainMarker(text, line));
		this.mainSize = main.size;
		let previousSeq = 0;
		for (const marker of main.lines) {
			if (marker.value.seq <= previousSeq) {
				throw new JsonlCorruptionError(`Commit sequence does not strictly increase in ${MAIN_FILE}`);
			}
			previousSeq = marker.value.seq;
		}

		const listed = await fs.listDir(directory, context);
		if (!listed.ok) throw errorFromFile("directory listing", listed.error);
		for (const info of listed.value) {
			if (!this.readOnly && info.kind === "file" && isReclaimFileName(info.name)) {
				await fs.remove(info.path, { force: true }, context);
			}
		}
		const sidecarFiles = listed.value
			.filter((info) => info.kind === "file" && isSidecarFileName(info.name))
			.map((info) => info.name)
			.sort();
		if (this.fsync && !this.readOnly) {
			// `main.jsonl` made now, before the flush below, so its name is on disk before any marker: a reclamation
			// destroys records on the strength of markers in it.
			const made = await fs.appendFile(this.mainPath, "", context);
			if (!made.ok) throw errorFromFile(`creation of ${MAIN_FILE}`, made.error);
			// A name listed here may be only in memory (a process crash before a commit flushed the directory): one
			// flush now puts every listed name on disk, after recovery's removals above.
			const flushed = await fs.flushDir(directory, context);
			if (!flushed.ok) throw errorFromFile("flush of the storage directory", flushed.error);
			for (const file of sidecarFiles) this.durableSidecars.add(file);
		}
		const parsedFiles = new Map<string, ParsedFile<SidecarRecord>>();
		const recordByKey = new Map<string, ParsedLine<SidecarRecord>>();
		for (const file of sidecarFiles) {
			const pathResult = await fs.joinPath([directory, file], context);
			if (!pathResult.ok) throw errorFromFile("path join", pathResult.error);
			const parsed = await this.readLines(pathResult.value, file, context, (text, line) =>
				parseSidecarRecord(text, file, line),
			);
			parsedFiles.set(file, parsed);
			let previous: SidecarRecord | undefined;
			for (const line of parsed.lines) {
				if (
					previous !== undefined &&
					(line.value.seq < previous.seq ||
						(line.value.seq === previous.seq && line.value.ordinal <= previous.ordinal))
				) {
					throw new JsonlCorruptionError(`Sidecar records are out of order in ${file}`);
				}
				previous = line.value;
				recordByKey.set(sidecarKey(file, line.value.seq, line.value.ordinal), line);
			}
		}

		const {
			currentOnlyDocuments,
			retiredCurrentOnlyDocuments,
			finalTaskIsLive,
			latestBases,
			terminalTasks,
			isBeforeLatestBase,
		} = planRetention(main.lines, recordByKey);
		const confirmed = new Set<string>();
		for (const line of main.lines) {
			const marker = line.value;
			const writes: StorageWrite[] = [];
			for (const operation of marker.writes) {
				switch (operation.type) {
					case "conversation":
					case "entry":
					case "submission":
					case "task":
					case "document.retire":
						writes.push(operation);
						break;
					case "task.sidecar": {
						const optional = terminalTasks.has(operation.id);
						const record = confirmRecord(
							marker,
							operation.ordinal,
							sidecarFileName("task", operation.id),
							recordByKey,
							confirmed,
							optional,
						);
						if (record !== undefined) {
							if (record.payload.type !== "task" || record.payload.value.id !== operation.id) {
								throw new JsonlCorruptionError(
									`Confirmed task sidecar data does not match commit ${marker.seq}`,
								);
							}
							if (!optional) writes.push({ type: "task", value: record.payload.value });
						}
						break;
					}
					case "document.create":
					case "document.change": {
						const id = operation.type === "document.create" ? operation.record.id : operation.id;
						const reclaimed =
							retiredCurrentOnlyDocuments.has(id) || isBeforeLatestBase(id, marker.seq, operation.ordinal);
						const record = confirmRecord(
							marker,
							operation.ordinal,
							sidecarFileName("doc", id),
							recordByKey,
							confirmed,
							reclaimed,
						);
						let content: DocumentContent | undefined;
						if (record !== undefined) {
							if (record.payload.type !== "document" || record.payload.id !== id) {
								throw new JsonlCorruptionError(
									`Confirmed document sidecar data does not match commit ${marker.seq}`,
								);
							}
							content = record.payload.content;
						}
						if (operation.type === "document.create") {
							if (content !== undefined && content.kind !== "base") {
								throw new JsonlCorruptionError(
									`Document creation lacks a confirmed base in commit ${marker.seq}`,
								);
							}
							writes.push({
								type: "document.create",
								record: operation.record,
								content: reclaimed || content === undefined ? { kind: "base", version: 1, value: {} } : content,
							});
						} else if (!reclaimed && content !== undefined) {
							writes.push({ type: "document.change", id, content });
						}
						break;
					}
				}
			}
			try {
				memory.prepareCommit(writes, marker.seq).apply();
			} catch (error) {
				throw new JsonlCorruptionError(
					`Invalid committed state at sequence ${marker.seq}`,
					error instanceof Error ? error : undefined,
				);
			}
		}

		const reclamations = new Map<string, string>();
		for (const [file, parsed] of parsedFiles) {
			let unconfirmedAt: number | undefined;
			for (const line of parsed.lines) {
				const key = sidecarKey(file, line.value.seq, line.value.ordinal);
				if (confirmed.has(key)) {
					if (unconfirmedAt !== undefined) {
						throw new JsonlCorruptionError(`Confirmed record follows an unconfirmed tail in ${file}`);
					}
				} else if (unconfirmedAt === undefined) {
					unconfirmedAt = line.start;
				}
			}
			if (unconfirmedAt !== undefined && !this.readOnly) {
				const truncated = await fs.truncateFile(parsed.path, unconfirmedAt, context);
				if (!truncated.ok) throw errorFromFile(`tail truncation of ${file}`, truncated.error);
			}

			const numericId = Number(file.slice(file.indexOf("-") + 1, -".jsonl".length));
			const confirmedLines = parsed.lines.filter((line) =>
				confirmed.has(sidecarKey(file, line.value.seq, line.value.ordinal)),
			);
			let retainedLines: readonly ParsedLine<SidecarRecord>[] | undefined;
			if (file.startsWith("task-") && terminalTasks.has(idFromNumber<TaskId>(numericId))) {
				retainedLines = [];
			} else if (file.startsWith("doc-")) {
				const documentId = idFromNumber<DocumentId>(numericId);
				if (retiredCurrentOnlyDocuments.has(documentId)) {
					retainedLines = [];
				} else if (latestBases.has(documentId)) {
					retainedLines = confirmedLines.filter(
						(line) => !isBeforeLatestBase(documentId, line.value.seq, line.value.ordinal),
					);
				}
			}
			if (
				retainedLines !== undefined &&
				(retainedLines.length < confirmedLines.length || retainedLines.length === 0)
			) {
				reclamations.set(file, retainedLines.map((line) => jsonLine(line.value)).join(""));
			}
		}
		if (!this.readOnly) await this.reclaimSidecars(reclamations, context);

		for (const id of currentOnlyDocuments) this.currentOnlyDocuments.add(id);
		for (const [id, live] of finalTaskIsLive) {
			if (live) this.liveTaskSidecars.add(id);
		}
	}

	/** Parse the complete lines of `path`; a torn final line is truncated, or only skipped when read-only. */
	private async readLines<T>(
		path: string,
		name: string,
		context: Context,
		parse: (text: string, line: number) => T,
	): Promise<ParsedFile<T>> {
		const read = await this.fs.readBinaryFile(path, context);
		if (!read.ok) {
			if (read.error.code === "not_found") return { path, lines: [], size: 0 };
			throw errorFromFile(`read of ${name}`, read.error);
		}
		const bytes = read.value;
		let completeSize = bytes.length;
		if (completeSize > 0 && bytes[completeSize - 1] !== 0x0a) {
			completeSize = bytes.lastIndexOf(0x0a) + 1;
			if (!this.readOnly) {
				const truncated = await this.fs.truncateFile(path, completeSize, context);
				if (!truncated.ok) throw errorFromFile(`torn-line truncation of ${name}`, truncated.error);
			}
		}
		const lines: ParsedLine<T>[] = [];
		let start = 0;
		let lineNumber = 1;
		for (let end = 0; end < completeSize; end++) {
			if (bytes[end] !== 0x0a) continue;
			let text: string;
			try {
				text = textDecoder.decode(bytes.subarray(start, end));
			} catch (error) {
				throw new JsonlCorruptionError(
					`Invalid UTF-8 in complete ${name} line ${lineNumber}`,
					error instanceof Error ? error : undefined,
				);
			}
			lines.push({ value: parse(text, lineNumber), start });
			start = end + 1;
			lineNumber++;
		}
		return { path, lines, size: bytes.length };
	}

	/**
	 * Whether `main.jsonl` changed size since recovery read it. A writer reclaims a sidecar only after appending the
	 * marker that allows it, so sidecars read while `main.jsonl` stayed the same match its markers; a recovery that
	 * failed while it changed may have read a sidecar a newer commit reclaimed.
	 */
	private async mainChanged(context: Context): Promise<boolean> {
		const info = await this.fs.fileInfo(this.mainPath, context);
		return info.ok && info.value.size !== this.mainSize;
	}

	private async resolveFile(file: string, context: Context): Promise<string> {
		const path = await this.fs.joinPath([this.directory, file], context);
		if (!path.ok) throw errorFromFile("path join", path.error);
		return path.value;
	}

	private get store(): MemoryStorage {
		this.assertUsable();
		return this.memory;
	}

	/** The state to read once no batch is being appended: memory runs ahead of the file while one is. */
	private async readable(): Promise<MemoryStorage> {
		while (this.writing !== undefined) await this.writing;
		return this.store;
	}

	private poison(cause: Error): JsonlStoragePoisonedError {
		this.poisonError ??= new JsonlStoragePoisonedError(cause);
		return this.poisonError;
	}

	private assertUsable(): void {
		if (this.closed) throw new Error("JsonlStorage is closed");
		if (this.poisonError !== undefined) throw this.poisonError;
	}
}

/** The directories from `path` up that do not exist yet, deepest first. */
async function missingDirectories(fs: FileSystem, path: string, context: Context): Promise<string[]> {
	const missing: string[] = [];
	for (let dir = path; ; ) {
		const exists = await fs.exists(dir, context);
		if (!exists.ok) throw errorFromFile("directory check", exists.error);
		if (exists.value) return missing;
		missing.push(dir);
		const parent = await parentOf(fs, dir, context);
		if (parent === dir) return missing;
		dir = parent;
	}
}

/** The absolute path of `dir`'s parent (`dir` itself at a root). */
async function parentOf(fs: FileSystem, dir: string, context: Context): Promise<string> {
	const joined = await fs.joinPath([dir, ".."], context);
	if (!joined.ok) throw errorFromFile("path join", joined.error);
	const absolute = await fs.absolutePath(joined.value, context);
	if (!absolute.ok) throw errorFromFile("path resolution", absolute.error);
	return absolute.value;
}

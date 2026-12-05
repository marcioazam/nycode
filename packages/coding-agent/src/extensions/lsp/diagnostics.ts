// Diagnostics received from LSP servers: the store, the wait for a fresh publish after an edit,
// and the ledger that keeps unchanged errors from being re-sent after every edit (audit finding 11).

import type { Diagnostic } from "vscode-languageserver-protocol";
import { uriToFilePath } from "./_shared/paths.ts";
import type { StoredDiagnostics } from "./_shared/types.ts";

/** Quiet time after a publish before the wait returns; servers often publish twice in a row. */
export const DIAGNOSTICS_QUIET_MS = 100;

type Waiter = { version: number; notify: () => void; settle: () => void };

/** Latest diagnostics per (server, root, file), with a wait for the next publish. */
export class DiagnosticsStore {
	private readonly diagnostics = new Map<string, StoredDiagnostics>();
	private readonly published = new Map<string, { at: number; version: number | undefined }>();
	private readonly waiters = new Map<string, Set<Waiter>>();

	private key(serverId: string, root: string, file: string): string {
		return `${serverId}\u0000${root}\u0000${file}`;
	}

	/** Record a publish; an empty list clears the file. Wakes every waiter of that file. */
	set(serverId: string, root: string, uri: string, diagnostics: Diagnostic[], version?: number): void {
		let file: string;
		try {
			file = uriToFilePath(uri);
		} catch {
			return;
		}
		const key = this.key(serverId, root, file);
		this.published.set(key, { at: Date.now(), version });
		if (diagnostics.length === 0) this.diagnostics.delete(key);
		else
			this.diagnostics.set(key, {
				serverId,
				root,
				file,
				...(version !== undefined ? { version } : {}),
				diagnostics,
				updatedAt: Date.now(),
			});
		for (const waiter of this.waiters.get(key) ?? []) if (fresh(version, waiter.version)) waiter.notify();
	}

	/** Whether the server has published for `file` at least once (an empty publish counts). */
	hasReceived(serverId: string, root: string, file: string): boolean {
		return this.published.has(this.key(serverId, root, file));
	}

	get(serverId: string, root: string, file: string): StoredDiagnostics | undefined {
		return this.diagnostics.get(this.key(serverId, root, file));
	}

	/** Whether the server published for `file` at or after `since` (a cold server has not). */
	publishedSince(serverId: string, root: string, file: string, since: number): boolean {
		return (this.published.get(this.key(serverId, root, file))?.at ?? 0) >= since;
	}

	getAllForFile(file: string): StoredDiagnostics[] {
		return [...this.diagnostics.values()].filter((entry) => entry.file === file);
	}

	/**
	 * Resolve once the server published for `file` after `since` (for document `version` or later, when
	 * the publish names one) and then stayed quiet for {@link DIAGNOSTICS_QUIET_MS}, or after `maxWaitMs`
	 * (a silent or slow server). Rejects on abort.
	 */
	waitForPublish(
		serverId: string,
		root: string,
		file: string,
		since: number,
		version: number,
		maxWaitMs: number,
		signal?: AbortSignal,
	): Promise<void> {
		if (signal?.aborted) return Promise.reject(new Error("aborted"));
		const key = this.key(serverId, root, file);
		return new Promise((resolve, reject) => {
			let quiet: NodeJS.Timeout | undefined;
			const finish = (error?: Error) => {
				clearTimeout(ceiling);
				clearTimeout(quiet);
				const waiterSet = this.waiters.get(key);
				waiterSet?.delete(waiter);
				if (waiterSet && waiterSet.size === 0) this.waiters.delete(key);
				signal?.removeEventListener("abort", abort);
				if (error) reject(error);
				else resolve();
			};
			const waiter: Waiter = {
				version,
				notify: () => {
					clearTimeout(quiet);
					quiet = setTimeout(() => finish(), DIAGNOSTICS_QUIET_MS);
				},
				settle: () => finish(),
			};
			const abort = () => finish(new Error("aborted"));
			const ceiling = setTimeout(() => finish(), maxWaitMs);
			signal?.addEventListener("abort", abort, { once: true });
			const set = this.waiters.get(key) ?? new Set<Waiter>();
			set.add(waiter);
			this.waiters.set(key, set);
			// A publish that landed between the edit and this call still counts.
			const last = this.published.get(key);
			if (last && last.at >= since && fresh(last.version, version)) waiter.notify();
		});
	}

	/** Resolve every pending wait (session shutdown), so no timer or abort listener outlives the servers. */
	dispose(): void {
		for (const set of [...this.waiters.values()]) for (const waiter of [...set]) waiter.settle();
		this.waiters.clear();
	}

	/** Waits still pending, for tests of the cleanup above. */
	pendingWaiterCount(): number {
		let count = 0;
		for (const set of this.waiters.values()) count += set.size;
		return count;
	}
}

// A publish without a version (servers may omit it) counts; one for an older document version does not.
function fresh(published: number | undefined, wanted: number): boolean {
	return published === undefined || published >= wanted;
}

/**
 * Errors already shown to the model per file. Only new or changed errors are reported after an
 * edit; an error that disappears is forgotten, so it is reported again if it comes back.
 */
export class DiagnosticsLedger {
	private readonly reported = new Map<string, Set<string>>();

	/** The errors of `diagnostics` not reported for `file` since they last appeared. */
	filterNew(file: string, diagnostics: Diagnostic[]): Diagnostic[] {
		const errors = diagnostics.filter((d) => d.severity === undefined || d.severity === 1);
		const seen = this.reported.get(file) ?? new Set<string>();
		const current = new Set(errors.map(fingerprint));
		this.reported.set(file, current);
		return errors.filter((d) => !seen.has(fingerprint(d)));
	}
}

// Line numbers shift when lines are added above; the message and code identify the error.
function fingerprint(d: Diagnostic): string {
	return `${d.source ?? ""}\u0000${String(d.code ?? "")}\u0000${d.message}`;
}

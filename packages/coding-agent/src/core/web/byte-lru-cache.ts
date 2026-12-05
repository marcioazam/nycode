export const DEFAULT_BYTE_LRU_MAX_BYTES = 16 * 1024 * 1024;

function defaultSizeOf(value: unknown): number {
	if (typeof value === "string") return Buffer.byteLength(value, "utf8");
	if (value instanceof Uint8Array) return value.byteLength;
	try {
		return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
	} catch {
		return 64;
	}
}

interface CacheNode<V> {
	readonly value: V;
	readonly bytes: number;
}

/**
 * Strict byte-bounded LRU cache.
 * Individual entries larger than `maxBytes` are not stored; insertions evict
 * least-recently-used entries until `totalBytes + entryBytes <= maxBytes`.
 */
export class ByteLruCache<K, V> {
	private readonly map = new Map<K, CacheNode<V>>();
	private readonly limitBytes: number;
	private readonly sizeOf: (value: V) => number;
	private totalBytes = 0;

	constructor(maxBytes: number = DEFAULT_BYTE_LRU_MAX_BYTES, sizeOf: (value: V) => number = defaultSizeOf) {
		this.limitBytes = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : 0;
		this.sizeOf = sizeOf;
	}

	get maxBytes(): number {
		return this.limitBytes;
	}

	get bytes(): number {
		return this.totalBytes;
	}

	get size(): number {
		return this.map.size;
	}

	has(key: K): boolean {
		return this.map.has(key);
	}

	peek(key: K): V | undefined {
		return this.map.get(key)?.value;
	}

	get(key: K): V | undefined {
		const node = this.map.get(key);
		if (!node) return undefined;
		this.map.delete(key);
		this.map.set(key, node);
		return node.value;
	}

	set(key: K, value: V): boolean {
		const rawBytes = this.sizeOf(value);
		const entryBytes = Number.isFinite(rawBytes) && rawBytes > 0 ? Math.ceil(rawBytes) : 0;
		this.delete(key);
		if (entryBytes > this.limitBytes) return false;
		while (this.totalBytes + entryBytes > this.limitBytes && this.map.size > 0) {
			const first = this.map.keys().next();
			if (first.done) break;
			this.delete(first.value);
		}
		this.map.set(key, { value, bytes: entryBytes });
		this.totalBytes += entryBytes;
		return true;
	}

	delete(key: K): boolean {
		const node = this.map.get(key);
		if (!node) return false;
		this.map.delete(key);
		this.totalBytes -= node.bytes;
		if (this.totalBytes < 0) this.totalBytes = 0;
		return true;
	}

	clear(): void {
		this.map.clear();
		this.totalBytes = 0;
	}

	keys(): IterableIterator<K> {
		return this.map.keys();
	}

	*entries(): IterableIterator<[K, V]> {
		for (const [key, node] of this.map.entries()) {
			yield [key, node.value];
		}
	}

	[Symbol.iterator](): IterableIterator<[K, V]> {
		return this.entries();
	}
}

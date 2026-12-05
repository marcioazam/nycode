// Listing and text members of .zip and .tar(.gz) archives for `read` (audit finding 23), with
// node:zlib only. Other formats stay with bash (unzip, tar, 7z).

import { gunzipSync, inflateRawSync } from "node:zlib";

/** Largest decompressed tar stream accepted (a gzip bomb fails instead of filling memory). */
const MAX_TAR_BYTES = 256 * 1024 * 1024;
/** Largest member returned as text. */
export const MAX_MEMBER_BYTES = 1024 * 1024;

type Entry = { name: string; size: number; read: () => Buffer };

/** The listing of `data` (an archive named `file`), or the text of `member`. */
export function readArchive(file: string, data: Buffer, member: string | undefined): string {
	const entries = /\.zip$/i.test(file)
		? zipEntries(data)
		: tarEntries(/\.(tgz|gz)$/i.test(file) ? gunzipSync(data, { maxOutputLength: MAX_TAR_BYTES }) : data);
	if (member === undefined) {
		const lines = entries.map((e) => `${e.size.toString().padStart(10)}  ${e.name}`);
		return `${file}: ${entries.length} entries (read <file>:<member> for a member)\n${lines.join("\n")}`;
	}
	const entry = entries.find((e) => e.name === member);
	if (!entry) throw new Error(`No member "${member}" in ${file}`);
	if (entry.size > MAX_MEMBER_BYTES)
		throw new Error(`${member} is ${entry.size} bytes, over the ${MAX_MEMBER_BYTES} limit`);
	const content = entry.read();
	if (content.length > MAX_MEMBER_BYTES)
		throw new Error(`${member} is ${content.length} bytes, over the ${MAX_MEMBER_BYTES} limit`);
	if (content.includes(0)) return `${member}: binary member (${content.length} bytes)`;
	return content.toString("utf8");
}

// The archive is untrusted input: every offset is checked against the buffer.
function zipEntries(data: Buffer): Entry[] {
	const eocd = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (eocd < 0 || eocd + 22 > data.length) throw new Error("not a zip archive (no end of central directory)");
	const count = data.readUInt16LE(eocd + 10);
	let offset = data.readUInt32LE(eocd + 16);
	const entries: Entry[] = [];
	for (let i = 0; i < count; i++) {
		if (offset + 46 > data.length || data.readUInt32LE(offset) !== 0x02014b50)
			throw new Error("corrupt zip central directory");
		const method = data.readUInt16LE(offset + 10);
		const compressed = data.readUInt32LE(offset + 20);
		const size = data.readUInt32LE(offset + 24);
		const nameLength = data.readUInt16LE(offset + 28);
		const extraLength = data.readUInt16LE(offset + 30);
		const commentLength = data.readUInt16LE(offset + 32);
		const local = data.readUInt32LE(offset + 42);
		if (offset + 46 + nameLength + extraLength + commentLength > data.length)
			throw new Error("corrupt zip central directory");
		const name = data.toString("utf8", offset + 46, offset + 46 + nameLength);
		offset += 46 + nameLength + extraLength + commentLength;
		if (name.endsWith("/")) continue;
		entries.push({
			name,
			size,
			read: () => {
				if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50)
					throw new Error(`corrupt zip entry ${name}`);
				const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
				if (start + compressed > data.length) throw new Error(`corrupt zip entry ${name}`);
				const raw = data.subarray(start, start + compressed);
				if (method === 0) {
					if (compressed > MAX_MEMBER_BYTES)
						throw new Error(`${name} is ${compressed} bytes, over the ${MAX_MEMBER_BYTES} limit`);
					return Buffer.from(raw);
				}
				if (method === 8) return inflateRawSync(raw, { maxOutputLength: MAX_MEMBER_BYTES + 1 });
				throw new Error(`${name}: unsupported zip compression method ${method}`);
			},
		});
	}
	return entries;
}

function tarEntries(data: Buffer): Entry[] {
	const entries: Entry[] = [];
	let offset = 0;
	while (offset + 512 <= data.length && data[offset] !== 0) {
		const field = (start: number, length: number) =>
			data.toString("utf8", offset + start, offset + start + length).replace(/\0.*$/s, "");
		const prefix = field(345, 155);
		const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
		const rawSize = field(124, 12).trim();
		if (rawSize !== "" && !/^[0-7]+$/.test(rawSize)) throw new Error("corrupt tar archive");
		const size = rawSize === "" ? 0 : Number.parseInt(rawSize, 8);
		const type = field(156, 1);
		const start = offset + 512;
		if (!Number.isSafeInteger(size) || size < 0 || start + size > data.length) throw new Error("corrupt tar archive");
		if (type === "0" || type === "")
			entries.push({ name, size, read: () => Buffer.from(data.subarray(start, start + size)) });
		offset = start + Math.ceil(size / 512) * 512;
	}
	return entries;
}

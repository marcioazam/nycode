/**
 * Synchronous atomic write helper for extensions (settings, memory, plugin stores).
 * Delegates to the shared implementation in `src/fs/atomic-write.ts`.
 */

export {
	atomicWriteFile as atomicWriteFileAsync,
	atomicWriteFileSync,
	atomicWriteFileSync as atomicWriteFile,
} from "../../../fs/atomic-write.ts";

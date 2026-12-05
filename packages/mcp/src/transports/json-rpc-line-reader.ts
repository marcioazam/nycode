import { type JsonRpcMessage, parseJsonRpcMessage } from "../protocol/jsonrpc.ts";
import { DEFAULT_MAX_MESSAGE_BYTES } from "./transport.ts";

const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_MAX_CONSECUTIVE_PROTOCOL_ERRORS = 50;
export const DEFAULT_MAX_OVERSIZED_DROP_BYTES = 32 * 1024 * 1024;

export interface JsonRpcLineReaderOptions {
	maxMessageBytes?: number | undefined;
	maxStderrBytes?: number | undefined;
	maxConsecutiveProtocolErrors?: number | undefined;
	maxOversizedDropBytes?: number | undefined;
	/** Every stderr chunk, decoded as UTF-8. */
	onStderr?: ((chunk: string) => void) | undefined;
	onMessage(message: JsonRpcMessage): void;
	onError(error: unknown): void;
	/** Called once when stdout floods with invalid/oversized traffic; caller should tear down the transport. */
	onFatalFlood?: ((error: Error) => void) | undefined;
}

/**
 * Reads a program's output as MCP's stdio framing: newline-delimited JSON-RPC messages on stdout, and a bounded
 * tail of stderr for diagnostics.
 */
export class JsonRpcLineReader {
	private readonly options: JsonRpcLineReaderOptions;
	/** The bytes of the incomplete message received so far. */
	private stdoutChunks: Buffer[] = [];
	private stdoutPendingBytes = 0;
	private stderrBuffer = Buffer.alloc(0);
	private consecutiveProtocolErrors = 0;
	private oversizedDroppedBytes = 0;
	private discardingOversizedLine = false;
	private floodTripped = false;

	constructor(options: JsonRpcLineReaderOptions) {
		this.options = options;
	}

	/** The last `maxStderrBytes` of stderr. */
	get stderr(): string {
		return this.stderrBuffer.toString("utf8");
	}

	private tripFlood(message: string): void {
		if (this.floodTripped) return;
		this.floodTripped = true;
		this.stdoutChunks = [];
		this.stdoutPendingBytes = 0;
		this.discardingOversizedLine = false;
		const error = new Error(message);
		if (this.options.onFatalFlood) this.options.onFatalFlood(error);
		else this.options.onError(error);
	}

	private recordProtocolError(error: unknown): void {
		this.options.onError(error);
		this.consecutiveProtocolErrors += 1;
		const maxErrors = this.options.maxConsecutiveProtocolErrors ?? DEFAULT_MAX_CONSECUTIVE_PROTOCOL_ERRORS;
		if (this.consecutiveProtocolErrors >= maxErrors) {
			this.tripFlood(
				`MCP stdio transport aborted after ${this.consecutiveProtocolErrors} consecutive protocol errors`,
			);
		}
	}

	private addOversizedDroppedBytes(bytes: number): boolean {
		this.oversizedDroppedBytes += bytes;
		const maxDropped = this.options.maxOversizedDropBytes ?? DEFAULT_MAX_OVERSIZED_DROP_BYTES;
		if (this.oversizedDroppedBytes > maxDropped) {
			this.tripFlood(`MCP stdio transport aborted after dropping ${this.oversizedDroppedBytes} oversized bytes`);
			return true;
		}
		return false;
	}

	/**
	 * Takes the next stdout bytes and reports every complete message, or the error parsing it. Bytes of an
	 * incomplete message are kept as chunks and joined once when its newline arrives, so a large message that
	 * arrives in many chunks is copied and scanned only once.
	 */
	readStdout(chunk: Uint8Array): void {
		if (this.floodTripped) return;
		const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		const maxMessageBytes = this.options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
		let start = 0;
		while (!this.floodTripped) {
			const newline = data.indexOf(0x0a, start);
			if (this.discardingOversizedLine) {
				if (newline < 0) {
					this.addOversizedDroppedBytes(data.length - start);
					return;
				}
				const dropped = newline - start + 1;
				start = newline + 1;
				this.discardingOversizedLine = false;
				if (this.addOversizedDroppedBytes(dropped)) return;
				continue;
			}
			if (newline < 0) {
				if (start < data.length) {
					// Copied, since the caller may reuse the chunk's memory.
					this.stdoutChunks.push(Buffer.from(data.subarray(start)));
					this.stdoutPendingBytes += data.length - start;
				}
				if (this.stdoutPendingBytes > maxMessageBytes) {
					const dropped = this.stdoutPendingBytes;
					this.stdoutChunks = [];
					this.stdoutPendingBytes = 0;
					this.discardingOversizedLine = true;
					this.recordProtocolError(new Error(`MCP stdio message exceeds ${maxMessageBytes} bytes`));
					if (!this.floodTripped) this.addOversizedDroppedBytes(dropped);
				}
				return;
			}
			let line = data.subarray(start, newline);
			if (this.stdoutChunks.length > 0) {
				this.stdoutChunks.push(line);
				line = Buffer.concat(this.stdoutChunks, this.stdoutPendingBytes + line.length);
				this.stdoutChunks = [];
				this.stdoutPendingBytes = 0;
			}
			start = newline + 1;
			if (line.length > maxMessageBytes) {
				this.recordProtocolError(new Error(`MCP stdio message exceeds ${maxMessageBytes} bytes`));
				if (!this.floodTripped) this.addOversizedDroppedBytes(line.length + 1);
				continue;
			}
			const text = line.toString("utf8").replace(/\r$/, "");
			if (!text.trim()) continue;
			try {
				const message = parseJsonRpcMessage(JSON.parse(text));
				this.consecutiveProtocolErrors = 0;
				this.oversizedDroppedBytes = 0;
				this.options.onMessage(message);
			} catch (error) {
				this.recordProtocolError(error);
			}
		}
	}

	/** Takes the next stderr bytes into the tail and passes them to `onStderr`. */
	readStderr(chunk: Uint8Array): void {
		const maxStderrBytes = this.options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
		const view = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		if (view.length >= maxStderrBytes) {
			this.stderrBuffer = Buffer.from(view.subarray(view.length - maxStderrBytes));
		} else {
			this.stderrBuffer = Buffer.concat([this.stderrBuffer, view]);
			if (this.stderrBuffer.length > maxStderrBytes) {
				this.stderrBuffer = this.stderrBuffer.subarray(-maxStderrBytes);
			}
		}
		this.options.onStderr?.(view.toString("utf8"));
	}

	/** Ends stdout: a message without its newline is reported as an error and dropped. */
	end(): void {
		if (!this.floodTripped && !this.discardingOversizedLine) {
			if (Buffer.concat(this.stdoutChunks).toString("utf8").trim()) {
				this.options.onError(new Error("MCP stdio server closed with an incomplete JSON-RPC message"));
			}
		}
		this.stdoutChunks = [];
		this.stdoutPendingBytes = 0;
		this.discardingOversizedLine = false;
	}
}

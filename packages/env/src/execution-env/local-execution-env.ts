import type { Context } from "@nycode/chord/context";
import type { ExecutionEnv, FileError, FileListing, ListFilesOptions, Result } from "@nycode/durable/env";
import { NodeExecutionEnv } from "@nycode/durable/env/node";
import type { Connection } from "../connection/connection.ts";
import { listFilesOver } from "./list-files.ts";

export type LocalExecutionEnvOptions = ConstructorParameters<typeof NodeExecutionEnv>[0] & {
	/** A connection to this machine's daemon, `new Connection({ command: [localDaemon()] })`, for `listFiles`. */
	connection: Connection;
};

/**
 * `NodeExecutionEnv` with `listFiles` through a nycode-env daemon on the same machine, so local and remote environments
 * list files with the same code. Everything else is `NodeExecutionEnv`'s. The connection belongs to the caller, who
 * closes it; several environments may share it.
 */
export class LocalExecutionEnv extends NodeExecutionEnv implements ExecutionEnv {
	readonly #connection: Connection;

	constructor(options: LocalExecutionEnvOptions) {
		const { connection, ...node } = options;
		super(node);
		this.#connection = connection;
	}

	async listFiles(
		path: string,
		options: ListFilesOptions | undefined,
		context: Context,
	): Promise<Result<FileListing, FileError>> {
		const resolved = await this.absolutePath(path, context);
		if (!resolved.ok) return resolved;
		return listFilesOver(this.#connection, resolved.value, options, context);
	}
}

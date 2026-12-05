export {
	Connection,
	type ConnectionOptions,
	type Reply,
	type RequestOptions,
	type Transport,
	type TransportEvents,
} from "./connection/connection.ts";
export { isConnectionLost, RemoteError } from "./connection/remote-error.ts";
export { nodePlatform, type RemoteInfo } from "./connection/remote-info.ts";
export { LocalExecutionEnv, type LocalExecutionEnvOptions } from "./execution-env/local-execution-env.ts";
export { RemoteExecutionEnv, type RemoteExecutionEnvOptions } from "./execution-env/remote-execution-env.ts";
export { RemoteWatcher, type RemoteWatchOptions } from "./execution-env/remote-watcher.ts";
export { openProcess, type ProcessOptions, RemoteProcess } from "./programs/remote-process.ts";
export {
	openTerminal,
	RemoteTerminal,
	type TerminalForeground,
	type TerminalOptions,
} from "./programs/remote-terminal.ts";
export { deployDaemon, localDaemon, packagedDaemon } from "./ssh/daemon-deployment.ts";
export { acceptHostKey, forgetHostKey, scanHostKey } from "./ssh/host-keys.ts";
export { detectPlatform, type RemotePlatform } from "./ssh/remote-platform.ts";
export { HostKeyChangedError, HostKeyUnknownError, SshError, type SshTarget, sshArguments } from "./ssh/ssh-command.ts";
export { connectSsh, runDaemon, type SshConnectOptions, sshConnection } from "./ssh/ssh-connection.ts";

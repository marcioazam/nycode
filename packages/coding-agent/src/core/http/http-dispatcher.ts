import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import tls from "node:tls";
import * as undici from "undici";
import { type HttpProxyPolicy, resolveProxyPolicy, selectProxyUrl } from "./http-proxy-policy.ts";

export const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000;
// Node's 250ms default can terminate valid connection attempts on high-latency routes.
const DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_000;

export const HTTP_IDLE_TIMEOUT_CHOICES = [
	{ label: "30 sec", timeoutMs: 30_000 },
	{ label: "1 min", timeoutMs: 60_000 },
	{ label: "2 min", timeoutMs: 120_000 },
	{ label: "5 min", timeoutMs: 300_000 },
	{ label: "disabled", timeoutMs: 0 },
] as const;

const originalGlobalFetch = globalThis.fetch;
let installedGlobalFetch: typeof globalThis.fetch | undefined;
const emittedProxyWarnings = new Set<string>();

export function parseHttpIdleTimeoutMs(value: unknown): number | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed.toLowerCase() === "disabled") {
			return 0;
		}
		if (trimmed.length === 0) {
			return undefined;
		}
		return parseHttpIdleTimeoutMs(Number(trimmed));
	}

	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		return undefined;
	}
	return Math.floor(value);
}

export function formatHttpIdleTimeoutMs(timeoutMs: number): string {
	const choice = HTTP_IDLE_TIMEOUT_CHOICES.find((item) => item.timeoutMs === timeoutMs);
	if (choice) {
		return choice.label;
	}
	return `${timeoutMs / 1000} sec`;
}

export function applyHttpProxySettings(httpProxy: string | undefined): void {
	const proxy = httpProxy?.trim();
	if (!proxy) return;
	process.env.HTTP_PROXY ??= proxy;
	process.env.HTTPS_PROXY ??= proxy;
}

const ignoreUndiciDispatcherError = (_error: unknown): void => {};

// Undici can emit an internal Client "error" while terminating a mid-stream
// fetch body. The body stream still rejects through reader.read(); this listener
// only prevents EventEmitter's unhandled "error" special case from crashing Nycode.
function withUndiciErrorListener<T extends undici.Dispatcher>(dispatcher: T): T {
	if (dispatcher instanceof EventEmitter) {
		EventEmitter.prototype.on.call(dispatcher, "error", ignoreUndiciDispatcherError);
	}
	return dispatcher;
}

function createUndiciClient(origin: string | URL, options: object): undici.Dispatcher {
	return withUndiciErrorListener(new undici.Client(origin, options as undici.Client.Options));
}

function createUndiciOriginDispatcher(origin: string | URL, options: object): undici.Dispatcher {
	const dispatcherOptions = options as undici.Pool.Options;
	if (dispatcherOptions.connections === 1) {
		return createUndiciClient(origin, dispatcherOptions);
	}
	return withUndiciErrorListener(
		new undici.Pool(origin, {
			...dispatcherOptions,
			factory: createUndiciClient,
		}),
	);
}

/**
 * Merge PEM certificates from `NODE_EXTRA_CA_CERTS` (or an explicit path) onto Node's default CA list
 * (`tls.getCACertificates("default")`, which already holds `SSL_CERT_FILE` once applied) so npm `undici` honors custom corporate CAs without dropping public roots.
 */
export function resolveMergedCaCertificates(
	extraCaCertsPath: string | undefined = process.env.NODE_EXTRA_CA_CERTS,
): string[] | undefined {
	const trimmed = extraCaCertsPath?.trim();
	if (!trimmed || !existsSync(trimmed)) return undefined;
	try {
		const raw = readFileSync(trimmed, "utf-8");
		const pemBlocks = parseCaBundle(raw);
		if (pemBlocks.length === 0) return undefined;
		return [...tls.getCACertificates("default"), ...pemBlocks];
	} catch {
		return undefined;
	}
}

const PEM_END = "-----END ";

/**
 * PEM certificates in `pem`, with OpenSSL `TRUSTED CERTIFICATE` blocks reduced to plain certificates
 * (their DER carries trust settings after the certificate, which Node's parser rejects).
 */
export function parseCaBundle(pem: string): string[] {
	const certificates: string[] = [];
	let index = 0;
	// indexOf scanning instead of a lazy regex: linear even on a file with many unterminated blocks.
	while (true) {
		const begin = pem.indexOf("-----BEGIN ", index);
		if (begin < 0) break;
		const labelEnd = pem.indexOf("-----", begin + 11);
		if (labelEnd < 0) break;
		const label = pem.slice(begin + 11, labelEnd);
		const end = pem.indexOf(`${PEM_END}${label}-----`, labelEnd);
		if (end < 0) break;
		const body = pem.slice(labelEnd + 5, end).replace(/\s+/g, "");
		index = end + PEM_END.length + label.length + 5;
		if (label === "CERTIFICATE") {
			const der = Buffer.from(body, "base64");
			if (der.length > 0) certificates.push(toPem(der));
		} else if (label === "TRUSTED CERTIFICATE") {
			const der = firstDerElement(Buffer.from(body, "base64"));
			if (der) certificates.push(toPem(der));
		}
	}
	return certificates;
}

/** The leading DER element of `bytes` (the certificate SEQUENCE), or undefined when malformed. */
function firstDerElement(bytes: Buffer): Buffer | undefined {
	if (bytes.length < 2 || bytes[0] !== 0x30) return undefined;
	const first = bytes[1] ?? 0;
	if (first < 0x80) return bytes.subarray(0, 2 + first);
	const lengthBytes = first & 0x7f;
	if (lengthBytes === 0 || lengthBytes > 4 || bytes.length < 2 + lengthBytes) return undefined;
	let length = 0;
	for (let i = 0; i < lengthBytes; i++) length = length * 256 + (bytes[2 + i] ?? 0);
	const total = 2 + lengthBytes + length;
	return total <= bytes.length ? bytes.subarray(0, total) : undefined;
}

function toPem(der: Buffer): string {
	const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
	return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

let appliedSslCertFile: string | undefined;

/**
 * Add the certificates of `SSL_CERT_FILE` to Node's default CA list, once per file, so corporate TLS proxies work
 * for fetch and WebSocket alike. Returns how many certificates were added; an unreadable file adds none.
 */
export function applySslCertFile(env: NodeJS.ProcessEnv = process.env): number {
	const file = env.SSL_CERT_FILE?.trim();
	if (!file || file === appliedSslCertFile) return 0;
	let extra: string[];
	try {
		extra = parseCaBundle(readFileSync(file, "utf-8"));
	} catch {
		return 0;
	}
	if (extra.length === 0) return 0;
	tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...extra]);
	appliedSslCertFile = file;
	return extra.length;
}

class PolicyHttpProxyDispatcher extends undici.Dispatcher {
	private readonly policy: HttpProxyPolicy;
	private readonly directAgent: undici.Agent;
	private readonly proxyAgents = new Map<string, undici.Dispatcher>();
	private readonly ca: string[] | undefined;
	private readonly timeoutMs: number;
	private readonly sharedOptions: Omit<undici.ProxyAgent.Options, "uri">;

	constructor(policy: HttpProxyPolicy, timeoutMs: number, ca: string[] | undefined) {
		super();
		this.policy = policy;
		this.ca = ca;
		this.timeoutMs = timeoutMs;
		this.sharedOptions = {
			allowH2: false,
			// Keep HTTP origins on CONNECT tunnels as they were before Undici 8.7.
			proxyTunnel: true,
			bodyTimeout: timeoutMs,
			connect: {
				autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
				...(ca ? { ca } : {}),
			},
			headersTimeout: timeoutMs,
			clientFactory: createUndiciClient,
			factory: createUndiciOriginDispatcher,
		};
		this.directAgent = withUndiciErrorListener(
			new undici.Agent({
				allowH2: false,
				bodyTimeout: timeoutMs,
				connect: {
					autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
					...(ca ? { ca } : {}),
				},
				headersTimeout: timeoutMs,
				factory: createUndiciOriginDispatcher,
			}),
		);
	}

	private getProxyAgent(proxyUri: string): undici.Dispatcher {
		let agent = this.proxyAgents.get(proxyUri);
		if (!agent) {
			// Credentials in the URL are decoded by the agent itself; the policy only hands over socks5:/socks: URLs.
			agent = withUndiciErrorListener(
				proxyUri.startsWith("socks")
					? new undici.Socks5ProxyAgent(proxyUri, this.ca ? { requestTls: { ca: this.ca } } : {})
					: new undici.ProxyAgent({
							...this.sharedOptions,
							uri: proxyUri,
						}),
			);
			this.proxyAgents.set(proxyUri, agent);
		}
		return agent;
	}

	override dispatch(options: undici.Agent.DispatchOptions, handler: undici.Dispatcher.DispatchHandler): boolean {
		const proxyUri = selectProxyUrl(options.origin, this.policy);
		if (!proxyUri) {
			return this.directAgent.dispatch(options, handler);
		}
		const agent = this.getProxyAgent(proxyUri);
		// Socks5ProxyAgent builds its pool without timeouts; undici honors them per request, so pass the user's choice.
		return proxyUri.startsWith("socks")
			? agent.dispatch({ ...options, headersTimeout: this.timeoutMs, bodyTimeout: this.timeoutMs }, handler)
			: agent.dispatch(options, handler);
	}

	private closeAll(): Promise<void> {
		return Promise.all([
			this.directAgent.close(),
			...[...this.proxyAgents.values()].map((agent) => agent.close()),
		]).then(() => undefined);
	}

	private destroyAll(err: Error | null): Promise<void> {
		return Promise.all([
			this.directAgent.destroy(err),
			...[...this.proxyAgents.values()].map((agent) => agent.destroy(err)),
		]).then(() => undefined);
	}

	override close(callback: () => void): void;
	override close(): Promise<void>;
	override close(callback?: () => void): Promise<void> | void {
		const done = this.closeAll();
		if (!callback) return done;
		void done.then(callback, callback);
	}

	override destroy(err: Error | null, callback: () => void): void;
	override destroy(callback: () => void): void;
	override destroy(err: Error | null): Promise<void>;
	override destroy(): Promise<void>;
	override destroy(errOrCallback?: Error | null | (() => void), callback?: () => void): Promise<void> | void {
		const cb = typeof errOrCallback === "function" ? errOrCallback : callback;
		const err = typeof errOrCallback === "function" ? null : (errOrCallback ?? null);
		const done = this.destroyAll(err);
		if (!cb) return done;
		void done.then(cb, cb);
	}
}

export function createPolicyHttpDispatcher(
	timeoutMs: number = DEFAULT_HTTP_IDLE_TIMEOUT_MS,
	env: NodeJS.ProcessEnv = process.env,
	onWarning?: (warning: string) => void,
): undici.Dispatcher {
	const normalizedTimeoutMs = parseHttpIdleTimeoutMs(timeoutMs);
	if (normalizedTimeoutMs === undefined) {
		throw new Error(`Invalid HTTP idle timeout: ${String(timeoutMs)}`);
	}
	const policy = resolveProxyPolicy(env);
	for (const warning of policy.warnings) {
		if (onWarning) {
			onWarning(warning);
		} else if (!emittedProxyWarnings.has(warning)) {
			emittedProxyWarnings.add(warning);
			process.stderr.write(`[nycode:http-proxy] ${warning}\n`);
		}
	}
	return withUndiciErrorListener(
		new PolicyHttpProxyDispatcher(policy, normalizedTimeoutMs, resolveMergedCaCertificates(env.NODE_EXTRA_CA_CERTS)),
	);
}

export function configureHttpDispatcher(timeoutMs: number = DEFAULT_HTTP_IDLE_TIMEOUT_MS): void {
	applySslCertFile();
	const dispatcher = createPolicyHttpDispatcher(timeoutMs, process.env);
	undici.setGlobalDispatcher(dispatcher);
	// Keep fetch and the dispatcher on the same undici implementation. Node 26.0's
	// bundled fetch can otherwise consume compressed responses through npm undici's
	// dispatcher without decompressing them, causing response.json() failures.
	// If a caller replaced fetch after module load, preserve that deliberate override.
	const shouldInstallGlobals =
		installedGlobalFetch === undefined
			? globalThis.fetch === originalGlobalFetch
			: globalThis.fetch === installedGlobalFetch;
	if (shouldInstallGlobals) {
		undici.install?.();
		installedGlobalFetch = globalThis.fetch;
	}
}

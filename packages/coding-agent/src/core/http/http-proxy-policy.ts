import { isIP } from "node:net";
import { isLoopbackAddress } from "./ip-address-ranges.ts";

export interface HttpProxyRule {
	host: string;
	port: number | undefined;
	wildcardSubdomain: boolean;
	ipv4Cidr: { network: number; mask: number } | undefined;
}

export interface HttpProxyPolicy {
	httpProxy: string | undefined;
	httpsProxy: string | undefined;
	noProxyAll: boolean;
	noProxyRules: HttpProxyRule[];
	warnings: string[];
}

function parseIpv4Uint32(ip: string): number | undefined {
	const parts = ip.split(".");
	if (parts.length !== 4) return undefined;
	let out = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return undefined;
		const octet = Number(part);
		if (octet < 0 || octet > 255) return undefined;
		out = ((out << 8) | octet) >>> 0;
	}
	return out;
}

function stripIpv6Brackets(host: string): string {
	return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Universal loopback check (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `[::ffff:127.0.0.0/8]`).
 * Loopback targets always bypass proxies even when `NO_PROXY` is unset.
 */
export function isLoopbackHost(rawHost: string): boolean {
	const trimmed = rawHost.trim().toLowerCase();
	if (!trimmed) return false;
	const host = stripIpv6Brackets(trimmed).replace(/\.$/, "");
	if (host === "localhost" || host.endsWith(".localhost")) {
		return true;
	}
	return isLoopbackAddress(trimmed);
}

/** Redact `username:password@` or `:password@` in proxy URLs before emitting any diagnostic message. */
export function redactProxyUrl(raw: string): string {
	// The password part may hold "/" (that is what makes such a URL malformed), so it runs up to the last "@".
	return raw.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^/\s:@]+(?::\S*)?|:\S+)@/gi, "$1[redacted]@");
}

/**
 * Pick the first non-blank value among candidate env var names.
 * Blank/whitespace lowercase variables (`http_proxy="  "`) never shadow uppercase (`HTTP_PROXY`).
 */
function pickEnvNonBlank(
	env: NodeJS.ProcessEnv,
	names: readonly string[],
): { name: string; value: string } | undefined {
	for (const name of names) {
		const raw = env[name];
		if (typeof raw === "string") {
			const trimmed = raw.trim();
			if (trimmed.length > 0) {
				return { name, value: trimmed };
			}
		}
	}
	return undefined;
}

/** Accepts HTTP(S) and SOCKS5 proxy URLs; other schemes warn (credentials redacted) and fall back to direct. */
function acceptHttpProxyUrl(sourceName: string, rawValue: string, warnings: string[]): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(rawValue);
	} catch {
		warnings.push(`Ignoring malformed proxy URL in ${sourceName}: ${redactProxyUrl(rawValue)}`);
		return undefined;
	}
	const proto = parsed.protocol.toLowerCase();
	if (proto === "http:" || proto === "https:") {
		return parsed.toString();
	}
	// undici's Socks5ProxyAgent takes `socks5:`/`socks:` only and always sends the target as a domain (socks5h semantics).
	if (proto === "socks5:" || proto === "socks:") {
		return parsed.toString();
	}
	if (proto === "socks5h:") {
		return parsed.toString().replace(/^socks5h:/i, "socks5:");
	}
	warnings.push(
		`Ignoring unsupported proxy scheme "${proto.replace(/:$/, "")}" in ${sourceName} (${redactProxyUrl(rawValue)}); falling back to direct connection`,
	);
	return undefined;
}

function parseNoProxyRules(rawNoProxy: string | undefined): { noProxyAll: boolean; rules: HttpProxyRule[] } {
	if (!rawNoProxy) return { noProxyAll: false, rules: [] };
	const rules: HttpProxyRule[] = [];
	for (const token of rawNoProxy.split(/[,\s]+/)) {
		const trimmed = token.trim().toLowerCase();
		if (!trimmed) continue;
		if (trimmed === "*") {
			return { noProxyAll: true, rules: [] };
		}
		// IPv4 CIDR `10.0.0.0/8`
		const slashIdx = trimmed.indexOf("/");
		if (slashIdx !== -1) {
			const ipPart = trimmed.slice(0, slashIdx);
			const prefixPart = trimmed.slice(slashIdx + 1);
			const ipNum = parseIpv4Uint32(ipPart);
			const prefix = /^\d{1,2}$/.test(prefixPart) ? Number(prefixPart) : -1;
			if (ipNum !== undefined && prefix >= 0 && prefix <= 32) {
				const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
				rules.push({
					host: ipPart,
					port: undefined,
					wildcardSubdomain: false,
					ipv4Cidr: { network: (ipNum & mask) >>> 0, mask },
				});
			}
			continue;
		}

		let hostPart = trimmed;
		let port: number | undefined;
		if (hostPart.startsWith("[")) {
			const closeBracket = hostPart.indexOf("]");
			if (closeBracket !== -1) {
				const rest = hostPart.slice(closeBracket + 1);
				hostPart = hostPart.slice(1, closeBracket);
				if (rest.startsWith(":") && /^\d+$/.test(rest.slice(1))) {
					port = Number(rest.slice(1));
				}
			}
		} else {
			const firstColon = hostPart.indexOf(":");
			const lastColon = hostPart.lastIndexOf(":");
			if (firstColon !== -1 && firstColon === lastColon && /^\d+$/.test(hostPart.slice(lastColon + 1))) {
				port = Number(hostPart.slice(lastColon + 1));
				hostPart = hostPart.slice(0, lastColon);
			}
		}

		if (hostPart.startsWith("*.")) {
			hostPart = hostPart.slice(1);
		}
		const wildcardSubdomain = hostPart.startsWith(".");
		const normalizedHost = wildcardSubdomain ? hostPart.slice(1) : hostPart;
		if (!normalizedHost) continue;
		rules.push({
			host: normalizedHost,
			port,
			wildcardSubdomain,
			ipv4Cidr: undefined,
		});
	}
	return { noProxyAll: false, rules };
}

export function resolveProxyPolicy(env: NodeJS.ProcessEnv = process.env): HttpProxyPolicy {
	const warnings: string[] = [];
	const rawHttp =
		pickEnvNonBlank(env, ["http_proxy", "HTTP_PROXY"]) ?? pickEnvNonBlank(env, ["all_proxy", "ALL_PROXY"]);
	const rawHttps =
		pickEnvNonBlank(env, ["https_proxy", "HTTPS_PROXY"]) ?? pickEnvNonBlank(env, ["all_proxy", "ALL_PROXY"]);
	const rawNoProxy = pickEnvNonBlank(env, ["no_proxy", "NO_PROXY"]);

	const httpProxy = rawHttp ? acceptHttpProxyUrl(rawHttp.name, rawHttp.value, warnings) : undefined;
	const httpsProxy = rawHttps ? acceptHttpProxyUrl(rawHttps.name, rawHttps.value, warnings) : undefined;
	const { noProxyAll, rules } = parseNoProxyRules(rawNoProxy?.value);

	return {
		httpProxy,
		httpsProxy,
		noProxyAll,
		noProxyRules: rules,
		warnings,
	};
}

function defaultPortForProtocol(protocol: string): number {
	return protocol === "https:" || protocol === "wss:" ? 443 : 80;
}

function matchesNoProxy(host: string, port: number, rules: readonly HttpProxyRule[]): boolean {
	const ipv4 = isIP(host) === 4 ? parseIpv4Uint32(host) : undefined;
	for (const rule of rules) {
		if (rule.port !== undefined && rule.port !== port) continue;
		if (rule.ipv4Cidr) {
			if (ipv4 !== undefined && (ipv4 & rule.ipv4Cidr.mask) >>> 0 === rule.ipv4Cidr.network) {
				return true;
			}
			continue;
		}
		if (host === rule.host) return true;
		if (host.endsWith(`.${rule.host}`)) return true;
	}
	return false;
}

/**
 * Return the proxy URL to use for `origin` under `policy`, or `undefined` for direct connection.
 */
export function selectProxyUrl(origin: string | URL | undefined, policy: HttpProxyPolicy): string | undefined {
	if (!origin || policy.noProxyAll) return undefined;
	let parsed: URL;
	try {
		parsed = typeof origin === "string" ? new URL(origin) : origin;
	} catch {
		return undefined;
	}
	const protocol = parsed.protocol.toLowerCase();
	const candidate =
		protocol === "https:" || protocol === "wss:"
			? policy.httpsProxy
			: protocol === "http:" || protocol === "ws:"
				? policy.httpProxy
				: undefined;
	if (!candidate) return undefined;

	const host = stripIpv6Brackets(parsed.hostname).toLowerCase();
	if (!host || isLoopbackHost(host)) return undefined;

	const effectivePort = parsed.port ? Number(parsed.port) : defaultPortForProtocol(protocol);
	if (matchesNoProxy(host, effectivePort, policy.noProxyRules)) return undefined;

	return candidate;
}

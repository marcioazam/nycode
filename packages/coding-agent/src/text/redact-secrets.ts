// Best-effort removal of credentials from free text before it is persisted or shared (crash log, /bug bundle).

export const REDACTED = "<redacted>";

// Each pattern has one unambiguous quantifier per run, so matching stays linear on hostile text.
const TEXT_SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
	[/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/-]{16,}=*/gi, `$1 ${REDACTED}`],
	[/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
	[/\bsk-[A-Za-z0-9_-]{20,}/g, REDACTED],
	[/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
	[/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
	[/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
	[/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED],
	[/\b(api[_-]?key|token|secret|password|passwd)\b(\s*[:=]\s*)(["']?)[^\s"']{8,}/gi, `$1$2$3${REDACTED}`],
];

/** Replace bearer/basic tokens, URL userinfo, provider keys, JWTs and `key=value` secrets in `text`; idempotent. */
export function redactSecretsText(text: string): string {
	return TEXT_SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

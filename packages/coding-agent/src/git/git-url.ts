import hostedGitInfo from "hosted-git-info";

/**
 * Parsed git URL information.
 */
export type GitSource = {
	/** Always "git" for git sources */
	type: "git";
	/** Clone URL (always valid for git clone, without ref suffix) */
	repo: string;
	/** Git host domain (e.g., "github.com") */
	host: string;
	/** Repository path (e.g., "user/repo") */
	path: string;
	/** Git ref (branch, tag, commit) if specified; the key is present with `undefined` when the source names none */
	ref?: string | undefined;
	/** True if ref was specified. `nycode update` reconciles the checkout to the ref but does not move the ref. */
	pinned: boolean;
};

function splitRef(url: string): { repo: string; ref?: string | undefined } {
	const hashIndex = url.indexOf("#");
	const withoutFragment = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
	const fragmentRef = hashIndex >= 0 ? url.slice(hashIndex + 1) || undefined : undefined;

	const scpLikeMatch = withoutFragment.match(/^git@([^:]+):(.+)$/);
	if (scpLikeMatch) {
		const pathWithMaybeRef = scpLikeMatch[2] ?? "";
		const refSeparator = pathWithMaybeRef.indexOf("@");
		if (refSeparator < 0) return { repo: withoutFragment, ref: fragmentRef };
		const repoPath = pathWithMaybeRef.slice(0, refSeparator);
		const ref = pathWithMaybeRef.slice(refSeparator + 1);
		if (!repoPath || !ref) return { repo: withoutFragment, ref: fragmentRef };
		return {
			repo: `git@${scpLikeMatch[1] ?? ""}:${repoPath}`,
			ref,
		};
	}

	if (withoutFragment.includes("://")) {
		try {
			const parsed = new URL(withoutFragment);
			const pathWithMaybeRef = parsed.pathname.replace(/^\/+/, "");
			const refSeparator = pathWithMaybeRef.indexOf("@");
			if (refSeparator < 0) return { repo: withoutFragment, ref: fragmentRef };
			const repoPath = pathWithMaybeRef.slice(0, refSeparator);
			const ref = pathWithMaybeRef.slice(refSeparator + 1);
			if (!repoPath || !ref) return { repo: withoutFragment, ref: fragmentRef };
			parsed.pathname = `/${repoPath}`;
			return {
				repo: parsed.toString().replace(/\/$/, ""),
				ref,
			};
		} catch {
			return { repo: withoutFragment, ref: fragmentRef };
		}
	}

	const slashIndex = withoutFragment.indexOf("/");
	if (slashIndex < 0) {
		return { repo: withoutFragment, ref: fragmentRef };
	}
	const host = withoutFragment.slice(0, slashIndex);
	const pathWithMaybeRef = withoutFragment.slice(slashIndex + 1);
	const refSeparator = pathWithMaybeRef.indexOf("@");
	if (refSeparator < 0) {
		return { repo: withoutFragment, ref: fragmentRef };
	}
	const repoPath = pathWithMaybeRef.slice(0, refSeparator);
	const ref = pathWithMaybeRef.slice(refSeparator + 1);
	if (!repoPath || !ref) {
		return { repo: withoutFragment, ref: fragmentRef };
	}
	return {
		repo: `${host}/${repoPath}`,
		ref,
	};
}

function stripTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) {
		end--;
	}
	return end === value.length ? value : value.slice(0, end);
}

function canonicalizeHostedRepo(rawRepo: string, host: string, repoPath: string): string {
	if (!host) return rawRepo;
	const scpLikeMatch = rawRepo.match(/^git@([^:]+):(.+)$/);
	if (scpLikeMatch) {
		const rawPath = stripTrailingSlashes(scpLikeMatch[2] ?? "");
		const suffix = rawPath === `${repoPath}.git` ? ".git" : "";
		return `git@${host}:${repoPath}${suffix}`;
	}
	if (rawRepo.includes("://")) {
		try {
			const parsed = new URL(rawRepo);
			const rawPath = stripTrailingSlashes(parsed.pathname.replace(/^\/+/, ""));
			const suffix = rawPath === `${repoPath}.git` ? ".git" : "";
			parsed.pathname = `/${repoPath}${suffix}`;
			parsed.search = "";
			parsed.hash = "";
			return parsed.toString().replace(/\/$/, "");
		} catch {
			return `https://${host}/${repoPath}`;
		}
	}
	const trimmed = stripTrailingSlashes(rawRepo);
	const suffix = trimmed.endsWith(`/${repoPath}.git`) || trimmed === `${repoPath}.git` ? ".git" : "";
	return `https://${host}/${repoPath}${suffix}`;
}

function decodeForValidation(value: string): string | null {
	try {
		return decodeURIComponent(value);
	} catch {
		return null;
	}
}

function hasUnsafeGitInstallPart(value: string, allowSlash: boolean): boolean {
	const decoded = decodeForValidation(value);
	if (decoded === null) {
		return true;
	}
	const candidates = [value, decoded];
	for (const candidate of candidates) {
		if (candidate.includes("\0") || candidate.includes("\\") || candidate.startsWith("/")) {
			return true;
		}
		if (!allowSlash && candidate.includes("/")) {
			return true;
		}
		if (candidate.split("/").includes("..")) {
			return true;
		}
	}
	return false;
}

function buildGitSource(args: {
	repo: string;
	host: string;
	path: string;
	ref?: string | undefined;
}): GitSource | null {
	if (args.path.startsWith("/")) {
		return null;
	}
	const normalizedPath = args.path.replace(/\.git$/, "").replace(/^\/+/, "");
	if (!args.host || !normalizedPath || normalizedPath.split("/").length < 2) {
		return null;
	}
	if (hasUnsafeGitInstallPart(args.host, false) || hasUnsafeGitInstallPart(normalizedPath, true)) {
		return null;
	}

	return {
		type: "git",
		repo: args.repo,
		host: args.host,
		path: normalizedPath,
		ref: args.ref,
		pinned: Boolean(args.ref),
	};
}

function parseGenericGitUrl(url: string): GitSource | null {
	const { repo: repoWithoutRef, ref } = splitRef(url);
	let repo = repoWithoutRef;
	let host = "";
	let path = "";

	const scpLikeMatch = repoWithoutRef.match(/^git@([^:]+):(.+)$/);
	if (scpLikeMatch) {
		host = scpLikeMatch[1] ?? "";
		path = scpLikeMatch[2] ?? "";
	} else if (
		repoWithoutRef.startsWith("https://") ||
		repoWithoutRef.startsWith("http://") ||
		repoWithoutRef.startsWith("ssh://") ||
		repoWithoutRef.startsWith("git://")
	) {
		try {
			const parsed = new URL(repoWithoutRef);
			host = parsed.hostname;
			path = parsed.pathname.replace(/^\/+/, "");
		} catch {
			return null;
		}
	} else {
		const slashIndex = repoWithoutRef.indexOf("/");
		if (slashIndex < 0) {
			return null;
		}
		host = repoWithoutRef.slice(0, slashIndex);
		path = repoWithoutRef.slice(slashIndex + 1);
		if (!host.includes(".") && host !== "localhost") {
			return null;
		}
		repo = `https://${repoWithoutRef}`;
	}

	return buildGitSource({ repo, host, path, ref });
}

/**
 * Parse git source into a GitSource.
 *
 * Rules:
 * - With git: prefix, accept all historical shorthand forms.
 * - Without git: prefix, only accept explicit protocol URLs.
 */
export function parseGitUrl(source: string): GitSource | null {
	const trimmed = source.trim();
	const hasGitPrefix = trimmed.startsWith("git:");
	const url = hasGitPrefix ? trimmed.slice(4).trim() : trimmed;

	if (!hasGitPrefix && !/^(https?|ssh|git):\/\//i.test(url)) {
		return null;
	}

	const split = splitRef(url);

	const hostedCandidates = [split.ref ? `${split.repo}#${split.ref}` : undefined, url].filter(
		(value): value is string => Boolean(value),
	);
	for (const candidate of hostedCandidates) {
		const info = hostedGitInfo.fromUrl(candidate);
		if (info) {
			if (split.ref && info.project?.includes("@")) {
				continue;
			}
			const host = info.domain || "";
			const repoPath = `${info.user}/${info.project}`;
			return buildGitSource({
				repo: canonicalizeHostedRepo(split.repo, host, repoPath),
				host,
				path: repoPath,
				ref: info.committish || split.ref || undefined,
			});
		}
	}

	const httpsCandidates = [split.ref ? `https://${split.repo}#${split.ref}` : undefined, `https://${url}`].filter(
		(value): value is string => Boolean(value),
	);
	for (const candidate of httpsCandidates) {
		const info = hostedGitInfo.fromUrl(candidate);
		if (info) {
			if (split.ref && info.project?.includes("@")) {
				continue;
			}
			const host = info.domain || "";
			const repoPath = `${info.user}/${info.project}`;
			return buildGitSource({
				repo: canonicalizeHostedRepo(split.repo, host, repoPath),
				host,
				path: repoPath,
				ref: info.committish || split.ref || undefined,
			});
		}
	}

	return parseGenericGitUrl(url);
}

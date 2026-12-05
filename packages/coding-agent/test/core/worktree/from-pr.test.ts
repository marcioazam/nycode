import { describe, expect, it, vi } from "vitest";
import {
	matchesPrRef,
	type PrSessionCandidate,
	parsePrRef,
	resolveFromPr,
} from "../../../src/core/worktree/manager.ts";

describe("Finding 32: --from-pr and PR/MR session matching", () => {
	it("parses GitHub PR, GitLab MR, Bitbucket PR URLs, and bare PR numbers", () => {
		expect(parsePrRef("https://github.com/acme/nycode/pull/42")).toEqual({
			provider: "github",
			owner: "acme",
			repo: "nycode",
			number: 42,
			url: "https://github.com/acme/nycode/pull/42",
		});

		expect(parsePrRef("https://gitlab.com/group/sub/repo/-/merge_requests/19")).toEqual({
			provider: "gitlab",
			owner: "group/sub",
			repo: "repo",
			number: 19,
			url: "https://gitlab.com/group/sub/repo/-/merge_requests/19",
		});

		expect(parsePrRef("https://bitbucket.org/team/app/pull-requests/7")).toEqual({
			provider: "bitbucket",
			owner: "team",
			repo: "app",
			number: 7,
			url: "https://bitbucket.org/team/app/pull-requests/7",
		});

		expect(parsePrRef("#123")).toEqual({ provider: "github", number: 123, url: "#123" });
		expect(parsePrRef("123")).toEqual({ provider: "github", number: 123, url: "#123" });
		expect(parsePrRef("not-a-pr")).toBeUndefined();
	});

	it("parses GitLab MRs on self-hosted hosts and rejects near-misses in linear time", () => {
		expect(parsePrRef("https://gitlab.example.com:8443/team/repo/-/merge_requests/5/diffs?x=1#n")).toEqual({
			provider: "gitlab",
			owner: "team",
			repo: "repo",
			number: 5,
			url: "https://gitlab.example.com:8443/team/repo/-/merge_requests/5",
		});
		expect(parsePrRef("https://example.com/team/repo/-/merge_requests/5")).toBeUndefined();
		expect(parsePrRef("https://gitlab.com/-/merge_requests/5")).toBeUndefined();
		expect(parsePrRef("https://gitlab.com/team/repo/-/merge_requests/5x")).toBeUndefined();
		// CodeQL js/polynomial-redos input shape: a host repeating "gitlab" with no MR path.
		const startedAt = Date.now();
		expect(parsePrRef(`http://${"gitlab".repeat(50_000)}`)).toBeUndefined();
		expect(Date.now() - startedAt).toBeLessThan(1_000);
	});

	it("matches sessions by PR URL, number, provider, or branch for /resume filtering", () => {
		const ghRef = {
			provider: "github" as const,
			number: 42,
			url: "https://github.com/acme/nycode/pull/42",
			branch: "feat/worktrees",
		};
		expect(matchesPrRef(ghRef, "https://github.com/acme/nycode/pull/42")).toBe(true);
		expect(matchesPrRef(ghRef, "42")).toBe(true);
		expect(matchesPrRef(ghRef, "#42")).toBe(true);
		expect(matchesPrRef(ghRef, "feat/worktrees")).toBe(true);
		expect(matchesPrRef(ghRef, "https://gitlab.com/acme/nycode/-/merge_requests/42")).toBe(false);
		expect(matchesPrRef(undefined, "42")).toBe(false);
	});

	it("resolves --from-pr by URL, number, and current branch via gh pr view", async () => {
		const sessions: PrSessionCandidate[] = [
			{
				id: "s-gh-42",
				path: "/tmp/s-gh-42.jsonl",
				name: "PR 42 work",
				prRef: {
					provider: "github",
					number: 42,
					url: "https://github.com/acme/nycode/pull/42",
					branch: "feat/worktrees",
				},
			},
			{
				id: "s-gl-19",
				path: "/tmp/s-gl-19.jsonl",
				name: "MR 19",
				prRef: {
					provider: "gitlab",
					number: 19,
					url: "https://gitlab.com/team/repo/-/merge_requests/19",
					branch: "fix/ci",
				},
			},
		];

		// Direct URL match (no gh invocation needed)
		const ghSpy = vi.fn(async () =>
			JSON.stringify({
				number: 42,
				url: "https://github.com/acme/nycode/pull/42",
				headRefName: "feat/worktrees",
			}),
		);
		const byUrl = await resolveFromPr({
			cwd: "/tmp",
			value: "https://gitlab.com/team/repo/-/merge_requests/19",
			sessions,
			ghRunner: ghSpy,
		});
		expect(byUrl.kind).toBe("matched");
		if (byUrl.kind === "matched") expect(byUrl.session.id).toBe("s-gl-19");
		expect(ghSpy).not.toHaveBeenCalled();

		// Bare number resolves cleanly (with gh enrichment)
		const byNumber = await resolveFromPr({ cwd: "/tmp", value: "42", sessions, ghRunner: ghSpy });
		expect(byNumber.kind).toBe("matched");
		if (byNumber.kind === "matched") expect(byNumber.session.id).toBe("s-gh-42");

		// No value -> resolves current branch PR via gh pr view
		const byBranch = await resolveFromPr({ cwd: "/tmp", sessions, ghRunner: ghSpy });
		expect(byBranch.kind).toBe("matched");
		if (byBranch.kind === "matched") expect(byBranch.session.id).toBe("s-gh-42");

		// Unmatched PR returns not_found
		const missing = await resolveFromPr({
			cwd: "/tmp",
			value: "999",
			sessions,
			ghRunner: async () => {
				throw new Error("no gh");
			},
		});
		expect(missing.kind).toBe("not_found");
	});
});

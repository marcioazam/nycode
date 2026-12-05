// Regression test for H-026: `.nycode/extensions/import-repro.ts` looks for the session gist that
// `.github/workflows/issue-analysis.yml` posts on issues, but this fork does not run that workflow,
// so `/ir` with an issue URL of the fork scanned every comment page and then failed with a bare
// "no gist link" error. The lookup must fail early — before the comment scan — with an error that
// names the missing workflow and the working alternatives.
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveIssueGistId } from "../../../../../.nycode/extensions/import-repro.ts";

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("resolveIssueGistId", () => {
	it("fails early with an actionable error when the repo has no issue-analysis workflow", async () => {
		const fetchedUrls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				fetchedUrls.push(url);
				if (url.includes("/contents/.github/workflows/issue-analysis.yml")) {
					return new Response("Not Found", { status: 404 });
				}
				// The comment scan must never run for a repo without the workflow.
				return jsonResponse(200, []);
			}),
		);

		const error = await resolveIssueGistId("example-owner", "example-repo", "42").then(
			() => undefined,
			(caught: unknown) => caught,
		);
		expect(error).toBeInstanceOf(Error);
		const message = (error as Error).message;
		expect(message).toContain("issue-analysis.yml");
		expect(message).toContain("example-owner/example-repo");
		// Actionable: names what does work.
		expect(message).toMatch(/gist ID|gist-url|gist URL/);
		expect(
			fetchedUrls.some((url) => url.includes("/comments")),
			`comment scan should not run, fetched: ${fetchedUrls.join(", ")}`,
		).toBe(false);
	});

	it("scans the issue comments when the workflow exists and returns the newest gist id", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/contents/.github/workflows/issue-analysis.yml")) {
					return jsonResponse(200, { type: "file" });
				}
				if (url.includes("/comments")) {
					return jsonResponse(200, [
						{
							user: { login: "github-actions[bot]" },
							body: "repro session: https://gist.github.com/mitsuhiko/b4d100022aefb12f25dd2d8485e0a82a",
						},
					]);
				}
				return new Response("unexpected", { status: 500 });
			}),
		);

		await expect(resolveIssueGistId("earendil-works", "pi", "123")).resolves.toBe("b4d100022aefb12f25dd2d8485e0a82a");
	});

	it("still scans when the workflow check itself fails (rate limit), preserving the old behavior", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/contents/.github/workflows/issue-analysis.yml")) {
					return new Response("rate limited", { status: 403 });
				}
				if (url.includes("/comments")) {
					return jsonResponse(200, [
						{
							user: { login: "github-actions[bot]" },
							body: "https://gist.github.com/x/b4d100022aefb12f25dd2d8485e0a82a",
						},
					]);
				}
				return new Response("unexpected", { status: 500 });
			}),
		);

		await expect(resolveIssueGistId("earendil-works", "pi", "123")).resolves.toBe("b4d100022aefb12f25dd2d8485e0a82a");
	});
});

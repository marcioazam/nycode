// Reloads of an admission's source and of the admitted type.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { type Admit, defineFacet, type Self } from "../../../../src/host/index.ts";
import type { TestPrincipal } from "../../../support/hosts.ts";
import { statesOf } from "../../../support/links.ts";
import { delivered, rejection } from "../../../support/observation.ts";
import {
	Access,
	AccessV2,
	accessFacet,
	admitBy,
	Doc,
	DocGives,
	DocV2,
	docFacet,
	Missing,
	reports,
	role,
	served,
	told,
	Work,
} from "./admission-test-support.ts";

describe("a reload of an admission's source (test 20)", () => {
	it("to an equal decision: the running call completes, nothing is rebuilt, the decision is kept while the source loads", async () => {
		const built: string[] = [];
		const natives: string[] = [];
		const gate = Promise.withResolvers<void>();
		const opened = Promise.withResolvers<void>();
		const code = { built, gate: gate.promise, opened: Promise.resolve(), natives };
		const { h, errors, reload } = await served(code, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const states = statesOf(await doc.state.watch(context));
		const writing = doc.write ? doc.write("x", context) : undefined;
		// The source's successor stays loading until its native opens: the last decision is kept meanwhile.
		const report = await reload({ access: accessFacet({ opened: opened.promise }) });
		expect(report.objects).toEqual([{ object: "test.access", kind: "restarted" }]);
		await delivered();
		const access = h.hold(Access, {}, context);
		expect(access.state.value.kind).toBe("loading");
		expect(doc.state.value.kind).toBe("live");
		gate.resolve();
		expect(await writing).toBe("write:x");
		opened.resolve();
		await delivered();
		expect(access.state.value.kind).toBe("live");
		// The modes are the store's documents: the same decision, no new attempt, no native reopened.
		expect(built).toEqual(["a:write"]);
		expect(natives).toEqual(["open"]);
		expect(states).toEqual([]);
		expect(errors).toEqual([]);
		access.release();
		await h.close(context);
	});

	it("whose successor parks seals its readers, which rebuild once it is back", async () => {
		const built: string[] = [];
		const { h, reload } = await served({ built }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		await reload({ access: accessFacet({ needsMissing: true }) });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((doc.state.value as { cause: { error: Error } }).cause.error.message).toBe(
			"waiting for test.access: test.missing is not served here",
		);
		await reload({ access: accessFacet() });
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read", "a:read"]);
		await h.close(context);
	});

	it("whose contract is bumped without accepts seals its readers until their code follows; with accepts it seals nothing", async () => {
		const built: string[] = [];
		const { h, reload } = await served({ built }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		// Version 1 still bound through `accepts` (an added member needs no mapping): the reader is untouched.
		await reload({ access: accessFacet({}, AccessV2, { 1: {} }) });
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read"]);
		// Without `accepts` the reader's version is refused: failed, not loading, so it fails closed.
		await reload({ access: accessFacet({}, AccessV2) });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect((doc.state.value as { cause: { error: Error } }).cause.error.message).toContain("test.access v1");
		await reload({ access: accessFacet({}, AccessV2, { 1: {} }) });
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read", "a:read"]);
		await h.close(context);
	});

	it("that removes it parks its readers on it; serving it again rebuilds them", async () => {
		const built: string[] = [];
		const { h, set, reload } = await served({ built }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const none = defineFacet<TestPrincipal>(() => {});
		await reload({ access: none });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await reload({ access: accessFacet() });
		// A new store object: its modes start over, and the reader is denied until it is allowed again.
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		await set("read");
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read", "a:read"]);
		await h.close(context);
	});
});

describe("a reload of the admitted type (2.5, test 20)", () => {
	it("records the new admit without effects and rehearses the new factory with an equal admission fingerprint", async () => {
		const built: string[] = [];
		const shares: string[] = [];
		const { h, reload } = await served({ built }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const rehearsed: string[] = [];
		const failing = docFacet(
			{
				built: rehearsed,
				admit: admitBy(true),
				declare: () => {
					throw new Error("the new factory throws");
				},
			},
			Doc,
			shares,
		);
		const report = await reload({ doc: failing });
		// Rehearsed with the object's current value: its throw keeps the plugin on its old code.
		expect(rehearsed).toEqual(["a:read"]);
		expect(report.failed.map(({ plugin, error }) => [plugin, (error as Error).message])).toEqual([
			["@test/doc", 'plugin "@test/doc", test.doc(a): the new factory throws'],
		]);
		// The recorded `admit` declared a share: nothing was made for it.
		expect(shares).toEqual([]);
		expect(doc.state.value.kind).toBe("live");
		expect(built).toEqual(["a:read"]);
		await h.close(context);
	});

	it("does not rehearse across another admission fingerprint, or without a value: the factory's error is its activation's", async () => {
		const { h, errors, set, reload } = await served({ built: [] }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const rehearsed: string[] = [];
		const job = (self: Self<TestPrincipal>) => void self.job(Work, { run: async () => 1 });
		// Another fingerprint: the plugin applies, and the refused job fails the restarted object.
		const other = await reload({ doc: docFacet({ built: rehearsed, declare: job }, DocV2) });
		expect(other.failed).toEqual([]);
		expect(rehearsed).toEqual([]);
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "broken" } });
		expect(reports(errors).filter((report) => report.includes("self.job")).length).toBe(1);
		// No value (the object is denied): not rehearsed either, reported when it is allowed.
		await reload({ doc: docFacet({ built: [] }) });
		await set("none");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		errors.length = 0;
		const ran: string[] = [];
		const denied = await reload({ doc: docFacet({ built: ran, declare: job }) });
		expect(denied.failed).toEqual([]);
		expect([ran, reports(errors)]).toEqual([[], []]);
		await set("read");
		await delivered();
		expect(ran).toEqual(["a:read"]);
		expect(reports(errors).filter((report) => report.includes("self.job")).length).toBe(1);
		await h.close(context);
	});

	// Found by the review of round 1 (keeper 4, Opus S1): the admission fingerprint's gives were untested.
	it("does not rehearse when a reload keeps its ticks' names but changes what one gives", async () => {
		const { h, reload } = await served({ built: [] }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		expect(doc.state.value.kind).toBe("live");
		const rehearsed: string[] = [];
		const report = await reload({ doc: docFacet({ built: rehearsed }, DocGives) });
		expect([report.failed, rehearsed]).toEqual([[], []]);
		doc.release();
		await h.close(context);
	});

	it("a dependency only the newly admitted branch declares parks the object after the commit", async () => {
		const { h, set, reload } = await served({ built: [] }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const declare = (self: Self<TestPrincipal>, mode: string) => {
			if (mode === "write") self.get(Missing, {});
		};
		// Rehearsed as a reader: the writer's request is not recorded.
		expect((await reload({ doc: docFacet({ built: [], declare }) })).failed).toEqual([]);
		await delivered();
		expect(doc.state.value.kind).toBe("live");
		await set("write");
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		await h.close(context);
	});

	it("a denial between staging and activation: the new factory never runs", async () => {
		const built: string[] = [];
		const { h, set, reload } = await served({ built: [] }, { mode: "read" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const reloading = reload({ doc: docFacet({ built }) });
		await set("none");
		await reloading;
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		// Staging rehearsed it once; no attempt ran it.
		expect(built).toEqual(["a:read"]);
		await h.close(context);
	});

	it("a decision change while its old attempt drains seals that attempt at once", async () => {
		const built: string[] = [];
		const gate = Promise.withResolvers<void>();
		const { h, errors, set, reload } = await served({ built: [], gate: gate.promise }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await reload({ doc: docFacet({ built }) });
		// The old attempt drains its call; its successor waits for it.
		expect(doc.state.value.kind).toBe("live");
		const present = h.references(Doc);
		expect(present.value.length).toBe(1);
		await set("none");
		// The cut is the denial's flush, not the successor's later admission: no value, no presence, from here on.
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(() => doc.text.value).toThrow("no access");
		expect(present.value).toEqual([]);
		expect(told(await writing)).toMatchObject({ code: "forbidden", reason: "revoked" });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(built).toEqual(["a:write"]);
		// Nothing failed in the flush that cut it (a reference released there would have).
		expect(errors).toEqual([]);
		gate.resolve();
		await h.close(context);
	});

	it("a denial while its old attempt drains is shown by that attempt's own decision, whatever its successor's admission waits for", async () => {
		const gate = Promise.withResolvers<void>();
		const { h, set, reload } = await served({ built: [], gate: gate.promise }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		// The new admission also needs a type nobody serves: the successor parks on it and decides nothing.
		const waits: Admit<typeof Doc, TestPrincipal> = (params, principal, self) => {
			self.get(Missing, {});
			return admitBy()(params, principal, self);
		};
		await reload({ doc: docFacet({ built: [], admit: waits }) });
		await delivered();
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "waiting" } });
		expect(doc.text.value).toBe("t");
		await set("none");
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		expect(() => doc.text.value).toThrow("no access");
		expect(told(await writing)).toMatchObject({ code: "forbidden", reason: "revoked" });
		gate.resolve();
		await h.close(context);
	});

	it("another value while its old attempt drains seals that attempt: its call is rejected unavailable, its holders load", async () => {
		const built: string[] = [];
		const gate = Promise.withResolvers<void>();
		const { h, errors, set, reload } = await served({ built: [], gate: gate.promise }, { mode: "write" });
		const doc = await h.get(Doc, { id: "a" }, context);
		const writing = rejection(doc.write ? doc.write("x", context) : Promise.resolve());
		await reload({ doc: docFacet({ built }) });
		await set("read");
		expect([doc.state.value.kind, doc.text.value]).toEqual(["loading", "t"]);
		expect(told(await writing)).toMatchObject({ code: "unavailable" });
		gate.resolve();
		await delivered();
		expect([doc.state.value.kind, role(doc)]).toEqual(["live", "reader"]);
		expect(errors).toEqual([]);
		await h.close(context);
	});

	it("a decision change while the attempt opens a native abandons it: the native closes, the next attempt admits", async () => {
		const built: string[] = [];
		const natives: string[] = [];
		const opened = Promise.withResolvers<void>();
		const { h, set } = await served({ built, opened: opened.promise, natives }, { mode: "read" });
		const doc = h.hold(Doc, { id: "a" }, context);
		await delivered();
		expect(built).toEqual(["a:read"]);
		expect(doc.state.value.kind).toBe("loading");
		await set("none");
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		opened.resolve();
		await delivered();
		// Opened after its attempt was abandoned: closed at once, and nothing went live.
		expect(natives).toEqual(["open", "close"]);
		expect(doc.state.value).toMatchObject({ kind: "failed", cause: { kind: "denied" } });
		doc.release();
		await h.close(context);
	});
});

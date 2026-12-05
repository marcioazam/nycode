// `Attempt` and `ChordObject` are the only classes plugin-visible code can reach: everything else they keep is in a `#`
// field. An own property or a prototype member that is not listed here is an internal member that leaked.

import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { int, local, str } from "../../../src/contracts/index.ts";
import { Attempt } from "../../../src/host/object/attempt.ts";
import { ChordObject } from "../../../src/host/object/object.ts";
import { constant } from "../../../src/state/index.ts";
import { loaded } from "../../support/hosts.ts";
import { instancesOf } from "../../support/observation.ts";

const objects = instancesOf(ChordObject, "attempt");
const Thing = local("app.thing", { version: 1, params: { id: int() }, members: { label: str() } });

const ATTEMPT_MEMBERS = [
	"abandon",
	"activate",
	"activated",
	"activationSpan",
	"admitted",
	"at",
	"beginDrain",
	"cache",
	"call",
	"checked",
	"close",
	"closed",
	"contribute",
	"contributions",
	"count",
	"declaredTable",
	"declaresJob",
	"demand",
	"dependencyMoved",
	"derive",
	"detach",
	"document",
	"drainCalls",
	"draining",
	"dropVersion",
	"eventNode",
	"events",
	"follow",
	"get",
	"granted",
	"isParked",
	"job",
	"keyMapping",
	"keyedMember",
	"keyedMembers",
	"list",
	"live",
	"liveQuery",
	"member",
	"memberAt",
	"on",
	"onLive",
	"open",
	"opensNatives",
	"ordered",
	"pinKey",
	"queries",
	"query",
	"refusalAt",
	"registry",
	"releaseAdmission",
	"releaseReferences",
	"reloadStarted",
	"resolveCached",
	"resolveOrdered",
	"resolveQuery",
	"retryDependencies",
	"retryOn",
	"seal",
	"sealed",
	"served",
	"startedByReload",
	"stateMembers",
	"stopRoutines",
	"subscribeCommit",
	"table",
	"tx",
	"writable",
];

const OBJECT_MEMBERS = [
	"activating",
	"activationChain",
	"activationId",
	"activationSpan",
	"admitted",
	"admitting",
	"assertNoCycle",
	"attachable",
	"attempt",
	"binds",
	"blocksFirstPass",
	"call",
	"callAs",
	"checkJob",
	"checkedParams",
	"claimDocuments",
	"claimTable",
	"countRuns",
	"declaredTable",
	"dependencyMoved",
	"documentFailed",
	"end",
	"ended",
	"failLive",
	"firstOutcome",
	"followed",
	"generationOf",
	"granted",
	"grantedFor",
	"hold",
	"holders",
	"hydratedFor",
	"instance",
	"jobRecords",
	"keyedMapping",
	"keyedMember",
	"lastFailure",
	"listMemory",
	"liveMember",
	"memberDemand",
	"memberFollowed",
	"oldServes",
	"openOldAttempt",
	"owner",
	"parked",
	"pathTo",
	"pinKey",
	"queriesChanged",
	"readinessCause",
	"readmit",
	"reload",
	"reloadFate",
	"remove",
	"resolveCached",
	"resolveOrdered",
	"resolveQuery",
	"retry",
	"retryOn",
	"startSuccessor",
	"state",
	"stateFor",
	"stateMembers",
	"stop",
	"unbindSets",
	"unhold",
	"unparked",
	"waitEdges",
	"waitsFor",
];

const OBJECT_FIELDS = [
	"chain",
	"documents",
	"host",
	"identity",
	"key",
	"kind",
	"label",
	"params",
	"principal",
	"served",
];

const prototypeOf = (Class: { readonly prototype: object }) =>
	Object.getOwnPropertyNames(Class.prototype)
		.filter((name) => name !== "constructor")
		.sort();

describe("what an attempt and an object expose", () => {
	it("the prototypes have the public members and no more", () => {
		expect(prototypeOf(Attempt)).toEqual([...ATTEMPT_MEMBERS].sort());
		expect(prototypeOf(ChordObject)).toEqual([...OBJECT_MEMBERS].sort());
		expect(Object.getOwnPropertySymbols(Attempt.prototype)).toEqual([]);
		expect(Object.getOwnPropertySymbols(ChordObject.prototype)).toEqual([]);
	});

	it("an object has its public fields as own properties, and an attempt has none", async () => {
		const { host } = await loaded((h) => h.serve(Thing, () => ({ label: constant("x") })));
		await host.get(Thing, { id: 1 }, context);
		const object = objects.at(-1)!.deref()!;
		const attempt = object.instance!;
		expect(attempt).toBeInstanceOf(Attempt);
		expect(Reflect.ownKeys(object).sort()).toEqual(OBJECT_FIELDS);
		expect(Reflect.ownKeys(attempt)).toEqual([]);
		expect(Object.keys(attempt)).toEqual([]);
		await host.close(context);
	});
});

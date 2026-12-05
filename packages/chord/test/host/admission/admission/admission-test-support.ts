// Tests of admission with a typed value (slice 14 §2; test lists 14 and 20): a remote type's `admit` runs before its
// factory and hands it a value; the attempt parks on a denial and on its sources; each row of the watch table (an
// equal value, a loading source, another value, a denial, a failed source) with calls running; what a denial removes
// and what stays with application code; dependents of a denied object; presence, linger, `parked_long` and
// `ref.retry()`; declaration errors and the refusal of jobs; over a link (`failed { denied }`, replicas dropped, a
// joining reference, revocation); and reloads: of an admission's source (equal, changed, denied, parked, removed, a
// contract bumped with and without `accepts`), of the admitted type itself (rehearsal by fingerprint, an unrehearsed
// factory's error at its activation, a decision change while its old attempt drains or its successor opens a native).
//
// Contracts, facets and observers shared by the admission tests of this directory. Importing this module patches
// `ChordObject.prototype.attempt` to record `started`; vitest gives each test file its own module instance.

import { awaitWithContext, BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import {
	type Contract,
	evolve,
	int,
	local,
	map,
	method,
	nul,
	obj,
	oneOf,
	remote,
	str,
} from "../../../../src/contracts/index.ts";
import { currentVersion, type VersionData } from "../../../../src/contracts/internal.ts";
import { broken, type ChordError } from "../../../../src/data/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { Decision } from "../../../../src/host/admission/admission.ts";
import { ChordHost } from "../../../../src/host/host.ts";
import {
	type Admit,
	allow,
	createHost,
	defineFacet,
	deny,
	type Facet,
	type HostError,
	type Self,
} from "../../../../src/host/index.ts";
import { Attempt } from "../../../../src/host/object/attempt.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { defineJob } from "../../../../src/jobs/index.ts";
import { constant } from "../../../../src/state/index.ts";
import { Source } from "../../../../src/state/internal.ts";
import { defineTable } from "../../../../src/store/tables/table.ts";
import { Server, type TestPrincipal } from "../../../support/hosts.ts";
import { instancesOf } from "../../../support/observation.ts";

/** Every decision declared while the importing test file runs, weakly. */
export const decisions = instancesOf(Decision, "declare");

/** Every object that started an attempt while the importing test file runs, weakly (`failLive`). */
export const objects = instancesOf(ChordObject, "attempt");

/** Every attempt that activated while the importing test file runs, weakly. */
export const attempts = instancesOf(Attempt, "activate");

/** The label of every object whose first (or retried) attempt started while the importing test file runs. */
export const started: string[] = [];
const attempt = ChordObject.prototype.attempt;
ChordObject.prototype.attempt = function (this: ChordObject) {
	started.push(this.label);
	return attempt.call(this);
};

const Modes = defineDocument("modes", {
	schema: obj({ modes: map(str()) }),
	version: 1,
	initial: () => ({ modes: {} as Record<string, string> }),
});

/** Who may do what, by principal kind: the store the admissions read. `throw` makes its reader's derive throw. */
export const Access = local("test.access", {
	version: 1,
	params: {},
	members: { modes: map(str()), set: method(obj({ who: str(), mode: str() })) },
});

/** `Access` with one more member: version 1's consumers bind it only through `accepts`. */
export const AccessV2 = evolve(Access, (e) => e.addState("extra", str()));

/** A per-document source of the admission, with params: it ends with its last reference. */
export const Share = local("test.share", { version: 1, params: { id: str() }, members: { open: str() } });

/** A type nobody serves. */
export const Missing = local("test.missing", { version: 1, params: {}, members: { n: int() } });

const Mode = obj({ mode: oneOf("read", "write") });

/** The admitted type: everyone admitted reads its text; the admitted mode `write` grants `write`. */
export const Doc = remote("test.doc", {
	version: 1,
	params: { id: str() },
	hostAddress: () => Server(),
	admission: Mode,
	state: { text: str() },
	methods: { write: method(str(), str()) },
	ticks: { writer: { gives: ["write"] } },
});

/** How a document's reference was admitted: `writer` granted (it gives `write`), `reader` live without, else `undefined`. */
export function role(doc: {
	readonly granted: ReadonlySet<string>;
	readonly state: { readonly value: { readonly kind: string } };
}) {
	if (doc.granted.has("write")) return "writer";
	return doc.state.value.kind === "live" ? "reader" : undefined;
}

/** `Doc` with another admission schema (the same wire fingerprint): a reload does not rehearse across it. */
export const DocV2: Contract = evolve(Doc, (e) => e.admission(obj({ mode: oneOf("read", "write"), since: int() })));

/**
 * `Doc` whose tick `writer` gives one more method (the same tick names, the same admission schema): a value admitted
 * before expands to other members, so a reload does not rehearse across it (builder decision 5).
 */
export const DocGives = evolve(Doc, (e) =>
	e.addMethod("erase", nul(), nul()).changeTick("writer", { gives: ["write", "erase"] }),
);

/** A consumer of a document on the same host: a derive over its text. */
export const Panel = local("test.panel", { version: 1, params: { id: str() }, members: { shout: str() } });

const Text = defineDocument("text", { schema: obj({ text: str() }), version: 1, initial: () => ({ text: "t" }) });

export const Work = defineJob("test.work", { version: 1, args: obj({}), result: int() });

const Log = defineTable("log", { version: 1, columns: { line: str() }, key: ["line"] });

/** A persisted log on the host: `append` commits one row. */
export const Journal = local("test.journal", {
	version: 1,
	params: {},
	members: { append: method(str()), has: method(str(), int()) },
});

/** What a served `Access` does besides keeping the modes. */
type AccessCode = {
	/** A native that opens once this resolves: a reload's successor stays `loading` meanwhile. */
	readonly opened?: Promise<void>;
	/** Declares a type nobody serves: the attempt parks `failed { waiting }`. */
	readonly needsMissing?: boolean;
	/** Its native's open fails `broken` while the flag says so. */
	readonly broken?: { on: boolean };
	/** The factory's `self`, for `failLive`. */
	readonly selves?: Self<TestPrincipal>[];
};

/** A facet serving `Access` (as `contract`). */
export function accessFacet(
	code: AccessCode = {},
	contract: typeof Access | typeof AccessV2 = Access,
	accepts?: object,
) {
	return defineFacet<TestPrincipal>((facet) => {
		const serve = facet.serve as (...args: unknown[]) => void;
		serve(
			contract,
			(
				_: unknown,
				self: Self<TestPrincipal> & { state: (definition: typeof Modes) => ReturnType<typeof stateOf> },
			) => {
				code.selves?.push(self);
				const state = self.document(Modes);
				if (code.opened !== undefined || code.broken !== undefined) {
					self.open(
						async () => {
							if (code.broken?.on) throw broken(new Error("access is broken"));
							await code.opened;
						},
						() => {},
					);
				}
				if (code.needsMissing) self.get(Missing, {});
				return {
					modes: self.derive([state], ([s]) => s.modes),
					...(contract === AccessV2 ? { extra: constant("x") } : {}),
					set: async ({ who, mode }: { who: string; mode: string }, ctx: Parameters<typeof state.change>[1]) => {
						await state.change((draft) => {
							draft.modes[who] = mode;
						}, ctx);
						return null;
					},
				};
			},
			accepts === undefined ? {} : { accepts },
		);
	});
}

/** The type of `self.document(Modes)`, for the untyped serve above. */
declare function stateOf(): {
	change(fn: (draft: { modes: Record<string, string> }) => void, ctx: unknown): Promise<void>;
};

/** What a mode means to the admission. */
function decide(mode: string | undefined) {
	if (mode === "throw") throw new Error("the rule threw");
	if (mode === "read") return allow({ mode });
	return mode === "write" ? allow({ mode, granted: ["writer"] }) : deny("no access");
}

/** The admission of `Doc`: the caller's mode in `Access`; with `share`, its per-document source too. */
export function admitBy(share = false): Admit<typeof Doc, TestPrincipal> {
	return ({ id }, principal, self) => {
		const modes = self.get(Access, {}).modes;
		if (!share) return self.derive([modes], ([all]) => decide(all[principal.kind]));
		const open = self.get(Share, { id }).open;
		return self.derive([modes, open], ([all]) => decide(all[principal.kind]));
	};
}

/** What a served `Doc` does. */
export type DocCode = {
	/** Its factory's runs, `id:mode`. */
	readonly built: string[];
	/** What `write` waits for. */
	readonly gate?: Promise<void>;
	/** A native that opens once this resolves; its opens and closes are logged in `natives`. */
	readonly opened?: Promise<void>;
	readonly natives?: string[];
	/** What the native's close waits for. */
	readonly closing?: Promise<void>;
	readonly linger?: number;
	readonly admit?: Admit<typeof Doc, TestPrincipal>;
	/** A declaration only the factory makes (a job: refused; a throw). */
	readonly declare?: (self: Self<TestPrincipal>, mode: string) => void;
	/** What `write` does before it answers. */
	readonly write?: (text: string, self: Self<TestPrincipal>) => Promise<void>;
};

/** A facet serving `Doc` (as `contract`) and `Share`, `Panel` and `Journal`. */
export function docFacet(
	code: DocCode,
	contract: typeof Doc | typeof DocV2 | typeof DocGives = Doc,
	shares: string[] = [],
): Facet<TestPrincipal> {
	return defineFacet<TestPrincipal>((facet) => {
		const serve = facet.serve as (...args: unknown[]) => void;
		serve(
			contract,
			(
				{ id }: { id: string },
				_principal: TestPrincipal,
				admitted: { mode: "read" | "write" },
				self: Self<TestPrincipal>,
			) => {
				code.built.push(`${id}:${admitted.mode}`);
				code.declare?.(self, admitted.mode);
				const text = self.document(Text);
				if (code.opened !== undefined) {
					self.open(
						async () => {
							await code.opened;
							code.natives?.push("open");
						},
						async () => {
							await code.closing;
							code.natives?.push("close");
						},
					);
				}
				const shown = self.derive([text], ([t]) => t.text);
				const write = async (next: string, ctx: Parameters<typeof text.change>[1]) => {
					// As a handler waits: its caller's cancellation and its attempt's seal end the wait.
					await awaitWithContext(code.gate ?? Promise.resolve(), ctx);
					await code.write?.(next, self);
					await text.change((draft) => {
						draft.text = next;
					}, ctx);
					return `${admitted.mode}:${next}`;
				};
				return { text: shown, write };
			},
			{ admit: code.admit ?? admitBy(), linger: code.linger },
		);
		facet.serve(Share, ({ id }) => {
			shares.push(id);
			return { open: constant("yes") };
		});
		facet.serve(Panel, ({ id }, self) => {
			const doc = self.get(Doc, { id });
			return { shout: self.derive([doc.text], ([text]) => text.toUpperCase()) };
		});
	});
}

/** A facet serving `Journal` on the host's store. */
export const journalFacet = defineFacet<TestPrincipal>((facet) => {
	facet.serve(Journal, (_, self) => {
		const log = self.table(Log);
		return {
			append: async (line, ctx) => {
				await self.tx(async (tx) => tx.put(log, { line }), ctx);
				return null;
			},
			has: async (line, ctx) => ((await log.get({ line }, ctx)) === undefined ? 0 : 1),
		};
	});
});

/** A server with `Access` and `Doc` in two plugins, its errors, and `server`'s mode set to `mode`. */
export async function served(
	code: DocCode,
	options: { mode?: string; access?: AccessCode; readyTimeout?: number } = {},
) {
	const errors: HostError[] = [];
	const h = createHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		readyTimeout: options.readyTimeout,
		onError: (error) => errors.push(error),
	});
	const doc = docFacet(code);
	const plugins = { access: accessFacet(options.access), doc };
	const facets = () => [
		{ name: "@test/access", facet: plugins.access },
		{ name: "@test/doc", facet: plugins.doc },
	];
	await h.load(facets(), context);
	const access = await h.get(Access, {}, context);
	const set = (mode: string, who = "server") => access.set({ who, mode }, context);
	if (options.mode !== undefined) await set(options.mode);
	const reload = (next: Partial<typeof plugins>) => {
		Object.assign(plugins, next);
		return h.reload(facets(), context);
	};
	return { h, errors, set, reload };
}

/** `error`'s code, reason and message. */
export function told(error: unknown) {
	const { code, reason, message } = error as ChordError;
	return reason === undefined ? { code, message } : { code, reason, message };
}

/** The reported activation failures and long parks, by kind and message. */
export function reports(errors: readonly HostError[]): string[] {
	return errors.map((error) =>
		error.kind === "activation_failed" ? `${error.kind}: ${error.failure.error.message}` : error.kind,
	);
}

/** Denies with the message of key `<key>` for a mode `deny:<key>`, an invalid one for `bad`, else as `decide`. */
export const messageAdmit: Admit<typeof Doc, TestPrincipal> = (_params, principal, self) =>
	self.derive([self.get(Access, {}).modes], ([all]) => {
		const mode = all[principal.kind];
		if (mode === "bad") return deny("no access", { namespace: "docs", key: 7 } as never);
		if (mode?.startsWith("deny:")) {
			return deny("no access", { namespace: "docs", key: mode.slice(5), params: [principal.kind] });
		}
		return decide(mode);
	});

/** The message a reference's failure carries for the person, if any (`details.message`, slice 15 §2). */
export function messageOf(doc: { readonly state: { readonly value: unknown } }): unknown {
	const state = doc.state.value as { cause?: { error: ChordError } };
	return (state.cause?.error.details as { message?: unknown } | undefined)?.message;
}

let declared = 0;

/** A version of a contract with the ticks `ticks` (giving nothing), for a decision read on its own. */
export function versionOf(ticks: readonly string[]): VersionData {
	return versionWith(Object.fromEntries(ticks.map((tick) => [tick, {}])));
}

/** A version of a contract with the methods `add` and `clear` and the ticks `ticks` as declared. */
export function versionWith(ticks: object): VersionData {
	const declare = remote as (name: string, declaration: object) => Contract;
	const methods = { add: method(), clear: method() };
	return currentVersion(
		declare(`test.ticks${++declared}`, { version: 1, params: {}, hostAddress: () => Server(), methods, ticks }),
	);
}

/** A decision over a source whose value the test sets one read at a time. */
export function reading(): { readonly decision: Decision; readonly source: { next: unknown } } {
	const host = new ChordHost<TestPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		onError: () => {},
	});
	const source = new (class extends Source {
		next: unknown;
		get value(): never {
			return this.next as never;
		}
		deliver() {}
	})(host.batch);
	const caller = { principal: host.principal, incarnation: host.incarnation };
	const decision = new Decision({
		host,
		label: "doc",
		dependent: undefined,
		caller,
		version: versionOf(["a", "b"]),
		moved() {},
	});
	decision.declare(() => source, context);
	return { decision, source };
}

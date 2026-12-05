// Regression and property tests for EXT28 Devin provider hardening (U02-EXT28-008..011).
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import { validateApiHost } from "../../../src/extensions/devin/auth/host.ts";
import { clearClientIdentityCache } from "../../../src/extensions/devin/auth/identity.ts";
import { clearCachedUserJwt, getCachedUserJwt } from "../../../src/extensions/devin/auth/jwt.ts";
import { DEVIN_API_HOST, fetchWithRetry, isTransientNetworkError } from "../../../src/extensions/devin/auth/net.ts";
import { splitEffortSuffix } from "../../../src/extensions/devin/catalog/effort.ts";
import { enrichCatalog } from "../../../src/extensions/devin/catalog/enrich.ts";
import { type DevinCatalog, parseCost } from "../../../src/extensions/devin/catalog/models.ts";
import { catalogFromRpc, decodeModelConfigs } from "../../../src/extensions/devin/catalog/rpc.ts";
import { packThinkingSignature, unpackThinkingSignature } from "../../../src/extensions/devin/context/thinking.ts";
import { redactSecrets } from "../../../src/extensions/devin/errors/redact.ts";
import { SESSION_CACHE_LIMIT, streamChatEvents } from "../../../src/extensions/devin/transport/chat-call.ts";
import { encodeMessage, encodeString } from "../../../src/extensions/devin/wire/proto.ts";
import { parsePartialToolArguments } from "../../../src/extensions/devin/wire/tool-args.ts";
import {
	API_KEY,
	chatRequestFields,
	eosFrame,
	jwtResponse,
	jwtWithExp,
	rawFrame,
	rpcModelConfig,
	streamResponse,
	stubDevinFetch,
	tempDir,
	writeFakeDevin,
} from "./devin-fixtures.ts";

beforeEach(() => {
	vi.stubEnv("DEVIN_CLI", writeFakeDevin(tempDir()));
	vi.stubEnv("HOME", tempDir());
	vi.stubEnv(ENV_AGENT_DIR, tempDir());
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	clearCachedUserJwt();
	clearClientIdentityCache();
});

function float32Field(fieldNum: number, value: number): Buffer {
	const buf = Buffer.alloc(5);
	buf[0] = (fieldNum << 3) | 5;
	buf.writeFloatLE(value, 1);
	return buf;
}

describe("U02-EXT28-008: stream cleanup, abort responsiveness and bounded session cache", () => {
	it("cancels the response stream when idle timeout fires while reader.read() is pending", async () => {
		let cancelled = false;
		stubDevinFetch(
			() =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(new Uint8Array(rawFrame(0, encodeString(3, "chunk"))));
						},
						cancel() {
							cancelled = true;
						},
					}),
					{ status: 200 },
				),
		);

		const consume = async () => {
			for await (const _ of streamChatEvents({ apiKey: API_KEY, modelUid: "m", messages: [], idleTimeoutMs: 15 })) {
				// consume initial event, then wait for stall
			}
		};

		await expect(consume()).rejects.toThrow("stalled for 0s (timeout)");
		expect(cancelled).toBe(true);
	});

	it("aborts immediately during an in-flight body read and cancels the underlying stream", async () => {
		let cancelled = false;
		const controller = new AbortController();
		stubDevinFetch(
			() =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(streamController) {
							streamController.enqueue(new Uint8Array(rawFrame(0, encodeString(3, "first"))));
						},
						cancel() {
							cancelled = true;
						},
					}),
					{ status: 200 },
				),
		);

		const startedAt = Date.now();
		const consume = async () => {
			for await (const event of streamChatEvents({
				apiKey: API_KEY,
				modelUid: "m",
				messages: [],
				idleTimeoutMs: 60_000,
				signal: controller.signal,
			})) {
				if (event.kind === "text") {
					setTimeout(() => controller.abort(), 15);
				}
			}
		};

		await expect(consume()).rejects.toThrow("Aborted");
		expect(Date.now() - startedAt).toBeLessThan(1_000);
		expect(cancelled).toBe(true);
	});

	it("caps the in-memory session cache with LRU eviction", async () => {
		const calls = stubDevinFetch(() => streamResponse([rawFrame(0, encodeString(3, "ok")), eosFrame()]));
		const cascadeOf = async (apiKey: string): Promise<string> => {
			const before = calls.length;
			for await (const _ of streamChatEvents({ apiKey, modelUid: "m", messages: [] })) {
				// drain
			}
			const chatCall = calls.slice(before).find((c) => c.url.endsWith("GetChatMessage"));
			const value = chatRequestFields(chatCall).find((f) => f.num === 16)?.value;
			return Buffer.isBuffer(value) ? value.toString("utf8") : "";
		};

		const firstKey0 = await cascadeOf("devin-session-token$lru-key-0000");
		const firstKey1 = await cascadeOf("devin-session-token$lru-key-0001");
		expect(await cascadeOf("devin-session-token$lru-key-0001")).toBe(firstKey1);

		for (let i = 2; i <= SESSION_CACHE_LIMIT; i++) {
			await cascadeOf(`devin-session-token$lru-key-${String(i).padStart(4, "0")}`);
		}

		// key-0000 was least-recently-used and evicted; key-0001 was refreshed and stays cached.
		expect(await cascadeOf("devin-session-token$lru-key-0001")).toBe(firstKey1);
		expect(await cascadeOf("devin-session-token$lru-key-0000")).not.toBe(firstKey0);
	});
});

describe("U02-EXT28-009: fetchWithRetry abortable backoff sleep", () => {
	it("aborts immediately during retry backoff without waiting for the sleep timer", async () => {
		const controller = new AbortController();
		let attempts = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				attempts++;
				setTimeout(() => controller.abort(), 15);
				throw new TypeError("fetch failed");
			}),
		);

		const startedAt = Date.now();
		await expect(fetchWithRetry(DEVIN_API_HOST, {}, isTransientNetworkError, controller.signal)).rejects.toThrow(
			"Aborted",
		);
		expect(Date.now() - startedAt).toBeLessThan(250);
		expect(attempts).toBe(1);
	});
});

describe("U02-EXT28-010: clearCachedUserJwt tenant isolation and in-flight eviction", () => {
	it("evicts only the targeted key+host without wiping other tenants' cached or in-flight JWTs", async () => {
		const hostA = "https://server.codeium.com";
		const hostB = "https://team.devin.ai";
		const tokenB = jwtWithExp(Math.floor(Date.now() / 1000) + 3600);
		const tokenA1 = jwtWithExp(Math.floor(Date.now() / 1000) + 3601);
		const tokenA2 = jwtWithExp(Math.floor(Date.now() / 1000) + 3602);

		let resolveA1: (() => void) | undefined;
		let aCalls = 0;
		let bCalls = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn((input: unknown) => {
				const url = String(input);
				if (url.startsWith(hostB)) {
					bCalls++;
					return Promise.resolve(jwtResponse(tokenB));
				}
				const callIndex = ++aCalls;
				if (callIndex === 1) {
					return new Promise<Response>((resolve) => {
						resolveA1 = () => resolve(jwtResponse(tokenA1));
					});
				}
				return Promise.resolve(jwtResponse(tokenA2));
			}),
		);

		// Populate cache with tenant B first so cache.key !== target(A).
		expect(await getCachedUserJwt("key-b", hostB)).toBe(tokenB);
		expect(bCalls).toBe(1);

		// Start an in-flight mint for tenant A, then clear tenant A while cache holds tenant B.
		const pendingA1 = getCachedUserJwt("key-a", hostA);
		await vi.waitFor(() => expect(aCalls).toBe(1));
		clearCachedUserJwt("key-a", hostA);

		// Tenant B remains cached; a new caller for tenant A starts a fresh mint instead of joining stale A1.
		expect(await getCachedUserJwt("key-b", hostB)).toBe(tokenB);
		expect(bCalls).toBe(1);
		expect(await getCachedUserJwt("key-a", hostA)).toBe(tokenA2);
		expect(aCalls).toBe(2);

		resolveA1?.();
		expect(await pendingA1).toBe(tokenA1);
		// Resolved stale A1 must not overwrite tokenA2 in cache.
		expect(await getCachedUserJwt("key-a", hostA)).toBe(tokenA2);
	});
});

describe("U02-EXT28-011: partial tool args, thinking signature delimiter, and RPC price validation", () => {
	it("parsePartialToolArguments returns {} for arrays and scalar JSON values", () => {
		for (const input of ["[1, 2]", "[1", '"hello"', "42", "true", "false", "null"]) {
			expect(parsePartialToolArguments(input)).toEqual({});
		}
	});

	it("ignores missing, negative and non-finite RPC prices in decodeModelConfigs and enrichCatalog", () => {
		const missingPrice = encodeMessage(
			1,
			Buffer.concat([
				encodeString(1, "Missing Price"),
				encodeString(22, "missing-price-high"),
				encodeMessage(32, encodeString(1, "Input")),
				encodeMessage(32, Buffer.concat([encodeString(1, "Output"), float32Field(2, 10)])),
			]),
		);
		const nonFinitePrice = encodeMessage(
			1,
			Buffer.concat([
				encodeString(1, "Bad Float"),
				encodeString(22, "bad-float-high"),
				encodeMessage(32, Buffer.concat([encodeString(1, "Input"), float32Field(2, Number.NaN)])),
				encodeMessage(32, Buffer.concat([encodeString(1, "Output"), float32Field(2, Number.POSITIVE_INFINITY)])),
			]),
		);
		const negativePrice = rpcModelConfig({ uid: "neg-high", inputPrice: -1, outputPrice: 5 });

		const decoded = decodeModelConfigs(Buffer.concat([missingPrice, nonFinitePrice, negativePrice]));
		expect(decoded[0]?.inputPrice).toBeUndefined();
		expect(decoded[0]?.outputPrice).toBe(10);
		expect(decoded[1]?.inputPrice).toBeUndefined();
		expect(decoded[1]?.outputPrice).toBeUndefined();
		expect(decoded[2]?.inputPrice).toBeUndefined();
		expect(decoded[2]?.outputPrice).toBe(5);

		const fromRpc = catalogFromRpc(decoded);
		for (const family of fromRpc.families) {
			for (const variant of family.variants) {
				expect(variant.cost_summary).toBeUndefined();
			}
		}

		const cli: DevinCatalog = {
			families: [
				{
					family_label: "Bad",
					family_uid: "bad",
					slug: "bad",
					variants: [{ model_uid: "bad-high", label: "Bad" }],
				},
			],
		};
		const enriched = enrichCatalog(cli, [
			{
				uid: "bad-high",
				label: "Bad",
				disabled: false,
				supportsImages: true,
				inputPrice: Number.POSITIVE_INFINITY,
				outputPrice: -3,
			},
		]);
		expect(enriched.families[0]?.variants[0]?.cost_summary).toBeUndefined();
	});

	it("property: packThinkingSignature and unpackThinkingSignature round-trip signatures containing U+001F", () => {
		const sigTypeArb = fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !s.includes("\u001f"));
		fc.assert(
			fc.property(
				fc.string({ minLength: 1, maxLength: 80 }),
				fc.option(sigTypeArb, { nil: undefined }),
				(signature, explicitType) => {
					const packed = packThinkingSignature(signature, explicitType);
					const unpacked = unpackThinkingSignature(packed);
					expect(unpacked.signature).toBe(signature);
					const expectedType = explicitType ?? (signature.startsWith("sealed.") ? "sealed" : "non-sealed");
					expect(unpacked.signatureType).toBe(expectedType);
				},
			),
			{ numRuns: 200 },
		);

		const withSeparator = "partA\u001fpartB";
		expect(unpackThinkingSignature(packThinkingSignature(withSeparator))).toEqual({
			signature: withSeparator,
			signatureType: "non-sealed",
		});
	});

	it("property: parsePartialToolArguments always returns a plain object and round-trips valid objects", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 120 }), (raw) => {
				const parsed = parsePartialToolArguments(raw);
				expect(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)).toBe(true);
			}),
			{ numRuns: 200 },
		);
		fc.assert(
			fc.property(
				fc.dictionary(fc.string({ maxLength: 12 }), fc.oneof(fc.string(), fc.integer(), fc.boolean())),
				(obj) => {
					expect(parsePartialToolArguments(JSON.stringify(obj))).toEqual(obj);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("property: splitEffortSuffix, validateApiHost, redactSecrets and parseCost preserve invariants", () => {
		const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
		const nonEffortSeg = fc
			.stringMatching(/^[a-z0-9]{1,8}$/)
			.filter((seg) => !(efforts as readonly string[]).includes(seg));

		fc.assert(
			fc.property(
				fc.array(nonEffortSeg, { minLength: 1, maxLength: 4 }),
				fc.constantFrom(...efforts),
				(segs, effort) => {
					const baseUid = segs.join("-");
					expect(splitEffortSuffix(`${baseUid}-${effort}`)).toEqual({ baseUid, effort });
					expect(splitEffortSuffix(effort)).toEqual({ baseUid: effort });
				},
			),
			{ numRuns: 100 },
		);

		fc.assert(
			fc.property(fc.string({ maxLength: 100 }), (candidate) => {
				const validated = validateApiHost(candidate);
				if (validated !== null) {
					const parsed = new URL(validated);
					expect(parsed.protocol).toBe("https:");
					expect(parsed.port).toBe("");
					expect(parsed.username).toBe("");
					expect(parsed.pathname).toBe("/");
				}
			}),
			{ numRuns: 100 },
		);

		fc.assert(
			fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{8,24}$/), (secretBody) => {
				const raw = `err devin-session-token$${secretBody} and wspkce$${secretBody} and eyJ${secretBody}.payload`;
				const redacted = redactSecrets(raw);
				expect(redacted).not.toContain(secretBody);
			}),
			{ numRuns: 100 },
		);

		fc.assert(
			fc.property(fc.nat({ max: 500 }), fc.nat({ max: 500 }), (inp, out) => {
				const cost = parseCost(`$${inp} / 1M Input · $${out} / 1M Output`);
				expect(cost.input).toBe(inp);
				expect(cost.output).toBe(out);
				expect(Number.isFinite(cost.cacheRead)).toBe(true);
				expect(Number.isFinite(cost.cacheWrite)).toBe(true);
			}),
			{ numRuns: 100 },
		);
	});
});

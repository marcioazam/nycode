import { describe, expect, it } from "vitest";
import {
	appendAssistantMessageDiagnostic,
	createAssistantMessageDiagnostic,
	extractDiagnosticError,
	formatThrownValue,
} from "../../../src/utils/errors/diagnostics.ts";

describe("extractDiagnosticError", () => {
	it("keeps the name, message, stack and string or numeric code of an Error", () => {
		const error = Object.assign(new TypeError("bad input"), { code: "E_BAD" });
		expect(extractDiagnosticError(error)).toEqual({
			name: "TypeError",
			message: "bad input",
			stack: error.stack,
			code: "E_BAD",
		});
		expect(extractDiagnosticError(Object.assign(new Error("x"), { code: 42 })).code).toBe(42);
	});

	// Diagnostics are stored on messages and serialized: an absent field must stay absent, not become `undefined`.
	it("omits fields the error does not have", () => {
		const error = new Error("no extras");
		error.name = "";
		delete error.stack;
		const info = extractDiagnosticError(Object.assign(error, { code: { nested: true } }));
		expect(Object.keys(info)).toEqual(["message"]);
		expect(info.message).toBe("no extras");
	});

	it("falls back to the name when the message is empty", () => {
		expect(extractDiagnosticError(new RangeError("")).message).toBe("RangeError");
	});

	it("describes a thrown non-Error value", () => {
		expect(extractDiagnosticError("plain")).toEqual({ name: "ThrownValue", message: "plain" });
		expect(formatThrownValue(7)).toBe("7");
		expect(formatThrownValue(new Error(""))).toBe("Error");
	});
});

describe("assistant message diagnostics", () => {
	it("creates a diagnostic without a details property unless details are given", () => {
		const bare = createAssistantMessageDiagnostic("stream", new Error("boom"));
		expect("details" in bare).toBe(false);
		expect(bare.type).toBe("stream");
		expect(JSON.parse(JSON.stringify(bare)).error.message).toBe("boom");
		const detailed = createAssistantMessageDiagnostic("stream", "x", { attempt: 2 });
		expect(detailed.details).toEqual({ attempt: 2 });
	});

	it("appends to a message's diagnostics list, creating it on first use", () => {
		const message: { diagnostics?: ReturnType<typeof createAssistantMessageDiagnostic>[] } = {};
		appendAssistantMessageDiagnostic(message, createAssistantMessageDiagnostic("a", "1"));
		appendAssistantMessageDiagnostic(message, createAssistantMessageDiagnostic("b", "2"));
		expect(message.diagnostics?.map((diagnostic) => diagnostic.type)).toEqual(["a", "b"]);
	});
});

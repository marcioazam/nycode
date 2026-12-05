import { InteractiveMode } from "../../../../../../src/modes/interactive/interactive-mode.ts";

/**
 * An InteractiveMode method, to call with a stand-in `this`: the tests drive one method at a time on a partial host.
 * Reflect.get reads the prototype without the private members the class type hides.
 */
export function interactiveModeMethod<Result = unknown>(name: string): (...args: unknown[]) => Result {
	const method = Reflect.get(InteractiveMode.prototype, name);
	if (typeof method !== "function") throw new Error(`InteractiveMode has no method ${name}`);
	return method;
}

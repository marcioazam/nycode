/**
 * Single owner of the `NYCODE_GUARD_FAIL_OPEN` read (H-052): set to `1` by whoever launches Nycode,
 * it lets calls through when the permission engine or a `tool_call` handler itself fails. Default fails closed.
 */
export function guardFailOpen(): boolean {
	return process.env.NYCODE_GUARD_FAIL_OPEN === "1";
}

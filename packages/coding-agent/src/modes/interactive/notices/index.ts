// pt-BR notices of the interactive mode (K17): one function per hook point; each returns the new value when the
// notices extension is on and undefined (or false) when off, so the upstream code runs unchanged.

import type { Component } from "@nycode/tui";
import { theme } from "../theme/instance/theme-instance.ts";
import { noticesActive as active, setNoticesActive as setActive } from "./base.ts";
import * as boxes from "./boxes.ts";
import { retryLine as retryLineText } from "./causes.ts";
import { compactionLine as drawCompactionLine } from "./compaction.ts";
import * as errors from "./errors.ts";
import * as reload from "./reload.ts";

type Container = Parameters<typeof errors.assistantError>[0];

/** Off switch of the notices: NYCODE_AVISOS=0. */
export const noticesActive = active;
export const setNoticesActive = setActive;

/** auto_retry_start: true when handled (the red error is hidden and the sequence remembered). */
export function retryStart(ev: errors.RetryEvent): boolean {
	if (!active()) return false;
	errors.retryStart(ev);
	return true;
}
/** auto_retry_end without success: true when the notices drew the final lines. */
export function retryEnd(host: object, ev: errors.RetryEndEvent): boolean {
	if (!active()) return false;
	errors.retryEnd(host, ev, theme);
	return true;
}
/** Waiting line of the retry indicator, or undefined when off. */
export function retryLine(
	error: string | undefined,
	attempt: number,
	max: number,
	seconds: number,
	key: string,
): string | undefined {
	return active() ? retryLineText(error, attempt, max, seconds, key) : undefined;
}
/** Assistant error block; true when drawn. */
export function assistantError(container: Container, msg: string, pad: number): boolean {
	if (!active()) return false;
	errors.assistantError(container, theme, msg, pad);
	return true;
}
/** Interrupted-by-you strip; true when drawn. */
export function interrupted(container: Container, msg: string | undefined, pad: number): boolean {
	if (!active()) return false;
	errors.interrupted(container, theme, msg, pad);
	return true;
}
export function untrustedProject(host: object): Component | undefined {
	return active() ? boxes.untrustedProject(host, theme) : undefined;
}
/** /reload confirmation; true when drawn. */
export function reloaded(host: object, savedImplicitTrust: boolean): boolean {
	if (!active()) return false;
	reload.reloaded(host, theme, savedImplicitTrust);
	return true;
}
export function reloading(host: object): Component | undefined {
	return active() ? reload.reloading(host, theme) : undefined;
}
/** Neutral box for informational extension notices; true when handled. */
export function neutralBox(host: object, message: string, type?: "info" | "warning" | "error"): boolean {
	return active() && boxes.neutralBox(host, theme, message, type);
}
/** Session already compacted; true when drawn. */
export function compactedSession(host: object, count: number): boolean {
	if (!active()) return false;
	boxes.compactedSession(host, theme, count);
	return true;
}
/** Compaction bar line; replaces the content built by the upstream when on. */
export function compactionLine(content: Parameters<typeof drawCompactionLine>[0], comp: object): void {
	if (active()) drawCompactionLine(content, comp);
}
/** Message without the `Error:`/`Warning:` prefix (the color already says it); undefined when off. */
export const withoutPrefix = (message: string): string | undefined => (active() ? message : undefined);
/** True when the "/bug sends a report" hint must not appear (the notices carry their own cause line). */
export const hidesBugHint = (): boolean => active();
/** Theme color of the retry text: warning with the notices, muted upstream. */
export const retryColor = (): "warning" | "muted" => (active() ? "warning" : "muted");
/** Indicator options of the retry line: no spinner frames with the notices, the default spinner upstream. */
export const retryIndicatorOptions = (): { frames: string[] } | undefined => (active() ? { frames: [""] } : undefined);

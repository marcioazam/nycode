import type { ImageContent } from "@nycode/ai";
import type {
	InputEvent,
	InputEventResult,
	InputSource,
	ResourcesDiscoverEvent,
	ResourcesDiscoverResult,
} from "../../types.ts";
import { type DispatchHost, snapshotEventHandlers, toExtensionError } from "./handlers.ts";

interface DiscoveredPath {
	path: string;
	extensionPath: string;
}

/** Resource paths extensions contributed to `resources_discover`, each with the extension that added it. */
export interface DiscoveredResourcePaths {
	skillPaths: DiscoveredPath[];
	promptPaths: DiscoveredPath[];
	themePaths: DiscoveredPath[];
}

export async function emitResourcesDiscover(
	host: DispatchHost,
	cwd: string,
	reason: ResourcesDiscoverEvent["reason"],
): Promise<DiscoveredResourcePaths> {
	const ctx = host.createContext();
	const skillPaths: DiscoveredPath[] = [];
	const promptPaths: DiscoveredPath[] = [];
	const themePaths: DiscoveredPath[] = [];

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "resources_discover")) {
		for (const handler of handlers) {
			try {
				const event: ResourcesDiscoverEvent = { type: "resources_discover", cwd, reason };
				const result = (await handler(event, ctx)) as ResourcesDiscoverResult | undefined;

				if (result?.skillPaths?.length) {
					skillPaths.push(...result.skillPaths.map((path) => ({ path, extensionPath: ext.path })));
				}
				if (result?.promptPaths?.length) {
					promptPaths.push(...result.promptPaths.map((path) => ({ path, extensionPath: ext.path })));
				}
				if (result?.themePaths?.length) {
					themePaths.push(...result.themePaths.map((path) => ({ path, extensionPath: ext.path })));
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "resources_discover", err));
			}
		}
	}

	return { skillPaths, promptPaths, themePaths };
}

/** Emit input event. Transforms chain, "handled" short-circuits. */
export async function emitInput(
	host: DispatchHost,
	text: string,
	images: ImageContent[] | undefined,
	source: InputSource,
	streamingBehavior?: "steer" | "followUp",
): Promise<InputEventResult> {
	const ctx = host.createContext();
	let currentText = text;
	let currentImages = images;

	for (const { ext, handlers } of snapshotEventHandlers(host.extensions, "input")) {
		for (const handler of handlers) {
			try {
				const event: InputEvent = {
					type: "input",
					text: currentText,
					...(currentImages === undefined ? {} : { images: currentImages }),
					source,
					...(streamingBehavior === undefined ? {} : { streamingBehavior }),
				};
				const result = (await handler(event, ctx)) as InputEventResult | undefined;
				if (result?.action === "handled") return result;
				if (result?.action === "transform") {
					currentText = result.text;
					currentImages = result.images ?? currentImages;
				}
			} catch (err) {
				host.emitError(toExtensionError(ext.path, "input", err));
			}
		}
	}
	return currentText !== text || currentImages !== images
		? { action: "transform", text: currentText, ...(currentImages === undefined ? {} : { images: currentImages }) }
		: { action: "continue" };
}

import type { Provider } from "@nycode/ai";
import type { ModelRegistry } from "../../models/model-registry.ts";
import type { VirtualModelDefinition } from "../../models/virtual-models.ts";
import type { ExtensionError, ExtensionRuntime, ProviderConfig } from "../types.ts";
import { toExtensionError } from "./dispatch/handlers.ts";

/** Host overrides for provider registration; each one falls back to `modelRegistry` when absent. */
export interface ProviderActions {
	registerProvider?: (name: string, config: ProviderConfig) => void;
	registerNativeProvider?: (provider: Provider) => void;
	unregisterProvider?: (name: string) => void;
	registerVirtualModel?: (definition: VirtualModelDefinition) => void;
	unregisterVirtualModel?: (provider: string, id: string) => void;
}

/**
 * Flush the provider and virtual-model registrations queued while extensions loaded, reporting each failure through
 * `report`, then make later registrations take effect immediately (no /reload).
 */
export function bindProviderRegistrations(
	runtime: ExtensionRuntime,
	modelRegistry: ModelRegistry,
	providerActions: ProviderActions | undefined,
	report: (error: ExtensionError) => void,
): void {
	const registerProvider = (name: string, config: ProviderConfig) => {
		if (providerActions?.registerProvider) providerActions.registerProvider(name, config);
		else modelRegistry.registerProvider(name, config);
	};
	const registerNativeProvider = (provider: Provider) => {
		if (providerActions?.registerNativeProvider) providerActions.registerNativeProvider(provider);
		else modelRegistry.registerProvider(provider);
	};
	const registerVirtualModel = (definition: VirtualModelDefinition) => {
		if (providerActions?.registerVirtualModel) providerActions.registerVirtualModel(definition);
		else modelRegistry.registerVirtualModel(definition);
	};

	for (const { name, config, extensionPath } of runtime.pendingProviderRegistrations) {
		try {
			registerProvider(name, config);
		} catch (err) {
			report(toExtensionError(extensionPath, "register_provider", err));
		}
	}
	runtime.pendingProviderRegistrations = [];
	for (const { provider, extensionPath } of runtime.pendingNativeProviderRegistrations) {
		try {
			registerNativeProvider(provider);
		} catch (err) {
			report(toExtensionError(extensionPath, "register_provider", err));
		}
	}
	runtime.pendingNativeProviderRegistrations = [];
	for (const { definition, extensionPath } of runtime.pendingVirtualModelRegistrations) {
		try {
			registerVirtualModel(definition);
		} catch (err) {
			report(toExtensionError(extensionPath, "register_virtual_model", err));
		}
	}
	runtime.pendingVirtualModelRegistrations = [];

	runtime.registerProvider = registerProvider;
	runtime.registerNativeProvider = registerNativeProvider;
	runtime.unregisterProvider = (name) => {
		if (providerActions?.unregisterProvider) providerActions.unregisterProvider(name);
		else modelRegistry.unregisterProvider(name);
	};
	runtime.registerVirtualModel = registerVirtualModel;
	runtime.unregisterVirtualModel = (provider, id) => {
		if (providerActions?.unregisterVirtualModel) providerActions.unregisterVirtualModel(provider, id);
		else modelRegistry.unregisterVirtualModel(provider, id);
	};
}

import type { Api, Model } from "@nycode/ai";
import { createVirtualModel, type VirtualModelDefinition } from "../virtual-models.ts";

export interface RegisteredVirtualModel {
	model: Model<Api>;
	route: VirtualModelDefinition["route"];
}

/** The virtual models registered with the runtime, by provider id and then model id. */
export class VirtualModelRegistry {
	readonly #byProvider = new Map<string, Map<string, RegisteredVirtualModel>>();

	providerIds(): string[] {
		return [...this.#byProvider.keys()];
	}

	/** The catalog entries of the virtual models listed under `providerId`. */
	models(providerId: string): Model<Api>[] {
		return [...(this.#byProvider.get(providerId)?.values() ?? [])].map((entry) => entry.model);
	}

	get(providerId: string, id: string): RegisteredVirtualModel | undefined {
		return this.#byProvider.get(providerId)?.get(id);
	}

	/** Register or replace the virtual model of `definition`. */
	set(definition: VirtualModelDefinition): void {
		const models = this.#byProvider.get(definition.provider) ?? new Map<string, RegisteredVirtualModel>();
		models.set(definition.id, {
			model: createVirtualModel(definition),
			route: (request) => definition.route(request),
		});
		this.#byProvider.set(definition.provider, models);
	}

	/** Whether a virtual model was registered and is now removed. */
	delete(providerId: string, id: string): boolean {
		const models = this.#byProvider.get(providerId);
		if (!models?.delete(id)) return false;
		if (models.size === 0) this.#byProvider.delete(providerId);
		return true;
	}
}

/** Ponte para o controlador semântico do plan mode do Nycode (patch permission-control); valida o formato em tempo de execução. */
export const PLAN_CONTROLLER_SLOT = Symbol.for("nycode.plan-controller");
export const PLAN_MODE_CHANNEL = "nycode:plan-mode";

export interface PlanControl {
	active(): boolean;
	/** true quando, ao final, o plan mode está no estado pedido. */
	set(enabled: boolean): boolean;
}

export function getPlanControl(): PlanControl | undefined {
	const slot: unknown = Reflect.get(globalThis, PLAN_CONTROLLER_SLOT);
	if (!slot || typeof slot !== "object") return undefined;
	const active: unknown = Reflect.get(slot, "active");
	const set: unknown = Reflect.get(slot, "set");
	if (typeof active !== "function" || typeof set !== "function") return undefined;
	return {
		active: () => {
			const v: unknown = Reflect.apply(active, slot, []);
			if (typeof v !== "boolean") throw new Error("plan controller: active() não devolveu boolean");
			return v;
		},
		set: (enabled) => Reflect.apply(set, slot, [enabled]) === true,
	};
}

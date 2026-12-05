// A type served on a host, as an object keeps it: its contract, factory, provider and admission, by kind.

import type { Contract, ParamsOf } from "../../../contracts/index.ts";
import type { ContractShape } from "../../../contracts/internal.ts";
import type { Principal } from "../../../data/index.ts";
import type { Provider } from "../../../data/internal.ts";
import type { AdmitSelf, AdmittedValue } from "../../admission/admission.ts";
import type { Self } from "../attempt/self.ts";

/** A `local` contract, as a served type has it. */
export type LocalContract = Contract<ContractShape & { readonly kind: "local" }>;

/** A `remote` contract, as a served type has it. */
export type RemoteContract = Contract<ContractShape & { readonly kind: "remote" }>;

/**
 * A type served on a host, by kind: its contract, factory (a remote one gets the object's principal) and argument
 * checks. Factories are plugin code: what they return is checked at activation.
 */
export type Served =
	| (ServedType<LocalContract> & {
			readonly kind: "local";
			readonly factory: (params: ParamsOf<Contract>, self: Self) => unknown;
			/** A type with empty params: its object lives as long as the host (Q-A). */
			readonly hostLifetime: boolean;
	  })
	| (ServedType<RemoteContract> & {
			readonly kind: "remote";
			/** Its factory: an admitted type's is handed the admitted value before `self` (slice 14 §2.1). */
			readonly factory: (
				params: ParamsOf<Contract>,
				principal: Principal,
				...rest: [self: Self] | [admitted: AdmittedValue, self: Self]
			) => unknown;
			/** Its admission, when its contract declares one. */
			readonly admission: ServedAdmission | undefined;
	  });

/**
 * A served type's admission: `admit`, plugin code run first in every attempt (what it returns is checked there), and
 * the fingerprint of its contract's admission schema, which a reload's staging compares.
 */
export type ServedAdmission = {
	readonly admit: (params: ParamsOf<Contract>, principal: Principal, self: AdmitSelf) => unknown;
	readonly fingerprint: string;
};

type ServedType<C extends Contract> = {
	/** The plugin whose facet served it: its objects contribute to registries by it. */
	readonly plugin: string;
	readonly contract: C;
	readonly provider: Provider<Contract>;
	/** How long a live object stays live after its last reference, in milliseconds (`serve`'s `linger`, 0 by default). */
	readonly linger: number;
	/** Whether its calls start method spans (`serve`'s `untraced`: not). */
	readonly traced: boolean;
};

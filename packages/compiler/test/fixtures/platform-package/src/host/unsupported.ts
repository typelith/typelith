import type * as Contract from "../contract.js";

export function label(): string { return "unsupported"; }
label satisfies typeof Contract.label;

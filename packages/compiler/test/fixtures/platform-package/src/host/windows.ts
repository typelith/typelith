import type * as Contract from "../contract.js";
import { name } from "../gen/windows.gen.js";

export function label(): string { return name; }
label satisfies typeof Contract.label;

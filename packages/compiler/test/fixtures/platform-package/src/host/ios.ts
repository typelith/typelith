import type * as Contract from "../contract.js";
import { title } from "../gen/ios.gen.js";

export function label(): string { return title(); }
label satisfies typeof Contract.label;

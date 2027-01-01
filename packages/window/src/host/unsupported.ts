import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
export function currentWindow(): never { return unsupported(); }

currentWindow satisfies typeof Contract.currentWindow;

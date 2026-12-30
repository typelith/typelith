import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
export function currentWindow(): never { return unsupported(); }
export async function openWindow(): Promise<never> { return unsupported(); }
export function asDesktopWindow(): never { return unsupported(); }

currentWindow satisfies typeof Contract.currentWindow;
openWindow satisfies typeof Contract.openWindow;
asDesktopWindow satisfies typeof Contract.asDesktopWindow;

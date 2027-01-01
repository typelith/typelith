import type * as Contract from "../../contract-web.d.ts";
import { unsupported } from "@lapisui/capability-types";

export const openWindow: typeof Contract.openWindow = async () => unsupported();

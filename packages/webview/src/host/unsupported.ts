import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/core-types";

export const createWebView: typeof Contract.createWebView = async () => { throw new PlatformError("UNSUPPORTED_OS"); };

import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { WebViewOptions, WebViewHandle, WebMessage, WebViewBinding } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const createWebView: typeof Contract.createWebView = host.createWebView;

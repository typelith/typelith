import type { Bytes, Lease } from "@lapisui/capability-types";

// Native projects have no DOM constructors. Keep the browser element type when present.
type WebElement = typeof globalThis extends { HTMLIFrameElement: { prototype: infer E } } ? E : never;

export interface WebViewBinding {
  readonly surfaceId: string;
  readonly webViewId: string;
  readonly navigationGeneration: number;
  readonly mainFrameOnly: true;
  readonly canonicalOrigin: string;
}
export interface WebMessage extends WebViewBinding {
  data: Bytes;
  reply(data: Uint8Array): Promise<void>;
}
/** `sandbox`: the iframe's sandbox attribute, e.g. "allow-scripts allow-same-origin" to keep a page of another site from navigating the
 * application away. Without it there is no sandbox. */
export type WebViewOptions = { url: string; surfaceId: string; sandbox?: string } & (
  | { allowedOrigins?: never; onMessage?: never }
  | { allowedOrigins: readonly string[]; onMessage(message: WebMessage): void }
);
/** `slot: "web"` is the iframe, for the page to mount; no native platform has a web view yet (createWebView). Only explicitly allowed main
 * frames receive a per-load MessagePort via postMessage({ type: "lapis", binding }). Send { binding, data: Uint8Array } on that port.
 * Navigation retires every outstanding reply. */
export interface WebViewHandle extends Lease {
  readonly view: { slot: "PlatformViewSlot"; id: string; generation: number }
    | { slot: "web"; element: WebElement };
  navigate(url: string): Promise<void>;
}
/** Web only. The native platforms reject with NOT_IMPLEMENTED: a web view cannot take a place in the layout there yet. */
export declare function createWebView(options: WebViewOptions): Promise<WebViewHandle>;

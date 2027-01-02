export interface BrowserOptions {
  toolbarColor?: string;
  fallback?: "none" | "external";
}
export interface AuthSessionOptions {
  state: string;
  redirect: { kind: "fixed"; uri: string } | { kind: "loopback"; path: string };
  authorizationUrl: (resolvedRedirectUri: string) => string | URL;
  ephemeral?: "off" | "prefer" | "require";
  signal?: AbortSignal;
}
export declare function open(url: string, opts?: BrowserOptions): Promise<"in-app" | "external">;
/** Android: UNSUPPORTED_OPTION while another session waits for the same redirect uri; its signal ends it. */
export declare function signIn(opts: AuthSessionOptions): Promise<string | null>;

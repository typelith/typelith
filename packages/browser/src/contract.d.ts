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
export type AuthSessionResult = { status: "success"; url: string } | { status: "cancelled" };

export declare function openInApp(url: string, opts?: BrowserOptions): Promise<"in-app" | "external">;
/** Android: UNSUPPORTED_OPTION while another session waits for the same redirect uri; its signal ends it. */
export declare function openAuthSession(opts: AuthSessionOptions): Promise<AuthSessionResult>;

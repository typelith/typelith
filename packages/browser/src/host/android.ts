// Android: @lapisui/browser over the real JNI bridge (@typelith/bindgen-android). The bindings (../gen/android.gen.ts) are
// `lith bindgen android` of bindgen/android/gen.sh (android.jar API 29 + LapisIntents + LapisHost, no AndroidX).
//   openInApp        http(s) only. Custom Tabs provider when present, else system browser when fallback: "external".
//   openAuthSession  Custom Tabs (if present) or system browser + custom-scheme redirect via LapisIntents (the packager declares only the
//                    schemes of the app, so an https app link is not delivered) OR loopback 127.0.0.1:0 redirect via lith:http; validates OAuth state; cancels on AbortSignal or resume.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { serve } from "lith:http";
import { Bundle, Intent, LapisHost, LapisIntents, Uri, type Context } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { colorOf, validateState } from "./android-map.js";

const CUSTOM_TABS_ACTION = "android.support.customtabs.action.CustomTabsService";
const EXTRA_SESSION = "android.support.customtabs.extra.SESSION";
const EXTRA_TOOLBAR_COLOR = "android.support.customtabs.extra.TOOLBAR_COLOR";
const FLAG_ACTIVITY_NEW_TASK = 0x10000000;
const ACTION_VIEW = "android.intent.action.VIEW";
const RESUME_CANCEL_GRACE_MS = 400;

function hasCustomTabs(app: Context): boolean {
  const pm = app.getPackageManager();
  if (pm === undefined) return false;
  const probe = Intent.initStringUri(CUSTOM_TABS_ACTION, undefined);
  try {
    const providers = pm.queryIntentServices(probe, 0);
    for (const p of providers) void p?.close();
    return providers.length > 0;
  } finally {
    void probe.close();
    void pm.close();
  }
}

function launchBrowser(app: Context, href: string, customTabs: boolean, toolbar: number | undefined): void {
  const uri = Uri.parse(href);
  if (uri === undefined) throw new PlatformError("INTERNAL");
  const intent = Intent.initStringUri(ACTION_VIEW, uri);
  try {
    intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
    if (customTabs) {
      const extras = Bundle.init();
      try {
        extras.putBinder(EXTRA_SESSION, undefined);
        intent.putExtrasBundle(extras);
      } finally {
        void extras.close();
      }
      if (toolbar !== undefined) intent.putExtraStringInt(EXTRA_TOOLBAR_COLOR, toolbar);
    }
    app.startActivity(intent);
  } finally {
    void intent.close();
    void uri.close();
  }
}

export const openInApp: typeof Contract.openInApp = async (url, opts) => {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) throw new PlatformError("UNSUPPORTED_OPTION", "only http(s) URLs open in a browser");
  const toolbar = opts?.toolbarColor === undefined ? undefined : colorOf(opts.toolbarColor);
  const app = applicationContext();
  const customTabs = hasCustomTabs(app);
  if (!customTabs && opts?.fallback !== "external") throw new PlatformError("UNSUPPORTED_OS", "no Custom Tabs provider; pass fallback: \"external\" to open the system browser");
  launchBrowser(app, parsed.href, customTabs, toolbar);
  return customTabs ? "in-app" : "external";
};

function checkAuthUrl(raw: string | URL): string {
  const href = raw instanceof URL ? raw.href : raw;
  const parsed = URL.canParse(href) ? new URL(href) : undefined;
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    throw new PlatformError("UNSUPPORTED_OPTION", "authorizationUrl must return an http(s) URL");
  }
  return parsed.href;
}

export const openAuthSession: typeof Contract.openAuthSession = async opts => {
  if (opts.signal?.aborted) return { status: "cancelled" };
  if (!opts.state) throw new PlatformError("UNSUPPORTED_OPTION", "state is required");
  const app = applicationContext();
  const customTabs = hasCustomTabs(app);
  if (opts.ephemeral === "require") {
    throw new PlatformError("UNSUPPORTED_OPTION", "ephemeral auth sessions are not supported by the installed browser provider");
  }

  if (opts.redirect.kind === "loopback") {
    const path = opts.redirect.path.startsWith("/") ? opts.redirect.path : `/${opts.redirect.path}`;
    let settled = false;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    let resumeToken = 0;
    let resolveResult: ((r: Contract.AuthSessionResult) => void) | undefined;
    const resultPromise = new Promise<Contract.AuthSessionResult>(res => {
      resolveResult = res;
    });
    const server = await serve({ host: "127.0.0.1", port: 0 }, req => {
      const reqUrl = new URL(req.url);
      if (reqUrl.pathname !== path) return new Response("Not Found", { status: 404 });
      // any program on the device can reach the port: only the right state ends the wait
      if (!validateState(req.url, opts.state)) return new Response("state mismatch", { status: 400 });
      if (!settled) {
        settled = true;
        if (resumeTimer !== undefined) clearTimeout(resumeTimer);
        resolveResult?.({ status: "success", url: req.url });
      }
      return new Response("<!doctype html><html><body>Authentication complete. You may close this tab.</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
    const finishCancel = (): void => {
      if (settled) return;
      settled = true;
      if (resumeTimer !== undefined) clearTimeout(resumeTimer);
      resolveResult?.({ status: "cancelled" });
    };
    const onAbort = (): void => finishCancel();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (opts.signal?.aborted) return { status: "cancelled" }; // while the server started
      const resolvedRedirectUri = `http://127.0.0.1:${server.port}${path}`;
      const authUrl = checkAuthUrl(opts.authorizationUrl(resolvedRedirectUri));
      resumeToken = LapisHost.addResumeListener(() => {
        if (settled) return;
        if (resumeTimer !== undefined) clearTimeout(resumeTimer);
        resumeTimer = setTimeout(finishCancel, RESUME_CANCEL_GRACE_MS);
      });
      launchBrowser(app, authUrl, customTabs, undefined);
      return await resultPromise;
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
      if (resumeToken !== 0) LapisHost.removeResumeListener(resumeToken);
      if (resumeTimer !== undefined) clearTimeout(resumeTimer);
      await server.close({ force: true });
    }
  }

  const expectedRedirect = opts.redirect.uri;
  if (!URL.canParse(expectedRedirect)) throw new PlatformError("UNSUPPORTED_OPTION", "invalid redirect uri");
  const authUrl = checkAuthUrl(opts.authorizationUrl(expectedRedirect));
  return new Promise<Contract.AuthSessionResult>((resolve, reject) => {
    let settled = false;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    let intentToken = 0;
    let resumeToken = 0;
    const cleanup = (): void => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (intentToken !== 0) { LapisIntents.removeListener(intentToken); intentToken = 0; }
      if (resumeToken !== 0) { LapisHost.removeResumeListener(resumeToken); resumeToken = 0; }
      if (resumeTimer !== undefined) { clearTimeout(resumeTimer); resumeTimer = undefined; }
    };
    const finish = (result: Contract.AuthSessionResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = (): void => finish({ status: "cancelled" });
    intentToken = LapisIntents.addRedirectListener(expectedRedirect, opts.state, (_id, intent) => {
      if (intent === undefined) return;
      try {
        if (settled) return;
        const url = intent.getDataString();
        if (url === undefined) return;
        if (!validateState(url, opts.state)) fail(new PlatformError("SYSTEM_POLICY", "OAuth state mismatch"));
        else finish({ status: "success", url });
      } finally {
        void intent.close();
      }
    });
    if (intentToken === 0) {
      fail(new PlatformError("UNSUPPORTED_OPTION", "another sign-in is waiting for this redirect"));
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    resumeToken = LapisHost.addResumeListener(() => {
      if (settled) return;
      if (resumeTimer !== undefined) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => finish({ status: "cancelled" }), RESUME_CANCEL_GRACE_MS);
    });
    try {
      launchBrowser(app, authUrl, customTabs, undefined);
    } catch (e) {
      fail(e);
    }
  });
};

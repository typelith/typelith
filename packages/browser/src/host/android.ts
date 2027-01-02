// Android: @lapisui/browser over `jni` of `lith:ffi` (android.jar API 29 + LapisIntents + LapisHost, no AndroidX).
//   open    http(s) only. Custom Tabs provider when present, else system browser when fallback: "external".
//   signIn  Custom Tabs (if present) or system browser + custom-scheme redirect via LapisIntents (the packager declares only the
//                    schemes of the app, so an https app link is not delivered) OR loopback 127.0.0.1:0 redirect via lith:http; validates OAuth state; cancels on AbortSignal or resume.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { serve } from "lith:http";
import { application } from "@typelith/bindgen-android/context";
import { javaCall, javaCallAsync } from "@typelith/bindgen-android/errors";
import {
  Bundle,
  Context,
  Intent,
  LapisHost,
  LapisHost_ResumeListener,
  LapisIntents,
  LapisIntents_Listener,
  Uri,
} from "../gen/android.gen.js";
import { colorOf, validateState } from "./android-map.js";

const CUSTOM_TABS_ACTION = "android.support.customtabs.action.CustomTabsService";
const EXTRA_SESSION = "android.support.customtabs.extra.SESSION";
const EXTRA_TOOLBAR_COLOR = "android.support.customtabs.extra.TOOLBAR_COLOR";
const RESUME_CANCEL_GRACE_MS = 400;

const app = (): Context => new Context(application());

function hasCustomTabs(): boolean {
  using pm = app().getPackageManager();
  if (pm === null) return false;
  using probe = Intent.create(CUSTOM_TABS_ACTION);
  using providers = pm.queryIntentServices(probe, 0);
  return providers !== null && providers.size() > 0;
}

function launchBrowser(href: string, customTabs: boolean, toolbar: number | undefined): void {
  using uri = Uri.parse(href);
  if (uri === null) throw new PlatformError("INTERNAL");
  using intent = Intent.createStringUri(Intent.ACTION_VIEW, uri);
  using _f = intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
  if (customTabs) {
    using extras = Bundle.create();
    extras.putBinder(EXTRA_SESSION, null);
    using _e = intent.putExtras(extras);
    if (toolbar !== undefined) { using _c = intent.putExtra(EXTRA_TOOLBAR_COLOR, toolbar); }
  }
  app().startActivity(intent);
}

export const open: typeof Contract.open = async (url, opts) => {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    throw new PlatformError("UNSUPPORTED_OPTION", "only http(s) URLs open in a browser");
  }
  const toolbar = opts?.toolbarColor === undefined ? undefined : colorOf(opts.toolbarColor);
  return javaCall(() => {
    const customTabs = hasCustomTabs();
    if (!customTabs && opts?.fallback !== "external") {
      throw new PlatformError("UNSUPPORTED_OS", "no Custom Tabs provider; pass fallback: \"external\" to open the system browser");
    }
    launchBrowser(parsed.href, customTabs, toolbar);
    return customTabs ? "in-app" : "external";
  });
};

function checkAuthUrl(raw: string | URL): string {
  const href = raw instanceof URL ? raw.href : raw;
  const parsed = URL.canParse(href) ? new URL(href) : undefined;
  if (parsed === undefined || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    throw new PlatformError("UNSUPPORTED_OPTION", "authorizationUrl must return an http(s) URL");
  }
  return parsed.href;
}

/** Runs a browser sign-in flow with shared AbortSignal and Activity-resume cancellation grace handling. */
async function runSignIn(
  signal: AbortSignal | undefined,
  customTabs: boolean,
  start: (finish: (url: string | null) => void, fail: (err: unknown) => void) => Promise<{ authUrl: string | null; cleanup: () => Promise<void> | void }>,
): Promise<string | null> {
  const done = Promise.withResolvers<string | null>();
  let settled = false;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let resumeToken = 0;
  let resumeListener: ReturnType<typeof LapisHost_ResumeListener.implement> | undefined;
  let cleanup: (() => Promise<void> | void) | undefined;
  const finish = (url: string | null): void => {
    if (settled) return;
    settled = true;
    clearTimeout(resumeTimer);
    done.resolve(url);
  };
  const fail = (err: unknown): void => {
    if (settled) return;
    settled = true;
    clearTimeout(resumeTimer);
    done.reject(err);
  };
  const onAbort = (): void => finish(null);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await javaCallAsync(async () => {
      const started = await start(finish, fail);
      cleanup = started.cleanup;
      if (started.authUrl === null || signal?.aborted) return null;
      // onResumed runs on Android's UI thread: timeout: 0 ensures Activity.onResume never stalls.
      resumeListener = LapisHost_ResumeListener.implement({
        onResumed() {
          if (settled) return;
          clearTimeout(resumeTimer);
          resumeTimer = setTimeout(() => finish(null), RESUME_CANCEL_GRACE_MS);
        },
      }, 0).ref();
      resumeToken = LapisHost.addResumeListener(resumeListener);
      launchBrowser(started.authUrl, customTabs, undefined);
      return await done.promise;
    });
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (resumeToken !== 0) LapisHost.removeResumeListener(resumeToken);
    resumeListener?.close();
    clearTimeout(resumeTimer);
    await cleanup?.();
  }
}

export const signIn: typeof Contract.signIn = async opts => {
  if (opts.signal?.aborted) return null;
  if (!opts.state) throw new PlatformError("UNSUPPORTED_OPTION", "state is required");
  if (opts.ephemeral === "require") {
    throw new PlatformError("UNSUPPORTED_OPTION", "ephemeral auth sessions are not supported by the installed browser provider");
  }
  const customTabs = javaCall(hasCustomTabs);

  if (opts.redirect.kind === "loopback") {
    const path = opts.redirect.path.startsWith("/") ? opts.redirect.path : `/${opts.redirect.path}`;
    return runSignIn(opts.signal, customTabs, async finish => {
      const server = await serve({ host: "127.0.0.1", port: 0 }, req => {
        const reqUrl = new URL(req.url);
        if (reqUrl.pathname !== path) return new Response("Not Found", { status: 404 });
        // any program on the device can reach the port: only the right state ends the wait
        if (!validateState(req.url, opts.state)) return new Response("state mismatch", { status: 400 });
        finish(req.url);
        return new Response("<!doctype html><html><body>Authentication complete. You may close this tab.</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      });
      const cleanup = () => server.close({ force: true });
      if (opts.signal?.aborted) return { authUrl: null, cleanup }; // while the server started
      try {
        return { authUrl: checkAuthUrl(opts.authorizationUrl(`http://127.0.0.1:${server.port}${path}`)), cleanup };
      } catch (e) {
        await cleanup();
        throw e;
      }
    });
  }

  const expectedRedirect = opts.redirect.uri;
  if (!URL.canParse(expectedRedirect)) throw new PlatformError("UNSUPPORTED_OPTION", "invalid redirect uri");
  const authUrl = checkAuthUrl(opts.authorizationUrl(expectedRedirect));
  return runSignIn(opts.signal, customTabs, async (finish, fail) => {
    // onIntent runs on Android's UI thread: timeout: 0 ensures Activity.onNewIntent never stalls.
    const intentListener = LapisIntents_Listener.implement({
      onIntent(_id, intent) {
        if (intent === null) return;
        using _i = intent;
        const url = intent.getDataString();
        if (url === null) return;
        if (!validateState(url, opts.state)) fail(new PlatformError("SYSTEM_POLICY", "OAuth state mismatch"));
        else finish(url);
      },
    }, 0).ref();
    const intentToken = LapisIntents.addRedirectListener(expectedRedirect, opts.state, intentListener);
    if (intentToken === 0) {
      intentListener.close();
      throw new PlatformError("UNSUPPORTED_OPTION", "another sign-in is waiting for this redirect");
    }
    return {
      authUrl,
      cleanup() { LapisIntents.removeListener(intentToken); intentListener.close(); },
    };
  });
};

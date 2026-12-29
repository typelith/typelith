import "../../host-node/src/ts-loader.mjs";
import { registerHooks } from "node:module";

// Stub the two native boundaries while exercising the actual host's control flow.
export async function androidHost(url, definitions) {
  const fixture = "data:text/javascript," + encodeURIComponent(definitions) + "#" + encodeURIComponent(url.href);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === url.href && (specifier.includes("/gen/") || specifier.endsWith("/android-bridge.js")))
      return { url: fixture, shortCircuit: true };
    return next(specifier, context);
  } });
  try { return { host: await import(url), fixture: await import(fixture) }; }
  finally { hook.deregister(); }
}

export function cursorHost(url, failure) {
  return androidHost(url, `
    export const calls = [];
    const cursor = {
      moveToFirst() { if (${failure === "read"}) throw Error("read"); return true; },
      getColumnIndex: () => 0, isNull: () => false, getLong: () => 1n, getString: () => "Jo",
      close_() { calls.push("close"); if (${failure === "close"}) throw Error("close"); },
      async close() { calls.push("release"); }
    };
    const resource = { async close() {}, getLastPathSegment: () => "file", getClipData() {}, getData: () => resource,
      addCategory() {}, setType() {}, addFlags() {}, getType() {}, query: () => cursor, insert: () => resource };
    export const applicationContext = () => ({ checkSelfPermission: () => 0, getContentResolver: () => resource });
    export const fullApplicationContext = applicationContext, Uri = { parse: () => resource };
    export const TimeZone = { getDefault() {} }, ContentUris = { parseId: () => 2n };
    export const ContentValues = { init: () => ({ async close() {}, putStringLong() {}, putStringString() {} }) };
    export const Intent = { initString: () => resource, initStringUri: () => resource };
    export const LapisHost = { launchIntentForResult(i, cb) { cb(-1, resource); return true; } };
    export const Build_VERSION = {}, DocumentsContract = {}, LapisDocument = {};
  `);
}

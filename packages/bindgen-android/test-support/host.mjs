import "../../host-node/src/ts-loader.mjs";
import "./jni-shim.mjs";
import { registerHooks } from "node:module";

// Stub the native boundaries while exercising the actual host's control flow.
export async function androidHost(url, definitions) {
  const fixture = "data:text/javascript," + encodeURIComponent(definitions) + "#" + encodeURIComponent(url.href);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === url.href && (specifier.includes("/gen/") || specifier.endsWith("/android-bridge.js") || specifier === "@typelith/bindgen-android/context"))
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
      close() { calls.push("release"); },
      [Symbol.dispose]() { this.close(); },
    };
    const resource = {
      close() {}, [Symbol.dispose]() {},
      getLastPathSegment: () => "file", getClipData: () => null, getData: () => resource,
      addCategory: () => resource, setType: () => resource, addFlags: () => resource,
      putExtra: () => resource, putExtraStringStringArray: () => resource, putExtraStringBoolean: () => resource, putExtraStringInt: () => resource,
      getType: () => null, query: () => cursor, insert: () => resource,
    };
    export class Context {
      getContentResolver() { return resource; }
    }
    export const application = () => ({});
    export const hasPermission = () => true, permissionAsked = () => false, requestPermissions = async () => {};
    export const launchActivityForResult = async () => ({ resultCode: -1, data: resource });
    export const Uri = { parse: () => resource };
    export const TimeZone = { getDefault: () => null }, ContentUris = { parseId: () => 2n };
    export const ContentValues = {
      create: () => ({ close() {}, [Symbol.dispose]() {}, put() {}, putStringLong() {} }),
    };
    export const Intent = Object.assign(
      class Intent {
        constructor(x) { Object.assign(this, x); }
        static create() { return resource; }
      },
      {
        ACTION_OPEN_DOCUMENT: "OPEN", ACTION_OPEN_DOCUMENT_TREE: "TREE", ACTION_CREATE_DOCUMENT: "CREATE", ACTION_PICK: "PICK",
        CATEGORY_OPENABLE: "OPENABLE", EXTRA_ALLOW_MULTIPLE: "MULT", EXTRA_MIME_TYPES: "MIME", EXTRA_TITLE: "TITLE",
        FLAG_GRANT_READ_URI_PERMISSION: 1, FLAG_GRANT_WRITE_URI_PERMISSION: 2,
      },
    );
    export const Build_VERSION = { SDK_INT: 35 }, DocumentsContract = {}, LapisDocument = {}, LapisDocument_Callback = {};
  `);
}

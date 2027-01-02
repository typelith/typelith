// Node test shim for `dbus` of `lith:ffi` (the value types `DBusError`, `Variant`, `variant` used by Linux hosts).
// Kept out of packages/host-node/src/lith/ffi.mjs so corpus reference hashes for `lith:ffi` stay untouched.
import { registerHooks } from "node:module";

class DBusError extends Error {
  constructor(name, message) {
    super(message);
    this.name = name;
  }
}

class Variant {
  constructor(signature, value) {
    this.signature = signature;
    this.value = value;
  }
  get(signature) {
    if (signature !== this.signature) throw new TypeError(`The variant is "${this.signature}", not "${signature}"`);
    return this.value;
  }
}

export const dbus = {
  DBusError,
  Variant,
  variant(signature, value) { return new Variant(signature, value); },
  system() { throw new Error("lith:ffi dbus.system is unavailable under Node"); },
  session() { throw new Error("lith:ffi dbus.session is unavailable under Node"); },
  connect() { throw new Error("lith:ffi dbus.connect is unavailable under Node"); },
};

const GUARD = Symbol.for("lith.test.dbus-shim");
const SELF_URL = import.meta.url;

if (!globalThis[GUARD]) {
  globalThis[GUARD] = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "lith:ffi") return next(specifier, context);
      const base = next(specifier, context).url; // the shim of `jni` may be there already
      return {
        url: "data:text/javascript," + encodeURIComponent(
          `export * from ${JSON.stringify(base)}; export { dbus } from ${JSON.stringify(SELF_URL)};`,
        ),
        shortCircuit: true,
      };
    },
  });
}

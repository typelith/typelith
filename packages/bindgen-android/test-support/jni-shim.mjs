// Node test shim for `jni` of `lith:ffi` (used by Android unit tests under Node).
// Kept out of packages/host-node/src/lith/ffi.mjs so corpus reference hashes for `lith:ffi` stay untouched.
import { registerHooks } from "node:module";

export class JavaException extends Error {
  constructor(name, message = "", javaStack = "", object = undefined, cause = undefined) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = name;
    this.javaStack = javaStack;
    this.object = object;
  }
}

export class JavaObject {
  constructor(object) {
    if (object instanceof JavaObject) {
      this._inner = object._inner ?? object;
    } else {
      this._inner = object;
    }
    this.closed = false;
  }
  as(type) {
    if (typeof this._inner?.as === "function") return this._inner.as(type);
    return this._inner;
  }
  toString() { return String(this._inner); }
  close() {
    this.closed = true;
    if (typeof this._inner?.close === "function") this._inner.close();
  }
  [Symbol.dispose]() { this.close(); }
}

const current = () => globalThis.__lithJniShim;

export const jni = {
  JavaException,
  JavaObject,
  running() {
    return current()?.running ? current().running() : false;
  },
  box(type, value) {
    if (current()?.box) return current().box(type, value);
    let closed = false;
    return {
      type,
      value,
      get closed() { return closed; },
      as() { return value; },
      close() { closed = true; },
      [Symbol.dispose]() { closed = true; },
    };
  },
  find(className) {
    return {
      name: className,
      toObject() {
        if (current()?.classObject) return current().classObject(className);
        return { className };
      },
      method(name, def) {
        return (obj, ...args) => {
          const fn = current()?.method?.(className, name, def);
          if (fn) return fn(obj, ...args);
          throw new Error(`lith:ffi jni mock missing ${className}.${name}`);
        };
      },
      staticMethod(name, def) {
        return (...args) => {
          const fn = current()?.staticMethod?.(className, name, def);
          if (fn) return fn(...args);
          throw new Error(`lith:ffi jni mock missing ${className}.${name}`);
        };
      },
      constructorMethod(def) {
        return (...args) => {
          const fn = current()?.constructorMethod?.(className, def);
          if (fn) return fn(...args);
          throw new Error(`lith:ffi jni mock missing new ${className}`);
        };
      },
      field(name, type) {
        return {
          get(obj) { return current()?.fieldGet?.(className, name, type)(obj); },
          set(obj, v) { current()?.fieldSet?.(className, name, type)(obj, v); },
        };
      },
      staticField(name, type) {
        return {
          get() { return current()?.staticFieldGet?.(className, name, type)(); },
          set(v) { current()?.staticFieldSet?.(className, name, type)(v); },
        };
      },
      implement(methods) {
        if (current()?.implement) return current().implement(className, methods);
        let closed = false, reffed = false;
        return {
          className,
          methods,
          get closed() { return closed; },
          get reffed() { return reffed; },
          ref() { reffed = true; return this; },
          unref() { reffed = false; return this; },
          close() { closed = true; reffed = false; },
          [Symbol.dispose]() { this.close(); },
        };
      },
      extend(def) {
        if (current()?.extend) return current().extend(className, def);
        let closed = false, reffed = false;
        return {
          className,
          def,
          create(...args) {
            return { className, def, args, close() {}, [Symbol.dispose]() {} };
          },
          get closed() { return closed; },
          get reffed() { return reffed; },
          ref() { reffed = true; return this; },
          unref() { reffed = false; return this; },
          close() { closed = true; reffed = false; },
          [Symbol.dispose]() { this.close(); },
        };
      },
    };
  },
};

const GUARD = Symbol.for("lith.test.jni-shim");
const SELF_URL = import.meta.url;

if (!globalThis[GUARD]) {
  globalThis[GUARD] = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "lith:ffi") return next(specifier, context);
      const base = next(specifier, context).url;
      return {
        url: "data:text/javascript," + encodeURIComponent(
          `export * from ${JSON.stringify(base)}; export { jni } from ${JSON.stringify(SELF_URL)};`,
        ),
        shortCircuit: true,
      };
    },
  });
}

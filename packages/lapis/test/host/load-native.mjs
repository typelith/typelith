import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';

// A host of windows asks for what nothing caught (host/app.ts).
registerHooks({
  resolve: (specifier, context, next) => specifier !== 'lith:process' ? next(specifier, context)
    : { url: new URL('../../../host-node/src/lith/process.mjs', import.meta.url).href, shortCircuit: true },
});

export async function loadNative() {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const native = { 'lith:native:lapis': './native-double.mjs', '#values-backend': '../../dist/host/native/values-native.js' }[specifier];
      return native === undefined ? next(specifier, context) : { url: new URL(native, import.meta.url).href, shortCircuit: true };
    },
  });
  // Lith supplies this constructor globally. Node exports it from async_hooks.
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'AsyncLocalStorage');
  try {
    globalThis.AsyncLocalStorage = AsyncLocalStorage;
    const native = await import("../../dist/host/native/native.js");
    await import("../../dist/host/native/adapter.js");
    return native;
  } finally {
    hooks.deregister();
    if (previous) Object.defineProperty(globalThis, 'AsyncLocalStorage', previous);
    else delete globalThis.AsyncLocalStorage;
  }
}

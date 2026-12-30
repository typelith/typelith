import { PlatformError } from "@typelith/bindgen-runtime/transport";
import { Jni, JniListener, type JniCallback } from "lith:native:jni";
import { AndroidTransport } from "./transport.js";

export { AndroidTransport, errorReply, type JniEvent, type JniDispatcher } from "./transport.js";

const shared = new AndroidTransport({
  load: (table) => { Jni.load(table); },
  call: (method, request) => Jni.call(method, request),
  callAsync: (method, request, main) => Jni.callAsync(method, request, main),
  batch: (program, main) => Jni.batch(program, main),
  release: (handle) => { Jni.release(handle); },
  listen: (deliver) => {
    const l = JniListener.open((c: JniCallback): void => { deliver({ id: BigInt(c.id), args: new Uint8Array(c.args), dropped: c.dropped }); });
    return { close: () => { l.close(); } };
  },
}, []);

export function androidTransport(...tables: readonly string[]): AndroidTransport {
  shared.addTables(tables);
  return shared;
}

/** Install each module's table once. */
export function createAndroidBinding(table: string, install: (transport: AndroidTransport) => void): () => void {
  let installed = false;
  return () => {
    if (!installed) {
      install(androidTransport(table));
      installed = true;
    }
  };
}

/** The application's Context: one handle, for as long as the process runs (each handle is a JNI global reference, of which there are 51200). Not to be closed. */
export function androidApplication<C>(ensure: () => void, application: () => C | undefined): () => C {
  let app: C | undefined;
  return () => {
    if (app !== undefined) return app;
    ensure();
    app = application();
    if (app === undefined) throw new PlatformError("UNSUPPORTED_OS", "no Android application Context (the program was not started by lith.lapis.LapisApplication)");
    return app;
  };
}

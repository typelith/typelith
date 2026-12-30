import { Swift, SwiftListener, type SwiftCallback } from "lith:native:swift";
import { SwiftTransport } from "./transport.js";

export { SwiftTransport, frame, unframe, type SwiftDispatcher } from "./transport.js";

const shared = new SwiftTransport({
  load: (module) => { Swift.load(module); },
  tag: () => Swift.tag(),
  call: (method, request) => Swift.call(method, request),
  callAsync: (method, request, main) => Swift.callAsync(method, request, main),
  batch: (program, main) => Swift.batch(program, main),
  release: (handle, main) => { Swift.release(handle, main); },
  listen: (deliver) => {
    const l = SwiftListener.open((c: SwiftCallback): void => { deliver({ id: BigInt(c.id), args: new Uint8Array(c.args), dropped: c.dropped }); });
    return { close: () => { l.close(); } };
  },
}, []);

/** The transport of the modules named (each has its `.gen.swift` in the program), for their `installTransport`. */
export function swiftTransport(...modules: readonly string[]): SwiftTransport {
  shared.addTables(modules);
  return shared;
}

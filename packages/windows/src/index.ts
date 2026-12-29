import { WinRt, WinRtListener, type WinRtCallback } from "lith:native:winrt";
import { WinRtTransport, type WinRtTable } from "./transport.js";

export { WinRtTransport, errorReply, tableText, type WinRtEvent, type WinRtDispatcher, type WinRtTable } from "./transport.js";

const shared = new WinRtTransport({
  load: (table) => { WinRt.load(table); },
  call: (method, request) => WinRt.call(method, request),
  callAsync: (method, request, main) => WinRt.callAsync(method, request, main),
  batch: (program, main) => WinRt.batch(program, main),
  release: (handle, main) => { WinRt.release(handle, main); },
  listen: (deliver) => {
    const l = WinRtListener.open((c: WinRtCallback): void => { deliver({ id: BigInt(c.id), args: new Uint8Array(c.args), dropped: c.dropped }); });
    return { close: () => { l.close(); } };
  },
}, []);

export function winrtTransport(...tables: readonly WinRtTable[]): WinRtTransport {
  shared.addTables(tables);
  return shared;
}

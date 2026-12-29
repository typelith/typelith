import { decodePacket, encodePacket } from "../../host/cdp.ts";
import type { CdpRequest } from "../../host/cdp.ts";
import type { Handler, Peer } from "./gateway.ts";

/** JSON-RPC error codes of the inspector gateway (-32099..-32005 reserved). */
export const RPC_ERROR = {
  PARSE: -32700, INVALID_REQUEST: -32600, UNKNOWN_METHOD: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603,
  SERVER: -32000, REFUSED: -32001, UNAVAILABLE: -32002, STATE: -32003, THREW: -32004,
} as const;

/** The codes a target may answer with; anything else reaches the client as INTERNAL with the original in `data`. */
export const TARGET_ERRORS: readonly number[] = [RPC_ERROR.PARSE, RPC_ERROR.INVALID_REQUEST, RPC_ERROR.UNKNOWN_METHOD, RPC_ERROR.INVALID_PARAMS,
  RPC_ERROR.INTERNAL, RPC_ERROR.REFUSED, RPC_ERROR.UNAVAILABLE, RPC_ERROR.STATE, RPC_ERROR.THREW];

export interface InspectorSession {
  message(request: CdpRequest): void;
  closed(): void;
}
export interface InspectorPeer {
  send(packet: object, encoded?: string): void;
  close(): void;
}

// Adapt JSON-RPC ids (including strings and null) to private CDP tickets.
// Each batch collects its own asynchronous replies. Notifications never reply.
export function rpcClient(socket: Peer, attach: (peer: InspectorPeer) => InspectorSession): Handler {
  let next = 0;
  const pending = new Map<number, (packet: object) => void>();
  const cdp = attach({
    close: () => socket.close(),
    send: packet => {
      const res = packet as { id?: number; result?: unknown; error?: unknown; method?: string; params?: unknown };
      if (res.method !== undefined) {
        socket.send(encodePacket({ jsonrpc: "2.0", ...res }));
      } else if (res.id !== undefined) {
        const complete = pending.get(res.id);
        pending.delete(res.id);
        complete?.(res);
      }
    },
  });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: null, error: { code, message } });
  return {
    closed: () => { pending.clear(); cdp.closed(); },
    message: text => {
      let body: unknown;
      try { body = decodePacket(text); }
      catch { socket.send(encodePacket(error(RPC_ERROR.PARSE, "Parse error"))); return; }
      const batch = Array.isArray(body);
      const requests: unknown[] = Array.isArray(body) ? body : [body];
      if (!requests.length) { socket.send(encodePacket(error(RPC_ERROR.INVALID_REQUEST, "Invalid Request"))); return; }
      const replies: string[] = [];
      let remaining = requests.length;
      const done = (reply?: object): void => {
        if (reply) {
          try { replies.push(encodePacket(reply)); }
          catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            replies.push(encodePacket({ ...error(RPC_ERROR.INTERNAL, message), id: (reply as { id: unknown }).id }));
          }
        }
        remaining--;
        if (!remaining && replies.length) socket.send(batch ? "[" + replies.join(",") + "]" : replies[0]!);
      };
      for (const value of requests) {
        const req = value as { jsonrpc?: string; method?: string; id?: unknown; params?: unknown };
        if (!req || req.jsonrpc !== "2.0" || typeof req.method !== "string" ||
            (req.id != null && typeof req.id !== "string" && typeof req.id !== "number")) {
          done(error(RPC_ERROR.INVALID_REQUEST, "Invalid Request"));
          continue;
        }
        const id = req.id;
        if (req.params === null || (req.params !== undefined && typeof req.params !== "object")) {
          done(id === undefined ? undefined : { ...error(RPC_ERROR.INVALID_PARAMS, "Invalid params"), id });
          continue;
        }
        const ticket = ++next;
        if (id === undefined) done();
        else pending.set(ticket, packet => done({ ...packet, jsonrpc: "2.0", id }));
        const request = { ...req, id: ticket } as CdpRequest;
        if (request.sessionId !== undefined && typeof request.sessionId !== "string") {
          pending.delete(ticket);
          if (id !== undefined) done({ ...error(RPC_ERROR.INVALID_REQUEST, "Invalid Request"), id });
        } else cdp.message(request);
      }
    },
  };
}

import { hexDecoder, hexEncoder } from "@typelith/std/src/text/hex.ts";
import { events, lines } from "@typelith/std/src/lith/framing.ts";

export class HexEncoderStream extends TransformStream<Uint8Array, string> {
  constructor() { super(hexEncoder()); }
}
export class HexDecoderStream extends TransformStream<string, Uint8Array> {
  constructor() { super(hexDecoder()); }
}
export class TextLineStream extends TransformStream<string, string> {
  constructor() { super(lines<string>(false, (line, c) => c.enqueue(line))); }
}
export class JsonLinesStream extends TransformStream<string, unknown> {
  constructor() { super(lines<unknown>(false, (line, c) => c.enqueue(JSON.parse(line)))); }
}
export interface ServerSentEvent {
  event: string;
  data: string;
  id: string;
  retry: number | undefined;
}
export class ServerSentEventStream extends TransformStream<string, ServerSentEvent> {
  constructor() { super(events<ServerSentEvent>((event, data, id, retry) => ({ event, data, id, retry }))); }
}

// The checker of this process for another one (frames.ts), until its requests end.
import * as q from "lith:native:checker";
import { handleTirTask } from "./emit.ts";
import { encodeFrame, FrameReader, programOf, wireReplies, type CheckerAnswer, type CheckerRequest } from "./frames.ts";
import type { TirProgram, TirReply, TirTask, TirThreads } from "./protocol.ts";
import { emitOnThreads } from "./wave-client.ts";

export async function serveChecker(threads: TirThreads | undefined, from: ReadableStream<Uint8Array>, to: WritableStream<Uint8Array>): Promise<void> {
  const out = to.getWriter(), input = from.getReader(), reader = new FrameReader();
  const sessions = new Map<number, { program: TirProgram | undefined; working: Promise<unknown> }>();
  const answer = (a: CheckerAnswer, parts?: Parameters<typeof encodeFrame>[1]): void => { void out.write(encodeFrame(a, parts)); };

  const emit = async (r: Extract<CheckerRequest, { op: "emit" }>, program: TirProgram): Promise<void> => {
    const tasks = r.tasks.map((t): TirTask => ({ kind: "tir", program, ...t }));
    const replies: readonly TirReply[] = threads && tasks.length > 1 ? await emitOnThreads(threads, tasks, r.costs) : tasks.map(handleTirTask);
    const wire = wireReplies(replies);
    answer({ id: r.id, replies: wire.replies }, wire.parts);
  };
  const handle = async (r: CheckerRequest): Promise<void> => {
    if (r.op === "open") {
      const session = q.open(r.cwd);
      sessions.set(session, { program: undefined, working: Promise.resolve() });
      return answer({ id: r.id, value: session });
    }
    const session = sessions.get(r.session);
    if (session === undefined) throw new Error(`no session ${r.session}`);
    if (r.op === "request") return answer({ id: r.id, value: q.request(r.session, r.method, r.params) });
    if (r.op === "program") {
      // The threads keep the tables by their id, and several sessions are open here.
      session.program = { ...programOf(r.program), id: `${r.session}.${r.program.id}` };
      return answer({ id: r.id, value: null });
    }
    if (r.op === "emit") {
      if (session.program === undefined) throw new Error("emit before program");
      const wave = emit(r, session.program);
      session.working = wave;
      return wave;
    }
    await session.working;
    sessions.delete(r.session);
    q.close(r.session);
    answer({ id: r.id, value: null });
  };
  for (;;) {
    const part = await input.read();
    if (part.done) break;
    reader.push(part.value, (value) => {
      const request = value as CheckerRequest;
      handle(request).catch((e: unknown) => answer({ id: request.id, error: e instanceof Error ? e.message : String(e) }));
    });
  }
  await out.close();
}

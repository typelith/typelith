// The client of the checker in this process (crates/lith-checker). The configuration, the snapshots and the graph are requests to the
// session, answered on the calling thread; the modules of a wave are emitted on several threads, each with a checker of its own, and come
// back on SharedArrayBuffers.
import * as q from "lith:native:checker";
import type { TirClientOptions } from "../checker/snapshot-client.ts";
import { handleTirTask } from "./emit.ts";
import type { TirReply, TirTask, TirThreads } from "./protocol.ts";
import { emitOnThreads, WaveClient } from "./wave-client.ts";

export class CheckerClient extends WaveClient {
  private readonly session: number;
  private readonly threads: TirThreads | undefined;
  private working: Promise<unknown> = Promise.resolve();

  /** Without threads the modules are emitted on the calling one. */
  constructor(cwd: string, threads: TirThreads | undefined, opts?: TirClientOptions) {
    super(opts);
    this.session = q.open(cwd, opts?.macroProgram === true);
    this.threads = threads;
  }

  protected request<T>(method: string, params: unknown): Promise<T> {
    try { return Promise.resolve(JSON.parse(q.request(this.session, method, JSON.stringify(params))) as T); }
    catch (e) { return Promise.reject(e); }
  }

  protected sessionId(): number { return this.session; }
  protected newProgramId(): string { return this.threads?.newProgramId() ?? ""; }

  protected emitWave(tasks: readonly TirTask[], costs: readonly number[]): Promise<readonly TirReply[]> {
    const threads = this.threads;
    if (threads === undefined || Math.min(threads.count, tasks.length) < 2) return Promise.resolve(tasks.map(handleTirTask));
    const wave = emitOnThreads(threads, tasks, costs);
    this.working = wave;
    return wave;
  }

  protected async closeChecker(): Promise<void> {
    await this.working;
    q.close(this.session);
  }
}

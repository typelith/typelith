import type { DriverWorker } from "../host.ts";
import type { DriverTask, createDriverTaskHandler } from "./worker-tasks.ts";
import { BatchReceiver, BatchSender } from "../project/batch.ts";

interface Port {
  postMessage(message: unknown): void;
  on(event: string, listener: (value: unknown) => void): void;
}

/** How a Worker ended. The exit code alone cannot tell: an unasked exit is a failure even with code 0. */
type WorkerExit =
  | { kind: "requested"; code: number }
  | { kind: "unexpected"; code: number }
  | { kind: "error"; error: Error };

export function adaptDriverWorker(worker: Port & { terminate(): unknown }): DriverWorker {
  const sender = new BatchSender();
  let closing = false;
  let ended: WorkerExit | undefined;
  let report: (error: Error) => void = () => {};
  // An uncaught error is followed by an exit; only the first one is the cause.
  const end = (exit: WorkerExit): void => {
    if (ended !== undefined) return;
    ended = exit;
    if (exit.kind === "error") report(exit.error);
    else if (exit.kind === "unexpected") report(new Error("driver worker exited with " + exit.code));
  };
  const exited = new Promise<void>(resolve => {
    worker.on("error", error => end({ kind: "error", error: error instanceof Error ? error : new Error(String(error)) }));
    worker.on("exit", code => {
      end({ kind: closing ? "requested" : "unexpected", code: code as number });
      resolve();
    });
  });
  return {
    post(message) { worker.postMessage(sender.pack(message as DriverTask)); },
    onMessage(handler) { worker.on("message", handler); },
    onError(handler) { report = handler; },
    async terminate() {
      const reported = ended !== undefined;
      closing = true;
      // Queued behind the running task, so its reply comes first. A Worker which cannot be asked is stopped.
      try { worker.postMessage({ kind: "close" }); } catch { worker.terminate(); }
      await exited;
      const exit = ended as WorkerExit | undefined;
      if (!reported && exit !== undefined && exit.kind === "error") throw exit.error;
    },
  };
}

export function serveDriverWorker(port: Port & { close(): void }, handler: ReturnType<typeof createDriverTaskHandler>): void {
  const receiver = new BatchReceiver();
  port.on("message", task => {
    if ((task as { kind: string }).kind === "close") {
      try { handler.dispose(); } finally { port.close(); }
    } else port.postMessage(handler.handle(receiver.unpack(task as DriverTask)));
  });
}

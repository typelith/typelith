import { AsyncDriver, batch, own, signal, untracked } from './core.js';

export type Concurrency = 'parallel' | 'latest' | 'drop' | 'queue';
export interface AsyncComputed<T> {
  readonly state: 'idle' | 'pending' | 'ready' | 'error';
  readonly value: T | undefined;
  readonly error: unknown;
  readonly pending: boolean;
  readonly promise: Promise<T>;
  refresh(): Promise<T>;
  dispose(): void;
  [Symbol.dispose](): void;
}
function abortError(): Error { const error = new Error('Operation aborted'); error.name = 'AbortError'; return error; }
// A cancellable result promise is independent of whether the producer cooperates.
class Request<T> {
  readonly controller = new AbortController();
  readonly promise: Promise<T>;
  resolve: ((value: T) => void) | undefined = undefined;
  reject: ((error: unknown) => void) | undefined = undefined;
  done = false;
  constructor() {
    this.promise = new Promise<T>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    this.promise.catch(() => {});
  }
  cancel(): void {
    if (this.done) return;
    this.done = true;
    const error = abortError();
    this.reject!(error);
    untracked(() => this.controller.abort(error));
  }
}
class AsyncMemo<T> implements AsyncComputed<T> {
  private status: AsyncComputed<T>['state'] = 'idle';
  private current: T | undefined = undefined;
  private failure: unknown = undefined;
  private request: Request<T> | undefined = undefined;
  private dead = false;
  private readonly driver: AsyncDriver;
  constructor(private readonly fn: (abort: AbortSignal) => Promise<T | undefined> | undefined) {
    this.driver = new AsyncDriver(() => this.start(), () => this.stop());
    own(() => this.dispose());
  }
  private stop(): void {
    batch(() => {
      const request = this.request;
      request?.cancel();
      if (request === this.request && this.status === 'pending') { this.status = 'idle'; this.driver.notify(); }
    });
  }
  private start(): void {
    const previous = this.request;
    const request = new Request<T>();
    this.request = request;
    this.status = 'pending'; this.failure = undefined;
    previous?.cancel();
    if (request.done) return; // An abort listener may synchronously refresh/dispose.
    try {
      const result = this.fn(request.controller.signal);
      if (result === undefined) this.success(request, undefined);
      else result.then(value => this.success(request, value), error => this.fail(request, error));
    } catch (error) { this.fail(request, error); }
    this.driver.notify();
  }
  private success(request: Request<T>, value: T | undefined): void {
    if (request !== this.request || request.done) return;
    batch(() => {
      request.done = true;
      this.status = value === undefined ? 'idle' : 'ready';
      if (value !== undefined) this.current = value;
      this.failure = undefined;
      // The public Promise<T> cannot represent idle: reject with AbortError.
      if (value === undefined) request.reject!(abortError());
      else request.resolve!(value);
      this.driver.notify();
    });
  }
  private fail(request: Request<T>, error: unknown): void {
    if (request !== this.request || request.done) return;
    batch(() => {
      request.done = true; this.status = 'error'; this.failure = error;
      request.reject!(error); this.driver.notify();
    });
  }
  get state(): AsyncComputed<T>['state'] { this.driver.read(); return this.status; }
  get value(): T | undefined { this.driver.read(); return this.current; }
  get error(): unknown { this.driver.read(); return this.failure; }
  get pending(): boolean { this.driver.read(); return this.status === 'pending'; }
  get promise(): Promise<T> {
    this.driver.read();
    if (this.request === undefined) { this.request = new Request<T>(); this.request.cancel(); }
    return this.request.promise;
  }
  refresh(): Promise<T> { this.driver.refresh(); return untracked(() => this.promise); }
  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    batch(() => { this.driver.dispose(); this.stop(); });
  }
  [Symbol.dispose](): void { this.dispose(); }
}
export function asyncComputed<T>(fn: (abort: AbortSignal) => Promise<T | undefined> | undefined): AsyncComputed<T> {
  return new AsyncMemo(fn);
}
class Submission<I, R> extends Request<R> {
  started = false;
  constructor(readonly input: I) { super(); }
}
export class Action<I, R> {
  private readonly pendingCell = signal(false);
  private readonly inputCell = signal<I | undefined>(undefined);
  private readonly valueCell = signal<R | undefined>(undefined);
  private readonly errorCell = signal<unknown>(undefined);
  private submissions: Submission<I, R>[] = [];
  private dead = false;
  private readonly concurrency: Concurrency;
  constructor(private readonly fn: (input: I, abort: AbortSignal) => Promise<R>, opts?: { concurrency?: Concurrency }) {
    this.concurrency = opts?.concurrency ?? 'parallel';
    own(() => this.dispose());
  }
  get pending(): boolean { return this.pendingCell.value; }
  get input(): I | undefined { return this.inputCell.value; }
  get value(): R | undefined { return this.valueCell.value; }
  get error(): unknown { return this.errorCell.value; }
  run(input: I): Promise<R> {
    const request = new Submission<I, R>(input);
    batch(() => untracked(() => {
      if (this.dead || (this.concurrency === 'drop' && this.submissions.length > 0)) { request.cancel(); return; }
      const previous = this.concurrency === 'latest' ? this.submissions : [];
      if (this.concurrency === 'latest') this.submissions = [];
      this.submissions.push(request);
      this.pendingCell.value = true; this.inputCell.value = input; this.errorCell.value = undefined;
      // Install this run before aborting older work: reentrant run() is newer.
      for (const item of previous) item.cancel();
      if (!request.done && (this.concurrency !== 'queue' || this.submissions.length === 1)) this.start(request);
    }));
    return request.promise;
  }
  private start(request: Submission<I, R>): void {
    request.started = true;
    try {
      this.fn(request.input, request.controller.signal).then(
        value => this.finish(request, true, value, undefined),
        error => this.finish(request, false, undefined, error),
      );
    } catch (error) { this.finish(request, false, undefined, error); }
  }
  private finish(request: Submission<I, R>, success: boolean, value: R | undefined, error: unknown): void {
    if (request.done) return;
    batch(() => untracked(() => {
      request.done = true;
      this.submissions = this.submissions.filter(item => item !== request);
      if (success) { this.valueCell.value = value; this.errorCell.value = undefined; request.resolve!(value as R); }
      else { this.errorCell.value = error; request.reject!(error); }
      this.update();
      const next = this.submissions[0];
      if (this.concurrency === 'queue' && next !== undefined && !next.started) this.start(next);
    }));
  }
  private update(): void {
    this.pendingCell.value = this.submissions.length > 0;
    this.inputCell.value = this.submissions[this.submissions.length - 1]?.input;
  }
  clear(): void { batch(() => { this.valueCell.value = undefined; this.errorCell.value = undefined; }); }
  abort(): void {
    batch(() => untracked(() => {
      const requests = this.submissions;
      this.submissions = [];
      this.update();
      for (const request of requests) request.cancel();
    }));
  }
  dispose(): void { if (!this.dead) { this.dead = true; this.abort(); } }
  [Symbol.dispose](): void { this.dispose(); }
}
export function action<I, R>(fn: (input: I, abort: AbortSignal) => Promise<R>, opts?: { concurrency?: Concurrency }): Action<I, R> {
  return new Action(fn, opts);
}

// What `jni`, `objc`, and `winrt` with `wincom` of lith:ffi have in common: the calls between the program and a foreign runtime that are not over, and what has
// functions of the program for it. Each has one of these for every thread of the program. Rust has the calls themselves (lith-core, called.rs).

/** What has functions, and what its calls need. It does not hold the foreign object: that has to be free to go away. */
export interface Target {
  /** The program keeps running for it. */
  kept: boolean;
}

/** `P` is an error of the program on its way through the foreign runtime. */
export abstract class Calls<P, T extends Target> {
  /** Errors of the program that are on their way. They come out as they went in. */
  readonly passing: P[] = [];
  /** Calls, in either direction, that are not over. */
  open = 0;
  /** What has functions, by the number that its calls come with. */
  readonly targets = new Map<number, T>();
  /** How many want the program to keep running. */
  #keeping = 0;

  /** Whether the program keeps running to receive calls. */
  abstract keepRunning(keep: boolean): void;

  over(): void {
    if (--this.open === 0) this.passing.length = 0;
  }
  /** `close` tells the foreign runtime that the functions are not called any more. */
  register(id: number, target: T, close: () => void): Registration {
    this.targets.set(id, target);
    return new Registration(this, id, target, close);
  }
  /** Nobody can call the functions any more. */
  ended(id: number): void {
    const target = this.targets.get(id);
    if (target !== undefined) this.keep(target, false);
    this.targets.delete(id);
  }
  keep(target: Target, kept: boolean): void {
    if (target.kept === kept) return;
    target.kept = kept;
    this.#keeping += kept ? 1 : -1;
    if (this.#keeping === (kept ? 1 : 0)) this.keepRunning(kept);
  }
}

/** What has functions. It ends with `close` or `using`, or when nobody can call it any more. */
export class Registration {
  readonly #calls: Pick<Calls<unknown, Target>, "keep" | "ended">;
  readonly #id: number;
  readonly #target: Target;
  readonly #close: () => void;
  constructor(calls: Pick<Calls<unknown, Target>, "keep" | "ended">, id: number, target: Target, close: () => void) {
    this.#calls = calls;
    this.#id = id;
    this.#target = target;
    this.#close = close;
  }
  /** Whether the program keeps running to be called. */
  keep(kept: boolean): void { this.#calls.keep(this.#target, kept); }
  end(): void {
    this.#close();
    this.#calls.ended(this.#id);
  }
}

/** For Rust: how long a caller waits, or -1 for one that does not. `waitsFor` is the result, if there is one. */
export function patienceOf(name: string, timeout: number, waitsFor: string | undefined): number {
  if (!(timeout >= 0 && timeout <= 0xffffffff)) throw new RangeError(`The timeout of ${name} must be a number of milliseconds`);
  if (timeout === 0 && waitsFor !== undefined) throw new RangeError(`The timeout of ${name} must be more than 0: its caller waits for ${waitsFor}`);
  return timeout === 0 ? -1 : timeout;
}

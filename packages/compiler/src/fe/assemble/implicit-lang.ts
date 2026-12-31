// The one table of implicit runtime dependencies reachability keeps alive: std lang items the
// backend or the Rust runtime calls without an HIR reference, and the member names the runtime calls by name. Nothing
// else in fe/assemble names a lang item or a member.
// Remaining work: materialise these as real HIR references in t5/t6 and derive the
// runtime-called names from lith-abi (with entries.rs) instead of this list.
import { WELLKNOWN_KEY_PREFIX, makeModuleKey } from "../../hir/ids.ts";

/** Members the Rust runtime calls by name on any object (ToPrimitive, Promise resolution of thenables: lith-core kernel/function.rs). */
export const RUNTIME_CALLED_MEMBERS: readonly string[] = ["toString", "valueOf", `${WELLKNOWN_KEY_PREFIX}toPrimitive`, "then"];

/** Lang items every entry needs: the backend raises TypeError / ReferenceError / RangeError and makes the text of uncaught values. */
export const ENTRY_LANG: readonly string[] = ["throwTypeError", "throwReferenceError", "throwRangeError", "toString", "uncaughtText"];

/**
 * Hands what nothing caught in a Worker to its parent: in every entry of a program that reaches `lith:worker`. The number of entries does not
 * tell, for a macro program has one and runs in a Worker of the compiler.
 */
export const WORKER_LANG = "workerUncaught";
export const WORKER_MODULE = makeModuleKey("lith", "worker");

/** The job-end checkpoint (microtasks, finalizers); also kept whenever its own module runs. */
export const CHECKPOINT_LANG = "rustCheckpoint";

/** std lib classes whose instances need the job-end checkpoint (queued finalizers drain there). */
export const CHECKPOINT_LIB_CLASSES: readonly string[] = ["WeakRef", "FinalizationRegistry"];

/** Coroutine lang items the MIR lowering calls (mir/lowering/m1-lower-coro.ts) for async, generator and async generator bodies. */
export const ASYNC_LANG: readonly string[] = ["asyncStart", "asyncAwait", "asyncReturn", "asyncThrow"];
/** Runs the body of an entry module with a top-level await, which is an async body otherwise. */
export const MODULE_START_LANG = "moduleStart";
export const GENERATOR_LANG: readonly string[] = ["genStart", "genYield", "genReturn", "genThrow", "genDelegate", "iterOpen"];
export const ASYNC_GENERATOR_LANG: readonly string[] = [
  "agStart", "asyncAwait", "agYield", "agReturn", "agThrow", "asyncIterOpen", "agDelegateCall", "agDelegateStep", "agDelegateNoThrow",
];

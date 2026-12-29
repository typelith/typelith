/** Assert that the compiler inlines this call. Returns the value of the call. */
export declare function assertInlined<T>(call: T): T;
/** Assert that the compiler resolves this call directly. Returns the value of the call. */
export declare function assertDevirtualized<T>(call: T): T;
/** Check a named declaration's body, or evaluate and check an arrow literal. */
export declare function assertNoAlloc<T>(body: () => T): T;
export declare function assertNoAlloc(body: (...args: never[]) => unknown): void;
/** Assert that the value has a machine representation. Returns the original value. */
export declare function assertUnboxed<T>(value: T): T;
/** Assert that the compiler proves the inclusive numeric bounds. Returns the original value. */
export declare function assertRange(value: number, lo: number, hi: number): number;

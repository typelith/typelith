// lith:macro: what a function with a macro and an implementation of its own needs at run time.
/**
 * For a function with a macro and an implementation of its own:
 *
 *   export function parse<T>(text: string): T {
 *     if (atCaller) return parseMacro<T>(text);
 *     …
 *   }
 *
 * The macro is offered each call as it is written. The rest is what the function does as a value, and for a call that the macro leaves. The compiler takes the first statement out of the function.
 */
export const atCaller: boolean = false;

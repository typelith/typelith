// In the browser, and in the hosts for tests, the functions run as they are written. The Vite plugin of @lapisui/compiler expands what a build needs.
export const atCaller: boolean = false;
const macro = (..._: readonly unknown[]): never => { throw new Error('a macro runs only in the compiler'); };
export {
  macro as a11y, macro as batched, macro as cached, macro as cls, macro as compositorFn, macro as derive, macro as effect, macro as iconOf, macro as jsx, macro as keyframes,
  macro as onMount, macro as signal, macro as styleOf, macro as tracked, macro as variants,
};

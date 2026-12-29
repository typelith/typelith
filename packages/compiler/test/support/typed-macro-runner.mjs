// Test-only typed macro adapter. Production hosts implement MacroRunner.
export class InMemoryTypedMacroRunner {
  constructor(initialHandlers = {}) {
    this.handlers = new Map(typeof initialHandlers.entries === "function" ? initialHandlers.entries() : Object.entries(initialHandlers));
  }
  register(id, handler) { this.handlers.set(id, handler); return this; }
  hasTypedMacro(id) { return this.handlers.has(id); }
  registeredMacros() { return new Set(this.handlers.keys()); }
  invokeTypedMacro(id, ctx) {
    const fn = this.handlers.get(id);
    if (fn === undefined) return false;
    fn(ctx);
    return true;
  }
  expandTypedMacros(_mod, invoke) {
    for (const [id, handler] of this.handlers) invoke(id, handler);
  }
}
export function createTypedMacroRunner(handlers) { return new InMemoryTypedMacroRunner(handlers); }

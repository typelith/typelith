const published = [];
let previousGlobals;

export function publishTestWindow(view, Window, WindowView) {
  const globals = globalThis;
  if (published.length === 0) {
    // A real browser window is never replaced.
    if (globals.window !== undefined && !(globals.window instanceof WindowView)) return () => {};
    previousGlobals = { window: globals.window, Window: globals.Window, hadWindow: 'window' in globals, hadClass: 'Window' in globals };
  }
  published.push(view);
  globals.window = view; globals.Window = Window;
  return () => {
    const index = published.indexOf(view); if (index < 0) return;
    published.splice(index, 1);
    if (published.length) { globals.window = published[published.length - 1]; return; }
    const previous = previousGlobals; previousGlobals = undefined;
    if (previous.hadWindow) globals.window = previous.window; else Reflect.deleteProperty(globals, 'window');
    if (previous.hadClass) globals.Window = previous.Window; else Reflect.deleteProperty(globals, 'Window');
  };
}

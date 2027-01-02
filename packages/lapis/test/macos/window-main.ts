// Background macOS window test (LITH_UI_WINDOW=background): never brings a window forward or touches fullscreen Spaces.
import { PlatformError, ResizeObserver, View, Window } from "@lapisui/core";

let laidOut = "";
const sizes = new ResizeObserver(([e]) => { laidOut = `${Math.round(e!.contentRect.width)}x${Math.round(e!.contentRect.height)}`; });
// The frame in which the view gets a new size comes by itself: nothing here asks for one.
const frame = async (): Promise<void> => {
  const want = `${Math.round(win.innerWidth)}x${Math.round(win.innerHeight)}`;
  for (let i = 0; i < 100 && laidOut !== want; i++) await new Promise<void>(resolve => { setTimeout(resolve, 20); });
  if (laidOut !== want) throw new Error(`the window is ${want}, the view was laid out as ${laidOut}`);
};
const win = Window.open(() => View({ style: { width: "100%", height: "100%" }, ref: n => sizes.observe(n) }), { width: 360, height: 240, customTitleBar: true });
await win.opened;

const area = win.titleBarArea;
if (!(area.left > 50 && area.right === 0 && area.height > 20)) {
  throw new Error("unexpected titleBarArea: " + JSON.stringify(area));
}

await win.resize(440, 300);
if (Math.round(win.innerWidth) !== 440 || Math.round(win.innerHeight) !== 300) {
  throw new Error(`expected 440x300 after resize, got ${win.innerWidth}x${win.innerHeight}`);
}
await frame();

const stateOf = (): string => win.state;

await win.setState("maximized");
if (stateOf() !== "maximized" || win.innerWidth <= 440) {
  throw new Error(`expected zoomed window after setState("maximized"), got ${stateOf()} ${win.innerWidth}x${win.innerHeight}`);
}
await frame();

await win.setState("normal");
if (stateOf() !== "normal" || Math.round(win.innerWidth) !== 440 || Math.round(win.innerHeight) !== 300) {
  throw new Error(`expected restored 440x300 after setState("normal"), got ${stateOf()} ${win.innerWidth}x${win.innerHeight}`);
}
await frame();

let menuCode = "";
try {
  await win.showMenu();
} catch (e) {
  if (e instanceof PlatformError) menuCode = e.code;
}
if (menuCode !== "UNSUPPORTED_OS") throw new Error("expected showMenu UNSUPPORTED_OS, got " + menuCode);

win.close();
await win.closed;
console.log("background window ok");

// The window close-e2e.mjs types into and closes. What is typed reaches the draft as it does in an app: an effect copies the
// signal that onInput sets. The app says what the draft holds each time it is asked to close (LITH_E2E_CASE: how it behaves).
import { TextArea, View, type TextAreaElement } from "@lapisui/core";
import { requestAnimationFrame } from "@lapisui/core/native-test";
import { effect, signal } from "@lapisui/core/signals";
import { currentLifecycle } from "../../../packages/lapis/src/host/window/window-lifecycle.js";
import { getNativeHost } from "../../../packages/lapis/src/host/native/native.js";
import { mountSurface } from "../../../packages/lapis/src/native.js";
import * as process from "lith:process";

const which = process.env["LITH_E2E_CASE"] ?? "";
const text = signal("");
let draft = "", asked = 0, hung = false;
let field: TextAreaElement | undefined;

function busy(ms: number): void {
  const t = performance.now();
  while (performance.now() - t < ms) { /* the thread is busy */ }
}
function App() {
  currentLifecycle()!.guard(request => {
    // The second time it may.
    if (which === "refuse" && ++asked === 1) request.preventDefault();
    console.log("asked " + JSON.stringify(draft));
  });
  return <View class="w-full h-full p-2 bg-white">
    <TextArea ref={(el) => { field = el; }} class="w-full h-20"
      onInput={(e) => { text.value = e.currentTarget.value; }}
      onKeyDown={which === "plain" ? undefined : (e) => {
        if (!e.ctrlKey) return;
        if (e.key === "j") busy(1000);
        if (e.key === "h") hung = true;
        if (e.key === "t") throw new Error("a handler that fails");
      }} />
  </View>;
}

const app = mountSurface(() => <App />, { width: 400, height: 200 }, false, false, () => {});
effect(() => {
  const now = text.value;
  queueMicrotask(() => { draft = now; });
});
/** The same frames for the same seed. */
let seed = Number(process.env["LITH_E2E_SEED"] ?? "1");
function random(): number {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
if (which === "slow" || which === "crawl" || which === "random") {
  const slow = (): void => {
    // Of the random ones, every third may be a long one.
    busy(which === "slow" ? 60 : which === "crawl" ? 1500 : random() * (random() < 0.33 ? 1600 : 120));
    requestAnimationFrame(slow);
  };
  requestAnimationFrame(slow);
}
setTimeout(() => { field!.focus(); console.log("ready"); }, 300);
// Says that the window has got the request, for a case where it does not close.
const host = getNativeHost();
let requested = false;
setInterval(() => {
  if (!app.stopped && host.closeRequested() !== requested) {
    requested = !requested;
    if (requested) console.log("requested");
  }
}, 20);
void (async () => {
  while (!app.stopped) {
    try {
      // Hung: no frame reads any input.
      if (hung) await new Promise<void>(done => { setTimeout(done, 50); });
      else await app.frameAsync();
    } catch (error) {
      if (!app.stopped) console.log("error " + String(error));
    }
  }
  console.log("closed");
  process.exit(0);
})();

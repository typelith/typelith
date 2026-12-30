// Card drag that returns to the origin on release. The gesture is recognized on the compositor thread:
// the position presented in the frame where the threshold is crossed already follows the pointer (0 frames); during the drag the UI thread sends no command (the compositor writes the value); after release
// the spring back runs on the compositor thread with the release velocity (the first frame still moves forward: velocity is continuous). TS only gets onStart / onEnd.
// Pressing a card that is springing back catches it; when the UI thread's PointerDown calls preventDefault the press is vetoed and the value returns to its starting value.
import { View } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { drag, motionValue } from "@lapisui/core/motion";
import { renderNativeTest, formatRecord } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const cx = motionValue(0);
const cy = motionValue(0);
let card = 0;
let claim = false;
const log: string[] = [];
function App() {
  return (<View class="flex flex-col w-full h-full p-4 bg-white">
    <View ref={(n) => (card = nativeNode(n))} class="w-16 h-16 rounded-lg bg-blue-500" style={{ translateX: cx, translateY: cy }} onPointerDown={(e) => { if (claim) e.preventDefault(); }}
      use={drag({x:cx,y:cy,snapToOrigin:true,
      onStart:(s) => log.push("start offset " + s.dx + " " + s.dy),
      onEnd:(s) => { if (!s.canceled) log.push("end offset " + Math.round(s.dx) + " " + Math.round(s.dy) + " velocity " + Math.round(s.vx * 1000) + " " + Math.round(s.vy * 1000)); }})}/>
  </View>);
}
const app = renderNativeTest(App, { width: 200, height: 200, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function r2(v: number): number {
  return Math.round(v * 100) / 100;
}
function at(): string {
  const p = presented(app.groupOf(card));
  return p === null ? "none" : r2(p.x) + " " + r2(p.y);
}
function px(): number {
  const p = presented(app.groupOf(card));
  return p === null ? NaN : p.x;
}
function commands(): number {
  return app.lastTransaction().length;
}

app.frame();
check("mount binds the gesture once", app.lastTransaction().filter((r) => r.op === "gesture").length === 1);
for (const r of app.lastTransaction()) if (r.op === "gesture" || r.op === "bind") console.log("  " + formatRecord(r));
const x0 = px();
console.log("-- press, 6 px (under the threshold), then across it");
app.pointerDown(40, 40);
app.frame();
console.log("press card " + at() + " commands " + commands());
app.move(46, 40);
app.frame();
console.log("6px card " + at() + " commands " + commands());
let quiet = true;
let follows = true;
for (let i = 1; i <= 8; i++) {
  const x = 46 + i * 12, y = 40 + i * 5;
  app.move(x, y);
  app.frame();
  const p = presented(app.groupOf(card));
  // the card's top-left follows the pointer: pressed at (16, 16) with the pointer at (40, 40)
  if (p === null || p.x !== x - 24 || p.y !== y - 24) follows = false;
  if (commands() !== 0) quiet = false;
  console.log("drag " + i + " pointer " + x + " " + y + " card " + at() + " commands " + commands());
}
check("the card follows the pointer in the frame of the sample (0 frames)", follows);
check("no UI-thread commands while dragging", quiet);
console.log("-- release: spring back to the origin with the release velocity");
app.pointerUp(142, 80);
const trail: number[] = [];
for (let i = 0; i < 40; i++) {
  app.frame();
  if (commands() !== 0) quiet = false;
  trail.push(px());
  if (i < 6 || i % 8 === 7) console.log("release " + i + " card " + at() + " commands " + commands());
}
check("the first released frame keeps moving forward (velocity carries over)", trail[0]! > 118);
check("back at the origin", Math.abs(trail[trail.length - 1]! - x0) < 0.01);
check("no UI-thread commands during the release", quiet);
console.log("log " + log.join(" | "));
log.length = 0;

console.log("-- catch it mid-spring");
app.pointerDown(40, 40);
app.move(140, 40);
app.frame();
app.pointerUp(140, 40);
app.frame();
app.frame();
app.frame();
const mid = px();
app.pointerDown(Math.round(mid) + 10, 40);
app.frame();
const caught = px();
app.frame();
app.frame();
console.log("mid " + Math.round(mid) + " caught " + Math.round(caught) + " after 2 frames " + Math.round(px()));
check("a press stops the release spring where it is", px() === caught);
app.pointerUp(Math.round(mid) + 10, 40);
for (let i = 0; i < 60; i++) app.frame();
check("released without a drag: it still springs home", Math.abs(px() - x0) < 0.01);
log.length = 0;

console.log("-- the UI thread vetoes a press it does not hand to the gesture (PointerDown preventDefault)");
claim = true;
app.pointerDown(40, 40);
app.frame();
const veto = app.lastTransaction().filter((r) => r.op === "gesture-ctl");
for (const r of veto) console.log("  " + formatRecord(r));
app.move(100, 40);
app.frame();
console.log("vetoed press: gesture-ctl " + veto.length + " card " + at());
check("a vetoed press does not drag", px() === x0 && log.length === 0);
app.pointerUp(100, 40);
app.frame();
claim = false;
console.log("checksum " + app.checksum());
app.stop();

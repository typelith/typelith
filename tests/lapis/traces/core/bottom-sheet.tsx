// Bottom sheet with snap points. The sheet's translateY is bound to one
// MotionValue, drag="y", constraints [OPEN, CLOSED], snap points OPEN / MID / CLOSED. The gesture is recognized and the value written on the compositor thread; on release the inertial rest point
// (decayRest) picks the nearest snap point and a spring moves there with the release velocity; beyond a constraint it follows half by dragElastic (default 0.5). Frame by frame assertions: the UI thread sends no command during dragging and
// the post-release animation; a slow drag that stops before release snaps to the nearest point; an upward fling snaps fully open; dragging past the top is elastic; a downward fling returns to closed.
import { View, Text } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { drag, motionValue } from "@lapisui/core/motion";
import { renderNativeTest, formatRecord } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const OPEN = 40;
const MID = 170;
const CLOSED = 300;
const y = motionValue(CLOSED);
let sheet = 0;
const log: string[] = [];
function App() {
  return (<View class="flex flex-col w-full h-full bg-gray-100">
    <Text class="p-2">content</Text>
    <View ref={(n) => (sheet = nativeNode(n))} class="absolute left-0 top-0 w-full h-[360px] rounded-t-xl bg-white" style={{ translateY: y }}
      use={drag({y, axis:"y", constraints:{top:OPEN,bottom:CLOSED}, snapTo:[OPEN,MID,CLOSED],
      onEnd:(s) => { if (!s.canceled) log.push("end offset " + Math.round(s.dy) + " velocity " + Math.round(s.vy * 1000)); }})}>
      <View class="mx-auto mt-2 w-10 h-1 rounded-full bg-gray-300"/>
    </View>
  </View>);
}
const app = renderNativeTest(App, { width: 200, height: 400, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function top(): number {
  const p = presented(app.groupOf(sheet));
  return p === null ? NaN : Math.round(p.y * 100) / 100;
}
let quiet = true;
function step(label: string, print: boolean): void {
  app.frame();
  if (app.lastTransaction().length !== 0) quiet = false;
  if (print) console.log(label + " sheet " + top() + " commands " + app.lastTransaction().length);
}
function settle(label: string): void {
  for (let i = 0; i < 50; i++) step(label + " " + i, i < 4 || i % 10 === 9);
}

app.frame();
for (const r of app.lastTransaction()) if (r.op === "gesture") console.log("  " + formatRecord(r));
console.log("closed at " + top());

console.log("-- slow drag up 100 px, hold still, release: the nearest snap point (MID)");
app.pointerDown(100, 320);
step("press", true);
for (let i = 1; i <= 10; i++) {
  app.move(100, 320 - i * 10);
  step("drag " + i, true);
}
for (let i = 0; i < 8; i++) step("hold", false);
app.pointerUp(100, 220);
settle("release");
check("snapped to MID", top() === MID);

console.log("-- fling up from MID: the projected rest is past the top, so it snaps OPEN");
app.pointerDown(100, MID + 20);
step("press", true);
for (let i = 1; i <= 3; i++) {
  app.move(100, MID + 20 - i * 30);
  step("fling " + i, true);
}
app.pointerUp(100, MID + 20 - 90);
settle("release");
check("snapped OPEN", top() === OPEN);

console.log("-- drag up past the top: elastic (follows half)");
app.pointerDown(100, OPEN + 20);
step("press", true);
for (let i = 1; i <= 3; i++) {
  app.move(100, OPEN + 20 - i * 20);
  step("over " + i, true);
}
check("60 px past the top shows 30 (dragElastic 0.5)", top() === OPEN - 30);
for (let i = 0; i < 8; i++) step("hold", false);
app.pointerUp(100, OPEN - 40);
settle("release");
check("springs back to OPEN", top() === OPEN);

console.log("-- fling down: closed");
app.pointerDown(100, OPEN + 20);
step("press", true);
for (let i = 1; i <= 4; i++) {
  app.move(100, OPEN + 20 + i * 40);
  step("down " + i, true);
}
app.pointerUp(100, OPEN + 180);
settle("release");
check("snapped CLOSED", top() === CLOSED);
check("no UI-thread commands while dragging or settling", quiet);
check("y.value is the presented value", y.value === CLOSED);
console.log("log " + log.join(" | "));
console.log("checksum " + app.checksum());
app.stop();

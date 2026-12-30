// Synchronized scrolling. Layout: a date header and 50 rows
// of habits (RecycleList, rows recycled while scrolling); each row's check cells are <Scroll horizontal scrollX={days}>, all bound to one MotionValue.
// Step mode asserts frame by frame: during dragging (trackpad held), inertia after release, one wheel notch and a programmatic scrollTo (smooth), every row presented in each frame has scrollX
// bit-identical to the header (no frame of misalignment); during scrolling the UI thread sends no commands to these rows (the compositor writes directly); set during inertia interrupts it; set while held is dropped and
// animateTo ends with false; recycled and new rows align on their first frame. Read-only rows are Quiet (no scroll events).
import { View, Text, Scroll, RecycleList, type Child } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import type { ReadonlySignal } from "@lapisui/core/signals";
import { motionValue, scrollRange } from "@lapisui/core/motion";
import { renderNativeTest, scrollTo, screenX, screenY, nodeW, nodeH, type Node } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const DAYS = 21;
const days = motionValue(10000); // write a large value first: each reader clamps to its own range (showing the rightmost "today"), a TS write is not clamped
const habits: number[] = [];
for (let i = 0; i < 50; i++) habits.push(i);
let header = 0;
let list = 0;
const rows = new Set<number>();
let headerScrolls = 0;

function Strip(props: { label: string }) {
  const cells: Child[] = [];
  for (let d = 0; d < DAYS; d++) cells.push(<View class="w-5 h-5 shrink-0 bg-gray-100"><Text style={{ fontSize: 8 }}>{props.label + d}</Text></View>);
  return cells;
}
function App() {
  return (<View class="flex flex-col w-full h-full bg-white">
    <View class="flex flex-row h-6">
      <View class="w-20 h-6"/>
      <Scroll horizontal scrollX={days} ref={(n) => (header = nativeNode(n))} onScroll={() => headerScrolls++} class="flex w-[140px] h-6">
        <Strip label="d"/>
      </Scroll>
    </View>
    <RecycleList each={habits} size={24} ref={(n) => (list = nativeNode(n))} class="flex-1">
      {(h: ReadonlySignal<number>) => (<View class="flex flex-row h-6">
        <View class="w-20 h-6"><Text style={{ fontSize: 10 }}>{"habit " + h.value}</Text></View>
        <Scroll horizontal scrollX={days} ref={(n) => rows.add(nativeNode(n))} class="flex w-[140px] h-6">
          <Strip label="c"/>
        </Scroll>
      </View>)}
    </RecycleList>
  </View>);
}
const app = renderNativeTest(App, { width: 220, height: 300, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function sx(n: number): number {
  const p = presented(app.groupOf(n));
  return p === null ? NaN : p.scrollX;
}
/** this frame: the header's scrollX and the number of rows bit-identical to it / number of rows */
let misaligned = 0;
function frame(label: string): string {
  app.frame();
  const h = sx(header);
  // rows that have been presented (ones just created by events at the end of this frame and not committed are presented next frame)
  let same = 0, shown = 0;
  for (const r of rows) {
    const x = sx(r);
    if (x !== x) continue;
    shown++;
    if (x === h) same++;
  }
  if (same !== shown) misaligned++;
  const forRows = app.lastTransaction().filter((r) => r.op !== "value-set" && r.op !== "value-animate").length;
  return label + " value " + days.value + " header " + h + " rows " + same + "/" + shown + (shown < rows.size ? " (+" + (rows.size - shown) + " new)" : "") + " ui-commands " + forRows;
}
function overHeader(): void {
  app.move(Math.round(screenX(header) + nodeW(header) / 2), Math.round(screenY(header) + nodeH(header) / 2));
}
function overRow(k: number): void {
  // on the cells of the k-th visible row (24 * k below the date header)
  app.move(Math.round(screenX(header) + nodeW(header) / 2), Math.round(screenY(header) + 24 + 24 * k + 12));
}

async function drain(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
async function main(): Promise<void> {
  console.log("-- mount: every strip binds scrollX in its creating transaction; readers are quiet");
  console.log(frame("mount"));
  const tx = app.lastTransaction();
  const binds = tx.filter((r) => r.op === "bind").length;
  const quiet = tx.filter((r) => r.op === "scroll").map((r) => (r.v[3]! & 8) !== 0 ? "q" : "-").join("");
  console.log("binds " + binds + " scrollables " + quiet);
  check("a big TS write is not clamped, the containers clamp it", days.value === 10000 && sx(header) === 280);
  check("scrollRange is the common range of the bound containers", scrollRange(days).max === 280);
  console.log(frame("settled"));

  console.log("-- drag a row (trackpad held): the row writes the value; the header and the other rows follow in the same frame");
  overRow(2);
  app.wheel(0, 0, 1);
  for (let i = 0; i < 6; i++) {
    app.wheel(-30, 0, 2);
    console.log(frame("drag " + i));
  }
  check("the row clamped the value into its range before writing (10000 -> 280 -> 100)", days.value === 100);

  console.log("-- held: a TS write is dropped and animateTo resolves false");
  let held = "pending";
  void days.animateTo(0, { duration: 0.1 }).then((done) => { held = done ? "done" : "rejected"; });
  days.set(5);
  console.log(frame("held"));
  await drain();
  check("set during the hold is dropped", days.value === 100);
  console.log("animateTo while held " + held);

  console.log("-- release: inertia, every frame aligned");
  app.wheel(-30, 0, 3);
  for (let i = 0; i < 5; i++) console.log(frame("inertia " + i));
  const moving = days.value;
  check("inertia is moving", moving < 70);
  console.log("-- set during inertia interrupts it");
  days.set(150);
  for (let i = 0; i < 3; i++) console.log(frame("after set " + i));
  check("inertia stopped at the TS value", days.value === 150 && sx(header) === 150);

  console.log("-- a mouse wheel tick over the header animates the value (120 ms)");
  overHeader();
  app.wheel(40, 0);
  for (let i = 0; i < 9; i++) console.log(frame("tick " + i));
  check("the tick ended on its target", days.value === 190);

  console.log("-- scrollTo on a row becomes a value write: smooth, all together");
  let first = 0;
  for (const r of rows) if (first === 0) first = r;
  scrollTo(first, { left: 20, behavior: "smooth" });
  for (let i = 0; i < 20; i++) {
    const line = frame("scrollTo " + i);
    if (i < 3 || i % 5 === 4) console.log(line);
  }
  check("scrollTo moved every container to 20", days.value === 20 && sx(header) === 20);

  console.log("-- scroll the list vertically: recycled and new rows are aligned on their first frame");
  days.set(60);
  console.log(frame("set 60"));
  app.move(20, 100);
  const before = rows.size;
  for (let i = 0; i < 8; i++) {
    app.wheel(0, 120);
    console.log(frame("list " + i));
  }
  console.log("list scrollTop " + app.scrollY(list) + " row nodes " + before + " -> " + rows.size);
  check("the list scrolled (rows were recycled)", app.scrollY(list) > 0);

  check("no frame had a row out of step with the header", misaligned === 0);
  check("the header (with onScroll) got scroll events", headerScrolls > 0);
  console.log("checksum " + app.checksum());
  app.stop();
}
void main();

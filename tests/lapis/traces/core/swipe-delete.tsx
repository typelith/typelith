// Swipe to delete. Each row of a vertically scrolling list is
// View drag="x" with constraints [-240, 0], dragElastic 0.2, snapping to 0 or -80 (revealing delete). Arbitration: a vertical touch drag scrolls the list (the scroll container is a touch candidate,
// the row's drag="x" accepts only mostly horizontal movement), a horizontal one drags the row; a vertical mouse drag does nothing. Releasing halfway snaps to -80; a fast left fling (velocity.x < -800 in onEnd)
// deletes the row: TS gets one callback at the end, then animates the value out and removes the item. During dragging and snapping the UI thread sends no commands.
import { View, Text, Scroll, For } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { drag, motionValue, type MotionValue } from "@lapisui/core/motion";
import { renderNativeTest, formatRecord } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const items = signal<number[]>([0, 1, 2, 3, 4, 5, 6, 7]);
const rows = new Map<number, number>();
const xs = new Map<number, MotionValue>();
let list = 0;
const log: string[] = [];
function remove(id: number): void {
  log.push("remove " + id);
  const x = xs.get(id);
  if (x === undefined) return;
  void x.animateTo(-260, { duration: 0.1, ease: "easeIn" }).then(() => {
    items.value = items.value.filter((i) => i !== id);
  });
}
function Row(props: { id: number }) {
  const id = props.id;
  const x = motionValue(0);
  xs.set(id, x);
  return (<View class="w-full h-12 bg-red-500">
    <View ref={(n) => rows.set(id, nativeNode(n))} class="w-full h-12 px-3 bg-white border-b border-gray-200" style={{ translateX: x }}
      use={drag({x,axis:"x",constraints:{left:-240,right:0},elastic:0.2,snapTo:[0,-80],
      onEnd:(s) => {
        if (s.canceled) return;
        const vx = s.vx * 1000;
        log.push("row " + id + " end offset " + Math.round(s.dx) + " velocity " + Math.round(vx));
        if (s.dx < -200 || vx < -800) remove(id);
      }})}>
      <Text>{"item " + id}</Text>
    </View>
  </View>);
}
function App() {
  return (<Scroll ref={(n) => (list = nativeNode(n))} class="w-full h-full bg-white">
    <For each={items.value}>{(id) => <Row id={id}/>}</For>
  </Scroll>);
}
const app = renderNativeTest(App, { width: 200, height: 200, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function rx(id: number): number {
  const p = presented(app.groupOf(rows.get(id)!));
  return p === null ? NaN : Math.round(p.x * 100) / 100;
}
function sy(): number {
  const p = presented(app.groupOf(list));
  return p === null ? NaN : Math.round(p.scrollY * 100) / 100;
}
async function drain(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
let quiet = true;
function step(label: string, print: boolean): void {
  app.frame();
  if (app.lastTransaction().length !== 0) quiet = false;
  if (print) console.log(label + " list " + sy() + " row1 " + rx(1) + " row2 " + rx(2) + " row3 " + rx(3) + " commands " + app.lastTransaction().length);
  if (print && app.lastTransaction().length !== 0 && app.lastTransaction().length < 6) for (const r of app.lastTransaction()) console.log("  " + formatRecord(r));
}

async function main(): Promise<void> {
  app.frame();
  console.log("mount: " + app.lastTransaction().filter((r) => r.op === "gesture").length + " gesture bindings");

  console.log("-- touch, vertical: the list scrolls, the row does not move");
  app.touch(1, 100, 70);
  step("press", true);
  for (let i = 1; i <= 4; i++) {
    app.touch(2, 102, 70 - i * 10);
    step("scroll " + i, true);
  }
  check("the list scrolled with the finger, rows stayed", sy() === 40 && rx(1) === 0);
  // stop, then release: no inertia
  for (let i = 0; i < 8; i++) step("hold", false);
  app.touch(3, 102, 30);
  for (let i = 0; i < 10; i++) step("release", false);
  check("released after holding still: no inertia", sy() === 40);

  console.log("-- touch, horizontal on item 2: the row follows, the list does not scroll");
  const scrolled = sy();
  const y2 = 2 * 48 + 24 - scrolled;
  app.touch(1, 150, y2);
  step("press", true);
  for (let i = 1; i <= 5; i++) {
    app.touch(2, 150 - i * 20, y2 + 2);
    step("swipe " + i, true);
  }
  check("row 2 follows the finger, the list stays", rx(2) === -100 && sy() === scrolled);
  for (let i = 0; i < 8; i++) step("hold", false);
  app.touch(3, 50, y2 + 2);
  for (let i = 0; i < 40; i++) step("snap " + i, i < 3 || i % 10 === 9);
  check("released slowly: snapped to -80 (delete revealed)", rx(2) === -80);

  console.log("-- mouse fling left on item 3: deleted at the end of the drag");
  const y3 = 3 * 48 + 24 - scrolled;
  app.pointerDown(190, y3);
  step("press", true);
  for (let i = 1; i <= 3; i++) {
    app.move(190 - i * 100, y3);
    step("fling " + i, true);
  }
  check("past the left constraint the row follows by dragElastic 0.2", rx(3) === -252);
  check("no UI-thread commands while dragging and snapping", quiet);
  app.pointerUp(-110, y3);
  for (let i = 0; i < 8; i++) {
    step("end " + i, true);
    await drain();
  }
  for (let i = 0; i < 4; i++) step("after " + i, false);
  check("item 3 removed after its exit", items.value.indexOf(3) < 0 && items.value.length === 7);

  console.log("-- mouse, vertical: nothing (scroll containers are not mouse drag candidates)");
  quiet = true;
  app.pointerDown(190, 30);
  for (let i = 1; i <= 3; i++) {
    app.move(190, 30 + i * 15);
    step("mouse " + i, true);
  }
  app.pointerUp(190, 75);
  step("up", true);
  check("nothing moved and no commands", quiet && sy() === scrolled && rx(1) === 0);
  console.log("log " + log.join(" | "));
  console.log("checksum " + app.checksum());
  app.stop();
}
void main();

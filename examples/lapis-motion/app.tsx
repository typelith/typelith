import { exit, View } from "@lapisui/core";
import { signal, batch } from "@lapisui/core/signals";
import { setAttribute } from "@lapisui/core/bridge";
import { nativeNode } from "@lapisui/core/native";
// Commands and key-moment frames compiled from animation syntax at the class layer and the style layer.
//   class: delay-*, ease-spring*, ease-[cubic-bezier(…)], animate-in / animate-out of tw-animate-css + fade / zoom / spin / slide, repeat / direction /
//          fill-mode, starting:, theme keyframes (keyframes / animation of lith.theme.ts), exit (data-[state=closed]:animate-out, played on removal);
//   style: transitionProperty / Duration / TimingFunction / Delay, animationName (keyframe object, keyframes({…}), theme name) / Duration /
//          TimingFunction / Delay / IterationCount / Direction / FillMode; the compile-time and run-time paths agree field by field;
//   reduced motion (setReducedMotion of lapis/compositor: transforms are immediate, opacity is unchanged).
// Each check prints ok / FAIL; commands are read from app.lastTransaction() (Keyframes is op "keyframes", Delay is "delay", decoded by @lapisui/core/native-test; only
// order and count are checked here, values through presented of lapis/compositor, the compositor thread's presentation state); key moments print the framebuffer checksum. tests/lapis-probe/run-traces.mjs compares with app.expected byte for byte.
import { Show } from "@lapisui/core";
import type { CSSProperties } from "@lapisui/core";
import { renderNativeTest, styleField, nodeY, parentOf, type TxRecord } from "@lapisui/core/native-test";
import { presented, setReducedMotion } from "@lapisui/core/compositor";
// animation fields of the effective style: styleField(node, 100 + j) is the (93 + j)th serialized one (FIELDS of lapis-compiler/src/style.mjs)
const ANIM_FIELDS: string[] = [
    "mask3", "delay", "ex1", "ey1", "ex2", "ey2", "aDuration", "aDelay", "aEase", "ax1", "ay1", "ax2", "ay2", "aIter", "aDir", "aFill",
    "inO", "inS", "inR", "inX", "inXMode", "inY", "inYMode", "outO", "outS", "outR", "outX", "outXMode", "outY", "outYMode",
];
function af(n: number, name: string): number {
    return styleField(n, 100 + ANIM_FIELDS.indexOf(name));
}
// the earlier fields (indices into FIELDS)
const F_TRANSITION = 31;
const F_DURATION = 32;
const F_EASE = 33;
const F_ANIMATION = 68;
function animFields(n: number): string {
    let s = styleField(n, F_TRANSITION) + " " + styleField(n, F_DURATION) + " " + styleField(n, F_EASE) + " " + styleField(n, F_ANIMATION);
    for (let k = 0; k < ANIM_FIELDS.length; k++)
        s += " " + String(styleField(n, 100 + k));
    return s;
}
// the node's y in root coordinates (x / y of the presentation state are the drawn box: scaling is about the center, so the top-left moves)
function absY(n: number): number {
    let y = 0;
    for (let a = n; a !== 0; a = parentOf(a))
        y += nodeY(a);
    return y;
}
function check(name: string, ok: boolean, detail: string = ""): void {
    console.log((ok ? "ok " : "FAIL ") + name + (ok || detail === "" ? "" : " " + detail));
}
function near(a: number, b: number, eps: number): boolean {
    return Math.abs(a - b) <= eps;
}
// ───────── nodes under test ─────────
const later = signal(false); // entrance: the mounted node (the parent had frames before it)
const op = signal(1);
const big = signal(false);
const state = signal("open");
const shown = signal(true);
const styleOp = signal(1);
let nDelay = 0;
let nSpring = 0;
let nBezier = 0;
let nIn = 0;
let nInitIn = 0;
let nPanel = 0;
let nExit = 0;
let nStart = 0;
let nRise = 0;
let nWiggle = 0;
let nDrop = 0;
let nStyleT = 0;
let nStyleA = 0;
let nRtA = 0;
let nLitA = 0;
let nRtB = 0;
let nLitB = 0;
const fadeUp = "fadeUp";
// a run-time style object (a variable: resolved entirely at run time) and a literal written the same way
const RT_A: CSSProperties = {
    transitionProperty: "opacity, transform", transitionDuration: "0.25s", transitionTimingFunction: "cubic-bezier(0.2, 0.1, 0.3, 1)",
    transitionDelay: 40, animationName: fadeUp, animationDuration: 300, animationTimingFunction: "ease-out", animationDelay: "20ms",
    animationIterationCount: "infinite", animationDirection: "alternate", animationFillMode: "both",
};
const RT_B: CSSProperties = {
    transitionProperty: "backgroundColor, box-shadow", transitionDuration: 120, transitionTimingFunction: "spring(0.3)", animationName: "wiggle",
    animationDuration: "1s", animationIterationCount: "infinite",
};
function App() {
    return (<View class="w-full h-full bg-white">
      <View ref={(n) => (nDelay = nativeNode(n))} class={["absolute left-0 top-0 size-10 bg-black transition-opacity duration-200 delay-100 ease-linear", op.value === 0 && "opacity-0"]}/>
      <View ref={(n) => (nSpring = nativeNode(n))} class={["absolute left-12 top-0 size-10 bg-blue-500 transition-transform duration-300 ease-spring-smooth", big.value && "scale-150"]}/>
      <View ref={(n) => (nBezier = nativeNode(n))} class={["absolute left-24 top-0 size-10 bg-red-500 transition-all duration-100 ease-[cubic-bezier(0.1,0.2,0.3,0.4)] delay-[0.05s]", big.value && "bg-green-500 rotate-45"]}/>
      <View ref={(n) => (nInitIn = nativeNode(n))} class="absolute left-36 top-0 size-10 bg-red-500 animate-in fade-in"/>
      <View ref={(n) => (nWiggle = nativeNode(n))} class="absolute left-48 top-0 size-10 bg-yellow-500 animate-wiggle"/>
      <View ref={(n) => (nPanel = nativeNode(n))} data-state={state.value} class="absolute left-60 top-0 size-10 bg-indigo-500 duration-100 ease-linear data-[state=open]:animate-in data-[state=closed]:animate-out fade-out zoom-in-50"/>
      <Show when={shown.value}>
        <View ref={(n) => (nExit = nativeNode(n))} use={exit(el => { setAttribute(el, "data-state", "closed"); })} data-state={state.value} class="absolute left-0 top-24 w-20 h-10 bg-black ease-linear duration-200 data-[state=closed]:animate-out fade-out slide-out-to-right"/>
      </Show>
      <View style={{ position: "absolute", left: 200, top: 96, width: 40, height: 40, backgroundColor: "#000", transitionProperty: "opacity", transitionDuration: 200, transitionTimingFunction: "linear", transitionDelay: "100ms", opacity: styleOp.value }} ref={(n) => (nStyleT = nativeNode(n))}/>
      <View ref={(n) => (nLitA = nativeNode(n))} style={{
            transitionProperty: "opacity, transform", transitionDuration: "0.25s", transitionTimingFunction: "cubic-bezier(0.2, 0.1, 0.3, 1)",
            transitionDelay: 40, animationName: "fadeUp", animationDuration: 300,
            animationTimingFunction: "ease-out", animationDelay: "20ms", animationIterationCount: "infinite", animationDirection: "alternate", animationFillMode: "both",
        }} class="absolute left-0 top-40 size-4"/>
      <View ref={(n) => (nRtA = nativeNode(n))} style={RT_A} class="absolute left-6 top-40 size-4"/>
      <View ref={(n) => (nLitB = nativeNode(n))} style={{
            transitionProperty: "backgroundColor, box-shadow", transitionDuration: 120, transitionTimingFunction: "spring(0.3)", animationName: "wiggle",
            animationDuration: "1s", animationIterationCount: "infinite",
        }} class="absolute left-12 top-40 size-4"/>
      <View ref={(n) => (nRtB = nativeNode(n))} style={RT_B} class="absolute left-20 top-40 size-4"/>
      <Show when={later.value}>
        <View class="absolute left-0 top-48 w-full h-24">
          <View ref={(n) => (nIn = nativeNode(n))} class="absolute left-0 top-0 size-10 bg-black animate-in fade-in zoom-in-50 slide-in-from-bottom-4 duration-200 ease-linear"/>
          <View ref={(n) => (nStart = nativeNode(n))} class="absolute left-12 top-0 size-10 bg-black transition-all duration-200 ease-linear opacity-100 starting:opacity-0 starting:translate-y-4"/>
          <View ref={(n) => (nRise = nativeNode(n))} class="absolute left-24 top-0 size-10 bg-black animate-rise"/>
          <View ref={(n) => (nDrop = nativeNode(n))} class="absolute left-36 top-0 size-10 bg-black animate-drop"/>
          <View ref={(n) => (nStyleA = nativeNode(n))} style={{ animationName: fadeUp, animationDuration: 200, animationTimingFunction: "linear" }} class="absolute left-48 top-0 size-10 bg-black"/>
        </View>
      </Show>
    </View>);
}
const app = renderNativeTest(App, { width: 300, height: 300, checksum: true });
app.traceTransactions(false);
app.recordTransactions(true);
function recs(node: number): TxRecord[] {
    const g = app.groupOf(node);
    return app.lastTransaction().filter((r) => r.id === g);
}
// the node's commands (create / insert excluded)
function ops(node: number): string {
    return recs(node).filter((r) => r.op !== "create" && r.op !== "insert").map((r) => r.op).join(",");
}
function pres(node: number): {
    x: number;
    y: number;
    opacity: number;
    scaleX: number;
    scaleY: number;
} {
    const p = presented(app.groupOf(node));
    if (p === null)
        return { x: NaN, y: NaN, opacity: NaN, scaleX: NaN, scaleY: NaN };
    return { x: p.x, y: p.y, opacity: p.opacity, scaleX: p.scaleX, scaleY: p.scaleY };
}
function show(name: string, node: number): void {
    const p = pres(node);
    console.log(name + " x " + p.x + " y " + p.y + " opacity " + p.opacity + " scale " + p.scaleX + " " + p.scaleY);
}
function sum(name: string): void {
    console.log("checksum " + name + " " + app.checksum());
}
console.log("-- mount");
app.frame();
sum("mount");
check("initial mount: animate-in does not play (same rule as entering transitions)", ops(nInitIn) === "box,paint", ops(nInitIn));
check("initial mount: an infinite theme animation plays (animate-wiggle: one rotate track)", ops(nWiggle) === "box,paint,keyframes", ops(nWiggle));
check("initial mount: data-[state=open]:animate-in with no fade-in / zoom-in: nothing to play", ops(nPanel) === "box,paint", ops(nPanel));
check("style animationName literal and runtime: infinite (one keyframes record per property: Y, opacity)", ops(nLitA) === "box,keyframes,keyframes" && ops(nRtA) === "box,keyframes,keyframes", ops(nLitA) + " / " + ops(nRtA));
check("style animationName \"wiggle\" (theme keyframes name, 1s infinite), literal and runtime", ops(nLitB) === "box,keyframes" && ops(nRtB) === "box,keyframes", ops(nLitB) + " / " + ops(nRtB));
check("style: compile-time and run-time paths give the same effective style (A)", animFields(nLitA) === animFields(nRtA), animFields(nLitA) + " / " + animFields(nRtA));
check("style: compile-time and run-time paths give the same effective style (B)", animFields(nLitB) === animFields(nRtB), animFields(nLitB) + " / " + animFields(nRtB));
console.log("fields A " + animFields(nLitA));
console.log("fields B " + animFields(nLitB));
check("style A fields: transition 2|8, 250 ms, cubic-bezier, delay 40", styleField(nLitA, F_TRANSITION) === 10 && styleField(nLitA, F_DURATION) === 250 &&
    styleField(nLitA, F_EASE) === 5 && near(af(nLitA, "ex1"), 0.2, 1e-6) && af(nLitA, "delay") === 40);
check("style A fields: animation 300 ms ease-out, delay 20, infinite, alternate, both", af(nLitA, "aDuration") === 300 && af(nLitA, "aEase") === 2 &&
    af(nLitA, "aDelay") === 20 && af(nLitA, "aIter") === 0 && af(nLitA, "aDir") === 2 && af(nLitA, "aFill") === 3);
check("style B fields: colors | shadow, spring bounce 0.3", styleField(nLitB, F_TRANSITION) === 5 && styleField(nLitB, F_EASE) === 6 && near(af(nLitB, "ex1"), 0.3, 1e-6));
console.log("-- transition-delay (class): opacity-0 after 100 ms, then 200 ms linear");
(op.value = 0);
app.frame(0);
check("delay-100: a Delay record right before the box", ops(nDelay) === "delay,box,paint", ops(nDelay));
app.advance(50);
check("delay-100: still opaque at 50 ms", near(pres(nDelay).opacity, 1, 1e-6), String(pres(nDelay).opacity));
app.advance(100);
check("delay-100: half way at 150 ms (linear)", near(pres(nDelay).opacity, 0.75, 0.03), String(pres(nDelay).opacity));
sum("delay mid");
app.advance(200);
check("delay-100: done", near(pres(nDelay).opacity, 0, 1e-6), String(pres(nDelay).opacity));
console.log("-- ease-spring-smooth (scale) and ease-[cubic-bezier] with delay-[0.05s] (colors, rotate)");
(big.value = true);
app.frame(0);
const sp = recs(nSpring).filter((r) => r.op === "animate");
check("spring: ScaleX / ScaleY animate with a spring (k = (2π / (1.2 · 0.3))², ζ = 1)", sp.length === 2 && sp[0]!.v[5] === 2 &&
    near(sp[0]!.v[7]!, Math.pow((2 * Math.PI) / 0.36, 2), 0.01) && near(sp[0]!.v[8]!, 2 * Math.sqrt(sp[0]!.v[7]!), 0.01), JSON.stringify(sp.map((r) => r.v)));
const bz = recs(nBezier);
check("cubic-bezier: paint with the curve after a Delay (50 ms), rotate animates with the curve", ops(nBezier) === "delay,paint,animate" &&
    bz[1]!.v[14] === 1 && bz[1]!.v[15] === 100 && near(bz[1]!.v[16]!, 0.1, 1e-6) && near(bz[1]!.v[17]!, 0.2, 1e-6) && bz[2]!.v[5] === 1 &&
    near(bz[2]!.v[10]!, 0.4, 1e-6), JSON.stringify(bz));
app.advance(300);
check("spring: within 5% of the target at visualDuration", near(pres(nSpring).scaleX, 1.5, 0.025), String(pres(nSpring).scaleX));
sum("spring");
app.advance(300);
console.log("-- entering: animate-in fade-in zoom-in-50 slide-in-from-bottom-4, starting:, theme animate-rise / animate-drop, style animationName");
const ends0 = app.animationEnds;
(later.value = true);
app.frame(0);
check("animate-in: four keyframes tracks (opacity, scaleX, scaleY, Y)", ops(nIn) === "box,paint,keyframes,keyframes,keyframes,keyframes", ops(nIn));
check("starting:: box from the starting style (opacity 0, 16 px lower), then the transition", ops(nStart) === "box,box,paint,paint", ops(nStart));
const sb = recs(nStart).filter((r) => r.op === "box");
check("starting: first box", sb[0]!.v[4] === 0 && sb[0]!.v[1] === sb[1]!.v[1]! + 16 && sb[0]!.v[6] === 0, JSON.stringify(sb[0]!.v));
check("starting: second box animates 200 ms linear", sb[1]!.v[4] === 1 && sb[1]!.v[6] === 1 && sb[1]!.v[7] === 200, JSON.stringify(sb[1]!.v));
check("animate-rise: opacity, scaleX, scaleY, Y", ops(nRise) === "box,paint,keyframes,keyframes,keyframes,keyframes", ops(nRise));
check("animate-drop: one Y track (percent of the height)", ops(nDrop) === "box,paint,keyframes", ops(nDrop));
check("style animationName keyframes({…}): opacity and Y", ops(nStyleA) === "box,paint,keyframes,keyframes", ops(nStyleA));
const y0 = absY(nIn);
show("in t=0", nIn);
app.advance(100);
show("in t=100", nIn);
check("animate-in at 100 ms: opacity 0.5, scale 0.75, 8 px lower", near(pres(nIn).opacity, 0.5, 0.02) && near(pres(nIn).scaleX, 0.75, 0.02) &&
    near(pres(nIn).y - y0 - 5, 8, 0.5), JSON.stringify(pres(nIn)));
check("starting at 100 ms: opacity 0.5, 8 px lower", near(pres(nStart).opacity, 0.5, 0.02) && near(pres(nStart).y - absY(nStart), 8, 0.5), JSON.stringify(pres(nStart)));
check("rise at 100 ms: opacity 0.5, scale 0.75, 10 px lower", near(pres(nRise).opacity, 0.5, 0.02) && near(pres(nRise).scaleX, 0.75, 0.02) &&
    near(pres(nRise).y - absY(nRise) - 5, 10, 0.5), JSON.stringify(pres(nRise)));
check("style keyframes at 100 ms (50%): opacity 0.25, 5 px lower", near(pres(nStyleA).opacity, 0.25, 0.02) && near(pres(nStyleA).y - absY(nStyleA), 5, 0.5), JSON.stringify(pres(nStyleA)));
check("drop at 100 ms (delay 50, alternate x2): half way up from -100%", near(pres(nDrop).y - absY(nDrop), -20, 0.5), JSON.stringify(pres(nDrop)));
sum("entering mid");
app.advance(150);
check("drop at 250 ms: second (reversed) pass done, fill both holds -100%", near(pres(nDrop).y - absY(nDrop), -40, 0.5), JSON.stringify(pres(nDrop)));
check("animate-in done: identity", near(pres(nIn).opacity, 1, 1e-6) && near(pres(nIn).scaleX, 1, 1e-6) && near(pres(nIn).y, y0, 1e-6), JSON.stringify(pres(nIn)));
check("finite animations sent AnimationEnd events", app.animationEnds > ends0, String(app.animationEnds - ends0));
sum("entering done");
console.log("-- data-[state=closed]:animate-out (exit plays, node stays), then open again");
(state.value = "closed");
app.frame(0);
check("panel closed: stop the enter tracks (none were sent), then the fade-out track", ops(nPanel) === "paint,keyframes,keyframes", ops(nPanel));
app.advance(50);
check("panel exit at 50 ms: opacity 0.5", near(pres(nPanel).opacity, 0.5, 0.02), JSON.stringify(pres(nPanel)));
app.advance(100);
check("panel exit done: fill forwards holds opacity 0", near(pres(nPanel).opacity, 0, 1e-6), JSON.stringify(pres(nPanel)));
sum("panel closed");
(state.value = "open");
app.frame(0);
check("panel open: stop the exit track, then zoom-in (scaleX, scaleY)", ops(nPanel) === "paint,keyframes,keyframes,keyframes", ops(nPanel));
app.advance(50);
check("panel open at 50 ms: opacity back to 1, scale 0.75", near(pres(nPanel).opacity, 1, 1e-6) && near(pres(nPanel).scaleX, 0.75, 0.02), JSON.stringify(pres(nPanel)));
app.advance(100);
check("panel open done", near(pres(nPanel).scaleX, 1, 1e-6), JSON.stringify(pres(nPanel)));
console.log("-- exit on removal: closing and removing in one batch plays animate-out in the compositor");
const exits0 = app.exitsDone;
const ex = app.groupOf(nExit);
const exX = pres(nExit).x;
batch(() => {
    (state.value = "closed");
    (shown.value = false);
});
app.frame(0);
const exRecs = app.lastTransaction().filter((r) => r.id === ex).map((r) => r.op).join(",");
check("removal: exit keyframes (opacity, X), Delay 200 ms, Remove with a 1 ms fade", exRecs === "keyframes,keyframes,delay,remove", exRecs);
app.advance(100);
check("removal at 100 ms: still exiting (no Removed yet)", app.exitsDone === exits0, String(app.exitsDone - exits0));
sum("exit mid");
app.advance(150);
check("removal done: the group is gone and Removed was sent", presented(ex) === null && app.exitsDone === exits0 + 1, String(app.exitsDone - exits0));
console.log("-- style transitionDelay (fast path)");
(styleOp.value = 0);
app.frame(0);
check("style transition: Delay then box", ops(nStyleT) === "delay,box,paint", ops(nStyleT));
app.advance(200);
check("style transition: half way at 200 ms (delay 100 + 100 of 200 linear)", near(pres(nStyleT).opacity, 0.5, 0.02), String(pres(nStyleT).opacity));
console.log("-- reduced motion rules: transforms instant, opacity as usual");
(later.value = false);
app.frame();
app.advance(50);
setReducedMotion(true);
(later.value = true);
app.frame(0);
app.advance(100);
check("reduced: animate-in's slide and zoom are instant, the fade still runs", near(pres(nIn).opacity, 0.5, 0.02) && near(pres(nIn).scaleX, 1, 1e-6) &&
    near(pres(nIn).y, absY(nIn), 1e-6), JSON.stringify(pres(nIn)));
setReducedMotion(false);
app.advance(200);
sum("final");
app.stop();
console.log("done");

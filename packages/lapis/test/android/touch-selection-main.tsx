// The page touch-selection.test.mjs selects on: two messages, a code block, a link and an element with a long press of its own.
// It prints where they are (device pixels), what is selected and what was clicked.
import { Link, Scroll, Text, View, Window, press, requestAnimationFrame } from "@lapisui/core";
import type { Element } from "@lapisui/core";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const at = new Map<string, Element>();
let scale = 1, selection = (): string => "";
const named = (name: string) => (e: Element): void => { at.set(name, e); };

function Page() {
  const live = Window.getSelection();
  selection = () => String(live ?? "");
  scale = Window.devicePixelRatio;
  const body = "text-base leading-[26px] text-fg";
  return <Scroll class="w-full h-full bg-bg">
    <View class="flex flex-col px-4 pt-safe-[96px] pb-safe-[16px] gap-4">
      <View role="article" class="flex flex-col gap-3">
        <Text class={body} ref={named("first")}>重连之后 daemon 会先补发断线期间的事件，再接上实时流。The daemon keeps the last 5000 events of every session.</Text>
        <Text class={body} ref={named("second")}>如果本地序号太旧，服务端会要求重新取一次快照；客户端据此重建列表，不会丢掉还没发出去的消息。</Text>
        <View class="rounded bg-sunken p-3"><Text class="font-mono text-sm leading-5 text-fg" ref={named("code")}>pnpm --dir client test --grep reconnect</Text></View>
        <Link class="text-base leading-[26px] text-primary" href="#log" ref={named("link")} onClick={() => logLine("click link")}>查看完整日志 output.log</Link>
      </View>
      <View class="rounded-[10px] bg-surface p-3" ref={named("menu")} use={[press({ onLongPress: () => logLine("long menu") })]}><Text class={body}>按住打开菜单的一行</Text></View>
      {Array.from({ length: 30 }, (_, i) => <Text class={body}>{"第 " + (i + 1) + " 条：另一段可以跨过去选的文字"}</Text>)}
    </View>
  </Scroll>;
}

async function main(): Promise<void> {
  const win = Window.open(() => <Page />, { clearColor: 0xf3f6f5ff });
  await win.opened;
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  for (const [name, e] of at) {
    const b = e.getBoundingClientRect();
    logLine("place " + name + " " + [b.left, b.top, b.width, b.height, scale].map(n => Math.round(n * 100) / 100).join(" "));
  }
  const top = at.get("first")!.getBoundingClientRect().top;
  let shown = "";
  setInterval(() => {
    const now = selection() + "|" + Math.round(top - at.get("first")!.getBoundingClientRect().top);
    if (now !== shown) logLine("selected " + JSON.stringify(shown = now));
  }, 50);
  logLine("ready");
}
main().catch((e: unknown) => logLine("error " + String(e)));

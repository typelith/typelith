// Built by system-bars.test.mjs: a list that pads itself with the safe area and a button that switches the application's own scheme.
import { Scroll, Text, Theme, View, Window, render, type Element } from "@lapisui/core";
import { effect } from "@lapisui/core/signals";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const schemes = ["dark", "light", "system"] as const;
let next = 0, edge = 0, top = 0, last: Element | undefined;

function Page() {
  effect(() => { edge = Window.innerHeight - Window.safeArea.bottom; top = Window.safeArea.top; });
  return <Scroll class="w-full h-full bg-bg">
    <View class="flex flex-col px-4 pt-safe-[16px] pb-safe-[16px] gap-4">
      <View class="flex items-center justify-center h-12 rounded-[10px] bg-primary" onClick={() => {
        const scheme = schemes[next++ % 3]!;
        Theme.setColorScheme(scheme);
        logLine("scheme " + scheme);
      }}><Text class="text-base text-bg">切换主题</Text></View>
      {Array.from({ length: 40 }, (_, i) => <Text class="text-base leading-6 text-fg" ref={(e: Element) => { last = e; }}>{`第 ${i + 1} 行`}</Text>)}
    </View>
  </Scroll>;
}

render(() => <Page/>);
let shown = "";
setInterval(() => {
  const line = last === undefined ? "" : `last ${Math.round(last.getBoundingClientRect().bottom)} above ${Math.round(edge)} top ${Math.round(top)}`;
  if (line !== shown) logLine(shown = line);
}, 300);
logLine("ready");

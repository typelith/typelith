// An editor in a window that draws its own title bar, on Wayland, X11, Windows and macOS:
//   lith build --dev --project packages/lapis-editor/test/native/tsconfig.window.json -o window
import { Path, Show, Text, View, Window, type Child } from "@lapisui/core"
import { editor } from "../../src/native/index.ts"
import { writerSpec } from "../contract/protocol.ts"

const MINIMIZE = "M1 6H11"
const MAXIMIZE = "M1.5 1.5H10.5V10.5H1.5Z"
const RESTORE = "M1.5 3.5H8.5V10.5H1.5ZM3.5 3.5V1.5H10.5V8.5H8.5"
const CLOSE = "M1.5 1.5L10.5 10.5M10.5 1.5L1.5 10.5"

function WindowButton(p: { label: string; icon: string; onClick: () => void }): Child {
  return (
    <View
      role="button"
      aria-label={p.label}
      class="w-11 h-full flex items-center justify-center hover:bg-slate-200 active:bg-slate-300"
      onPointerDown={e => e.stopPropagation()} // or the title bar behind it would move the window
      onClick={() => p.onClick()}
    >
      <Path class="size-3" viewBox="0 0 12 12" d={p.icon} fill="none" stroke="#475569" strokeWidth={1} />
    </View>
  )
}

function TitleBar(p: { win: Window }): Child {
  const { win } = p
  return (
    <View
      class="flex flex-row items-center bg-slate-50 border-b border-slate-200 select-none"
      // On macOS the buttons of the system stay, and the area is theirs.
      style={{ height: win.titleBarArea.height || 36, paddingLeft: Math.max(16, win.titleBarArea.left) }}
      onPointerDown={e => {
        if (e.button === 0) void win.beginMove()
        // macOS and some desktops on X11 have no such menu.
        if (e.button === 2) win.showMenu().catch(() => {})
      }}
    >
      <Text class="grow text-sm text-slate-600">{win.title}</Text>
      <Show when={win.titleBarArea.left === 0}>
        <WindowButton label="Minimize" icon={MINIMIZE} onClick={() => void win.setState("minimized")} />
        <WindowButton
          label={win.state === "maximized" ? "Restore" : "Maximize"}
          icon={win.state === "maximized" ? RESTORE : MAXIMIZE}
          onClick={() => void win.setState(win.state === "maximized" ? "normal" : "maximized")}
        />
        <WindowButton label="Close" icon={CLOSE} onClick={() => win.close()} />
      </Show>
    </View>
  )
}

const schema = editor.schema(writerSpec)
const paragraph = (text: string) => schema.node("paragraph", {}, [schema.text(text)])
const doc = schema.doc([
  paragraph("This window draws its own title bar. Drag it to move the window, and double-click it to maximize."),
  paragraph("Every edge and corner resizes it."),
  paragraph("第二段 · 東京"),
])

const win = Window.open(
  w => (
    <View class="w-full h-full flex flex-col bg-white">
      <TitleBar win={w} />
      <View class="grow px-10 py-8 text-lg text-slate-800">
        {editor.Editor({ schema, doc, now: () => Date.now() }, view => view?.focus())}
      </View>
    </View>
  ),
  { title: "Notes", width: 720, height: 480, customTitleBar: true },
)
await win.closed

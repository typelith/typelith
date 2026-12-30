import { mount } from "../../src/web/mount.ts"
import { View } from "@lapisui/core"
import { editor, type EditorView, type GetPos } from "../../src/web/index.ts"
import { runContract } from "../contract/run.ts"
import { Clock, writerSpec } from "../contract/protocol.ts"
import { WebDriver } from "./driver.ts"

function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}

function lifecycle() {
  const host = document.body.appendChild(document.createElement("article"))
  const schema = editor.schema(writerSpec)
  const doc = schema.doc([schema.node("paragraph", {}, [schema.text("甲乙丙")])])
  let view!: EditorView,
    get!: GetPos,
    updates = 0,
    destroyed = 0,
    detached = 0
  const app = mount(
    () =>
      editor.Editor(
        {
          schema,
          doc,
          now: Date.now,
          plugins: [
            {
              key: "paint",
              decorations: () => [
                { type: "inline", from: 1, to: 3, className: "font-bold" },
                { type: "inline", from: 2, to: 4, className: "italic" },
                {
                  type: "node",
                  from: 0,
                  to: view?.state.doc.contentSize ?? doc.contentSize,
                  className: "border-t",
                },
              ],
            },
          ],
          nodeViews: {
            paragraph: (_, __, pos, content) => {
              get = pos
              return {
                root: View({ children: content }),
                update: () => {
                  updates++
                  return true
                },
                destroy: () => destroyed++,
              }
            },
          },
        },
        v => {
          if (v) view = v
          else detached++
        },
      ),
    host,
  )
  try {
    view.focus()
    check(view.hasFocus(), "focus")
    check(get() === 0 && host.querySelector(".font-bold.italic")?.textContent === "乙", "inline overlap")
    check(host.querySelector(".border-t"), "node decoration")
    const rect = view.coordsAtPos(2)
    check(
      rect.bottom > rect.top && view.posAtCoords(rect.left, (rect.top + rect.bottom) / 2) !== null,
      "geometry",
    )
    view.scrollIntoView()
    check(view.dispatch(view.state.tr({ origin: "typing", time: 1 }).insertText("字")), "typing")
    check(updates > 0 && host.textContent === "字甲乙丙", "node update")
    view.refresh()
  } finally {
    app.dispose()
    host.remove()
  }
  check(detached === 1 && destroyed > 0 && get() === undefined, "release")
}

export async function run(log: (line: string) => void) {
  lifecycle()
  inputRules()
  decorationLifetime()
  longDocument()
  await imeAndTransfer()
  runContract(new WebDriver(), trace => log(JSON.stringify(trace)))
}

async function imeAndTransfer() {
  const host = document.body.appendChild(document.createElement("article"))
  const schema = editor.schema(writerSpec)
  const doc = schema.doc([schema.node("paragraph", {}, [schema.text("甲乙")])])
  const events: string[] = []
  let view!: EditorView
  const app = mount(
    () =>
      editor.Editor(
        {
          schema,
          doc,
          now: Date.now,
          selection: { type: "text", anchor: 3, head: 1 },
          plugins: [
            {
              key: "audit",
              composition: (_, active) => events.push(String(active)),
              handleInput(_, input) {
                events.push(input.type)
                return false
              },
              applied(change) {
                events.push(change.meta.origin)
              },
            },
          ],
        },
        v => {
          if (v) view = v
        },
      ),
    host,
  )
  try {
    const dom = host.querySelector("[data-lapis-editor]")!
    const wait = () => new Promise(resolve => setTimeout(resolve, 35))
    const ime = (type: string, data: string) =>
      dom.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }))
    view.focus()
    ime("compositionstart", "")
    for (const data of ["ni", "你"]) {
      ime("compositionupdate", data)
      const text = dom.querySelector("p [data-leaf]")!.firstChild!
      text.textContent = data
      window.getSelection()!.collapse(text, data.length)
      await wait()
      check(
        view.composing && view.state.doc === doc && events.join() === "true",
        "preedit visible outside DOM",
      )
    }
    ime("compositionend", "你")
    await wait()
    check(
      events.join() === "true,false,text,composition" &&
        view.state.undoDepth === 1 &&
        dom.textContent === "你",
      "unexpected IME commits " + events.join() + " " + dom.textContent,
    )
    check(view.run(editor.commands.undo) && view.state.doc.eq(doc), "IME undo")
    const selection = view.state.selection
    check(selection.type === "text" && selection.anchor === 3 && selection.head === 1, "reverse undo")
    ime("compositionstart", "")
    dom.querySelector("p [data-leaf]")!.firstChild!.textContent = "yi"
    await wait()
    ime("compositionend", "")
    await wait()
    check(view.state.doc.eq(doc) && host.textContent === "甲乙", "cancel DOM restoration")
    const saved = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    try {
      for (const value of [undefined, { writeText: () => Promise.reject(new Error("denied")) }]) {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value })
        check(view.press("x"), "menu cut")
        await wait()
        const kept = view.state.selection
        check(view.state.doc.eq(doc) && kept.type === "text" && kept.anchor === 3 && kept.head === 1, "failed menu cut kept the selection")
      }
    } finally {
      if (saved) Object.defineProperty(navigator, "clipboard", saved)
      else Reflect.deleteProperty(navigator, "clipboard")
    }
    const data = new DataTransfer()
    const send = (type: string) =>
      dom.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }))
    send("cut")
    check(data.getData("text/plain") === "甲乙" && view.state.doc.child(0).childCount === 0, "cut")
    send("paste")
    check(view.state.doc.eq(doc), "private slice")
    data.setData(
      "application/x-lapis-slice+json",
      JSON.stringify({ schemaVersion: 2, slice: doc.slice(1, 3) }),
    )
    data.setData("text/html", "<img src=x onerror=alert(1)>")
    data.setData("text/plain", "水")
    send("paste")
    check(view.state.doc.child(0).child(0).text === "甲乙水" && !host.querySelector("img"), "fallback")
  } finally {
    app.dispose()
    host.remove()
  }
}

function longDocument() {
  const host = document.body.appendChild(document.createElement("article"))
  const schema = editor.schema(writerSpec)
  const doc = schema.doc(
    Array.from({ length: 1000 }, () => schema.node("paragraph", {}, [schema.text("文".repeat(100))])),
  )
  let view!: EditorView,
    visits = 0,
    folded = false
  const app = mount(
    () =>
      editor.Editor(
        {
          schema,
          doc,
          now: Date.now,
          selection: { type: "text", anchor: 51001, head: 51001 },
          // Count block evaluations. The shared kernel also asks for text nodes.
          nodeClass: n => {
            if (n.type !== "paragraph") return ""
            visits++
            return folded ? "hidden" : "font-bold"
          },
        },
        v => {
          if (v) view = v
        },
      ),
    host,
  )
  try {
    const nodes = host.querySelectorAll("p")
    check(nodes.length === 1000 && visits === 1000, "initial blocks")
    visits = 0
    check(view.dispatch(view.state.tr({ origin: "typing", time: 1 }).insertText("字")), "long input")
    check(visits === 1 && view.state.doc.child(501) === doc.child(501), "changed blocks " + visits)
    check(
      nodes[500].textContent?.startsWith("字") && nodes[501] === host.querySelectorAll("p")[501],
      "DOM identity",
    )
    folded = true
    view.refresh()
    check(host.querySelectorAll("p.hidden").length === 1000 && view.state.revision === 1, "refresh")
  } finally {
    app.dispose()
    host.remove()
  }
}

function decorationLifetime() {
  const host = document.body.appendChild(document.createElement("article"))
  const schema = editor.schema(writerSpec)
  const doc = schema.doc([
    schema.node("paragraph", {}, [schema.text("abcd")]),
    schema.node("horizontal_rule"),
  ])
  let view!: EditorView,
    widget!: GetPos,
    atom!: GetPos,
    widgets = 0,
    atoms = 0
  const selected: boolean[] = []
  const items = [
    {
      type: "widget" as const,
      pos: 3,
      key: "hint",
      side: 1 as const,
      render: (_: EditorView, get: GetPos) => {
        widget = get
        return "!"
      },
      destroy: () => widgets++,
    },
  ]
  const app = mount(
    () =>
      editor.Editor(
        {
          schema,
          doc,
          now: Date.now,
          plugins: [{ key: "widgets", decorations: () => items }],
          nodeViews: {
            horizontal_rule: (_, __, get, slot) => {
              check(slot === null, "leaf slot")
              atom = get
              return {
                root: View({ children: "—" }),
                select: on => selected.push(on),
                destroy: () => atoms++,
              }
            },
          },
        },
        v => {
          if (v) view = v
        },
      ),
    host,
  )
  const meta = { origin: "command" as const, time: 1 }
  try {
    check(widget() === 3 && atom() === 6, "mounted")
    check(view.dispatch(view.state.tr(meta).delete(2, 4)), "delete anchor")
    check(widget() === undefined && widgets === 1 && atom() === 4, "widget cleanup")
    check(view.dispatch(view.state.tr(meta).setSelection({ type: "node", anchor: 4 })), "select leaf")
    check(
      view.dispatch(view.state.tr(meta).setSelection({ type: "text", anchor: 1, head: 1 })),
      "deselect leaf",
    )
    check(selected.join() === "true,false", "leaf selection " + selected)
  } finally {
    app.dispose()
    host.remove()
  }
  check(widget() === undefined && atom() === undefined && widgets === 1 && atoms === 1, "destroy once")
}

function inputRules() {
  const driver = new WebDriver()
  const schema = editor.schema(writerSpec)
  const doc = schema.doc([schema.node("paragraph", {}, [schema.text("甲乙")])])
  driver.mount({ doc: doc.toJSON(), selection: { type: "text", anchor: 3, head: 1 } }, new Clock())
  try {
    const { view, dom } = driver
    check(driver.inject({ type: "type", text: "“" }), "pair wrapping")
    const sel = view.state.selection
    check(
      dom.textContent === "“甲乙”" && sel.type === "text" && sel.anchor === 4 && sel.head === 2,
      "wrapped direction",
    )
    check(driver.inject({ type: "key", key: "Enter", mods: 1 }), "hard break")
    check(view.state.doc.child(0).child(1).type === "hard_break", "break node")
    check(view.run(editor.commands.undo), "undo break")
    check(view.run(editor.commands.undo), "undo wrap")
    const point = view.coordsAtPos(3)
    const transfer = new DataTransfer()
    transfer.setData("text/plain", "水")
    dom.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
        clientX: point.left,
        clientY: (point.top + point.bottom) / 2,
      }),
    )
    check(view.state.doc.child(0).child(0).text === "甲乙水", "drop hit")
    check(view.run(editor.commands.undo), "undo drop")
    check(view.run(editor.commands.setBlockType("code_block")), "code")
    check(driver.inject({ type: "type", text: "「" }), "literal in code")
    check(view.state.doc.child(0).child(0).text === "「", "code pair policy")
    check(driver.inject({ type: "key", key: "Enter", mods: 0 }), "newline")
    check(view.state.doc.child(0).child(0).text === "「\n", "literal newline")
  } finally {
    driver.dispose()
  }
}

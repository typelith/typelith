// The generated WinRT Clipboard projection (`lith bindgen winmd` over the system's Windows.ApplicationModel.winmd)
// in a lith-built Windows program: set / read back clipboard text through lith-core's WinRT dispatcher on the REAL combase.
// argv: <mode> [text]; mode `set` puts `text` on the clipboard, `get` prints it.
import { argv } from "lith:process";
import { winrtTransport } from "@WINDOWS_PACKAGE@";
import * as TABLE from "./gen/clipboard.winrt.gen.js";
import { Clipboard, DataPackage, installTransport } from "./gen/clipboard.gen.js";

installTransport(winrtTransport(TABLE));

async function main(): Promise<number> {
  const mode = argv[2];
  if (mode === "set") {
    const text = argv[3] ?? "";
    const pack = DataPackage.create();
    pack.setText(text);
    Clipboard.setContent(pack);
    Clipboard.flush();
    console.log("set " + text.length + " chars");
    return 0;
  }
  if (mode === "get") {
    const view = Clipboard.getContent();
    if (view === undefined || !view.contains("Text")) {
      console.log("no text on the clipboard");
      return 3;
    }
    console.log(await view.getTextAsync());
    return 0;
  }
  console.log("usage: <set text | get>");
  return 2;
}

main().then((code) => { if (code !== 0) throw new Error("exit " + code); }, (e) => { console.log("FAILED: " + (e as Error).name + ": " + (e as Error).message); throw e; });

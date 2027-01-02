// The clipboard of Windows through classes that `lith bindgen winmd --ffi` writes: `set <text>` puts the text on it, `get` prints it.
import { argv } from "lith:process";
import { Clipboard, DataPackage } from "./clipboard.gen.js";

const [mode, text = ""] = argv.slice(2);
if (mode === "set") {
  using content = DataPackage.create();
  content.setText(text);
  await Clipboard.setContent(content);
  await Clipboard.flush(); // or the text goes with the program
  console.log("set");
} else {
  using view = (await Clipboard.getContent())!;
  console.log(view.contains("Text") ? "text " + await view.getTextAsync() : "no text");
}

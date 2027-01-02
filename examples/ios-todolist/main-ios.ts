import * as fs from "lith:fs";
import { env } from "lith:process";
import { Window } from "@lapisui/core";
import { TodoApp, TodoController } from "./todo-app.js";

async function main(): Promise<void> {
  const home = env["HOME"];
  if (!home) throw new Error("Missing app container");
  const path = home + "/Documents/TodoList.tsv";
  const saved = fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null;
  // written beside and renamed over: a kill in the middle leaves the old list whole
  const ctrl = new TodoController(saved, data => { fs.writeFileSync(path + ".tmp", data); fs.renameSync(path + ".tmp", path); }, null);
  const win = Window.open(() => TodoApp(ctrl), {
    width: 393,
    height: 760,
    clearColor: 0xf8fafcff,
  });
  await win.closed;
}

main();
